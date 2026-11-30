/**
 * Which signing and store keys a project's `fluxon.yaml` uses, and where each is kept:
 * what `fluxon keys` prints and Settings → Keys shows (2026-11-30). Built from Keylo's
 * list of names alone, so nothing here reads a value or asks for an identity check.
 */
import { KeyCategory, type KeyKind, KeyParts, keyloHas, projectSlug } from './keys.ts';
import { sameCategory } from './keylo.ts';
import type { Project, SecretRef, Value } from './project.ts';

/** One app's key of one kind, as `fluxon.yaml` gives it: a whole-key `keylo:` name, or its parts. */
export interface KeyEntry {
  readonly app: string;
  readonly kind: KeyKind;
  readonly refs: readonly Value[];
  readonly keylo?: string;
}

/**
 * `notSet`: the yaml names no key. `missing`: it names Keylo, which lacks a part.
 * `misfiled`: in Keylo under another category. `inKeylo`: all there. `elsewhere`: an
 * `env:` or `file:` reference, not moved into Keylo yet.
 */
export type KeyState = 'notSet' | 'missing' | 'misfiled' | 'inKeylo' | 'elsewhere';

export interface KeyStatus extends KeyEntry {
  readonly state: KeyState;
  readonly missing: readonly string[];
  readonly misfiled: readonly string[];
  readonly category: string;
}

/** Every key a project's apps need, with what `fluxon.yaml` says about it. */
export function keysOf(project: Project): KeyEntry[] {
  const out: KeyEntry[] = [];

  for (const app of project.apps) {
    if (app.android) {
      const signing = app.android.signing;

      out.push(
        !signing
          ? { app: app.key, kind: 'signing', refs: [] }
          : 'keylo' in signing
            ? { app: app.key, kind: 'signing', refs: [], keylo: signing.keylo }
            : { app: app.key, kind: 'signing', refs: [signing.keystore, signing.alias, signing.storePassword, signing.keyPassword] },
      );

      const play = app.android.play?.key;

      out.push(!play ? { app: app.key, kind: 'play', refs: [] } : play.kind === 'keylo' ? { app: app.key, kind: 'play', refs: [], keylo: play.name } : { app: app.key, kind: 'play', refs: [play] });
    }

    if (app.ios) {
      const store = app.ios.appStore;

      out.push(
        !store
          ? { app: app.key, kind: 'appStore', refs: [] }
          : 'keylo' in store
            ? { app: app.key, kind: 'appStore', refs: [], keylo: store.keylo }
            : { app: app.key, kind: 'appStore', refs: [store.key, store.keyId, store.issuer] },
      );
    }
  }

  return out;
}

/** Each key's state against Keylo's names (`keyloItems`); an empty map when there's no Keylo. */
export function keyStatuses(project: Project, items: ReadonlyMap<string, string | undefined>): KeyStatus[] {
  return keysOf(project).map((key) => {
    const inKeylo = [
      ...(key.keylo ? [keyloHas(items, key.kind, key.keylo)] : []),
      // A part named on its own (`storePassword: keylo:x`), under its key's category.
      ...key.refs
        .filter((ref): ref is SecretRef => typeof ref !== 'string' && ref.kind === 'keylo')
        .map((ref) => ({ missing: items.has(ref.name) ? [] : [ref.name], misfiled: items.has(ref.name) && !sameCategory(items.get(ref.name), KeyCategory[key.kind]) ? [ref.name] : [] })),
    ];
    const missing = inKeylo.flatMap((check) => check.missing);
    const misfiled = inKeylo.flatMap((check) => check.misfiled);
    const state: KeyState =
      key.keylo === undefined && key.refs.length === 0
        ? 'notSet'
        : missing.length > 0
          ? 'missing'
          : misfiled.length > 0
            ? 'misfiled'
            : key.keylo !== undefined
              ? 'inKeylo'
              : 'elsewhere';

    return { ...key, state, missing, misfiled, category: KeyCategory[key.kind] };
  });
}

export const describeValue = (value: Value): string => (typeof value === 'string' ? value : `${value.kind}:${value.name}`);

/** Where a key is kept, as the yaml says it: `keylo:orbit/android-signing`, or its parts' references. */
export const whereKept = (key: KeyEntry): string => (key.keylo ? `keylo:${key.keylo}` : key.refs.map(describeValue).join(', '));

/** One part of a key, as Settings offers it: a file Keylo reads, or text, and whether Keylo has it. */
export interface KeyPart {
  readonly id: string;

  /** The Keylo name: `orbit/android-signing/keystore`, or `orbit/play` for a key of one part. */
  readonly name: string;
  readonly asFile: boolean;
  readonly secret: boolean;

  /** The key password may be left out: it is then the store password, as Gradle reads it. */
  readonly optional: boolean;
  readonly present: boolean;
}

/**
 * The Mac's login keychain password, which a TestFlight build unlocks the keychain with
 * (src/modules/builds/keychain.ts). Not a project's key and never in fluxon.yaml: one
 * name for every project, so Settings shows it beside the keys of any project with iOS.
 */
export const KeychainSecret = 'mac/keychain';
export const KeychainCategory = 'iOS';

/** What Settings lists: a project's kind of key, or the Mac's keychain password. */
export type ListedKind = KeyKind | 'keychain';

/** A key as Settings shows it: one row per key, the apps sharing it together. */
export interface ProjectKey {
  readonly kind: ListedKind;
  readonly apps: readonly string[];
  readonly state: KeyState;
  readonly where: string;
  readonly category: string;
  readonly missing: readonly string[];
  readonly misfiled: readonly string[];

  /**
   * The Keylo name it is (or would be) kept under: the yaml's for a `keylo:` key, a new
   * one for a key not set. None for a key kept elsewhere, which is moved, not typed in.
   */
  readonly target?: string;
  readonly parts: readonly KeyPart[];
}

const FileParts = new Set(['keystore', 'key', '']);
const SecretParts = new Set(['storePassword', 'keyPassword']);

/** A key's parts under `name`, each marked present or not in Keylo. */
export function keyParts(kind: KeyKind, name: string, items: ReadonlyMap<string, string | undefined>): KeyPart[] {
  const ids: readonly string[] = KeyParts[kind].length === 0 ? [''] : KeyParts[kind];

  return ids.map((id) => {
    const full = id === '' ? name : `${name}/${id}`;

    return { id, name: full, asFile: FileParts.has(id), secret: SecretParts.has(id), optional: id === 'keyPassword', present: items.has(full) };
  });
}

/** The name a key not set yet is created under: `orbit/android-signing`, `orbit/play`, `orbit/app-store`. */
const DefaultNames: Record<KeyKind, string> = { signing: 'android-signing', play: 'play', appStore: 'app-store' };

/**
 * The project's keys for Settings. Apps whose key of one kind is kept the same way share
 * a row, as a phone and its Wear app share an upload key; apps with none set share one
 * too, so one key is made for all of them.
 */
export function projectKeys(project: Project, items: ReadonlyMap<string, string | undefined>): ProjectKey[] {
  const rows = new Map<string, { status: KeyStatus; apps: string[] }>();

  for (const status of keyStatuses(project, items)) {
    const identity = `${status.kind}|${status.state === 'notSet' ? '' : whereKept(status)}`;
    const row = rows.get(identity);

    if (row) {
      row.apps.push(status.app);
    } else {
      rows.set(identity, { status, apps: [status.app] });
    }
  }

  const slug = projectSlug(project.name);
  const used = new Set([...rows.values()].map(({ status }) => status.keylo).filter((name): name is string => name !== undefined));

  const keys: ProjectKey[] = [...rows.values()].map(({ status, apps }) => {
    let target = status.keylo;

    if (status.state === 'notSet') {
      const base = `${slug}/${DefaultNames[status.kind]}`;

      target = used.has(base) ? `${base}-${apps[0]}` : base;
      used.add(target);
    }

    return {
      kind: status.kind,
      apps,
      state: status.state,
      where: whereKept(status),
      category: status.category,
      missing: status.missing,
      misfiled: status.misfiled,
      ...(target ? { target } : {}),
      parts: target ? keyParts(status.kind, target, items) : [],
    };
  });
  const ios = project.apps.filter((app) => app.ios).map((app) => app.key);

  if (ios.length > 0) {
    keys.push(keychainKey(ios, items));
  }

  return keys;
}

/**
 * The keychain password's row. Missing isn't an error: a TestFlight build then asks for
 * it in a dialog. Kept in Keylo, it's read there instead and nobody is asked.
 */
export function keychainKey(apps: readonly string[], items: ReadonlyMap<string, string | undefined>): ProjectKey {
  const present = items.has(KeychainSecret);
  const misfiled = present && !sameCategory(items.get(KeychainSecret), KeychainCategory);

  return {
    kind: 'keychain',
    apps,
    state: !present ? 'missing' : misfiled ? 'misfiled' : 'inKeylo',
    where: present ? `keylo:${KeychainSecret}` : '',
    category: KeychainCategory,
    missing: present ? [] : [KeychainSecret],
    misfiled: misfiled ? [KeychainSecret] : [],
    target: KeychainSecret,
    parts: [{ id: '', name: KeychainSecret, asFile: false, secret: true, optional: false, present }],
  };
}
