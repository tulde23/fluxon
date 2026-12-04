/**
 * `fluxon keys import`: a project's signing and store keys, moved into Keylo.
 *
 * Each key is found where the project keeps it today: what `fluxon.yaml` refers to
 * (`env:` or `file:`), or for Android signing, the upload-key properties in Gradle's own
 * `gradle.properties`, which is where React Native's guide (and Orbit) put them. The iOS
 * side is read on the Mac, where its env file and .p8 are, in one ssh call.
 *
 * Saved under the project's name, a key per part (`orbit/android-signing/keystore`), so
 * `keylo:orbit/android-signing` in `fluxon.yaml` names all of them. Then every value is
 * read back through `keylo run --file` and compared with the original by its SHA-256,
 * so the round trip is proven without a value being shown; only then is `fluxon.yaml`
 * changed to the `keylo:` references. The originals are left where they are.
 *
 * Values pass through this process only when there is no file for Keylo to read itself
 * (a password in `gradle.properties`, a .p8 on the Mac); they are never printed, never
 * an argument, and a Mac file is written to a private temp folder for Keylo and removed.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { isDocument, parseDocument } from 'yaml';

import { run, runShellOn, shellQuote } from '../engine/exec.ts';
import { isSafeMacPath } from '../shared/settings.ts';
import { type KeyloValue, keyloItems, keyloSave } from './keylo.ts';
import type { App, Project, SecretRef, Signing, Value } from './project.ts';

/** What a key is for, and the parts it is saved as. */
export const KeyParts = {
  signing: ['keystore', 'alias', 'storePassword', 'keyPassword'],
  play: [],
  appStore: ['key', 'keyId', 'issuer'],
} as const;

export type KeyKind = keyof typeof KeyParts;

/**
 * The platform each kind of key signs or ships for (`fluxon keys import --only`). It was
 * also the Keylo category a key had to be in, until Keylo 2.5 made a secret's folder its
 * name's path (2026-12-01): a key is found by its name alone now.
 */
export const KeyPlatform: Record<KeyKind, string> = { signing: 'Android', play: 'Android', appStore: 'iOS' };

/** Where a part's value comes from: the description says where, and never holds the value. */
export type Source =
  | { readonly kind: 'localFile'; readonly path: string; readonly where: string }
  | { readonly kind: 'localText'; readonly text: string; readonly where: string }
  | { readonly kind: 'macFile'; readonly ref: SecretRef; readonly root: string; readonly where: string }
  | { readonly kind: 'macText'; readonly ref: SecretRef; readonly root: string; readonly where: string };

export interface ImportPart {
  /** The Keylo name: `orbit/android-signing/keystore`, or `orbit/play` for a key of one part. */
  readonly name: string;
  readonly source: Source;
}

export interface ImportGroup {
  readonly kind: KeyKind;

  /** What `fluxon.yaml` will say: `keylo:orbit/android-signing`. */
  readonly target: string;
  readonly apps: readonly string[];
  readonly parts: readonly ImportPart[];
}

export interface ImportPlan {
  readonly groups: readonly ImportGroup[];

  /** Keys an app needs that weren't found anywhere, as app and kind. */
  readonly notFound: readonly { readonly app: string; readonly kind: KeyKind }[];
}

/** A Keylo name from the project's: `Orbit` → `orbit`. */
export const projectSlug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';

const expandHome = (path: string, home: string): string => (path.startsWith('~/') ? join(home, path.slice(2)) : path);

/** `KEY=value` lines, as Gradle and dotenv files write them. Values are kept, and never printed. */
export function readProperties(text: string): Map<string, string> {
  const found = new Map<string, string>();

  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z0-9_.]+)\s*[=:]\s*(.*?)\s*$/.exec(line);

    if (match && !line.trimStart().startsWith('#')) {
      found.set(match[1] ?? '', (match[2] ?? '').replace(/^(["'])(.*)\1$/, '$2'));
    }
  }

  return found;
}

const readIfThere = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');

/**
 * The upload key in Gradle's user properties: four entries sharing a prefix
 * (`ORBIT_UPLOAD_STORE_FILE`, `…_STORE_PASSWORD`, `…_KEY_ALIAS`, `…_KEY_PASSWORD`),
 * any of them overridden by `ORG_GRADLE_PROJECT_<name>`, as Gradle itself does.
 */
export function gradleSigning(env: NodeJS.ProcessEnv = process.env, home = homedir()): Record<(typeof KeyParts.signing)[number], Source> | undefined {
  const file = join(env.GRADLE_USER_HOME || join(home, '.gradle'), 'gradle.properties');
  const properties = readProperties(readIfThere(file));
  const value = (name: string) => env[`ORG_GRADLE_PROJECT_${name}`] || properties.get(name);
  const prefixes = [...new Set([...properties.keys(), ...Object.keys(env).map((name) => name.replace(/^ORG_GRADLE_PROJECT_/, ''))].filter((name) => /STORE_FILE$/i.test(name)))];

  for (const storeFile of prefixes) {
    const prefix = storeFile.replace(/STORE_FILE$/i, '');
    const keystore = value(`${prefix}STORE_FILE`);
    const storePassword = value(`${prefix}STORE_PASSWORD`);
    const alias = value(`${prefix}KEY_ALIAS`);
    const keyPassword = value(`${prefix}KEY_PASSWORD`) ?? storePassword;

    if (keystore && storePassword && alias && keyPassword) {
      const where = `${file} (${prefix}*)`;

      return {
        keystore: { kind: 'localFile', path: expandHome(keystore, home), where },
        alias: { kind: 'localText', text: alias, where },
        storePassword: { kind: 'localText', text: storePassword, where },
        keyPassword: { kind: 'localText', text: keyPassword, where },
      };
    }
  }

  return undefined;
}

/** An `env:` variable on this PC: the environment, then the app's `.env.local` and `.env`. */
function localEnv(name: string, appDir: string, env: NodeJS.ProcessEnv): { value: string; where: string } | undefined {
  if (env[name]) {
    return { value: env[name] as string, where: `$${name}` };
  }

  for (const file of ['.env.local', '.env'].map((base) => join(appDir, base))) {
    const value = readProperties(readIfThere(file)).get(name);

    if (value) {
      return { value, where: `${file} (${name})` };
    }
  }

  return undefined;
}

/**
 * A reference on this PC, as a source. `asFile` is for a keystore or key: a `file:` is
 * its path and an `env:` holds its path; otherwise an `env:` holds the value itself.
 */
export function localSource(ref: Value, appDir: string, asFile: boolean, env: NodeJS.ProcessEnv = process.env, home = homedir()): Source | undefined {
  if (typeof ref === 'string') {
    return { kind: 'localText', text: ref, where: 'fluxon.yaml' };
  }

  if (ref.kind === 'file') {
    const path = expandHome(ref.name, home);

    return existsSync(path) ? { kind: 'localFile', path, where: ref.name } : undefined;
  }

  if (ref.kind === 'env') {
    const found = localEnv(ref.name, appDir, env);

    if (!found) {
      return undefined;
    }

    if (!asFile) {
      return { kind: 'localText', text: found.value, where: found.where };
    }

    const path = expandHome(found.value, home);

    return existsSync(path) ? { kind: 'localFile', path, where: found.where } : undefined;
  }

  return undefined;
}

/** A Play key named by a variable, as Orbit's `PLAY_SERVICE_ACCOUNT_JSON`, holding its path. */
const PlayVariable = /^(GOOGLE_)?PLAY_.*(JSON|KEY|FILE|PATH)$|SERVICE_ACCOUNT_JSON$/;

/**
 * A Play key found by its variable's name, in this app's env files first, then the
 * project's and the other apps': one Play listing's key serves every app on it, as
 * Orbit's phone and Wear apps share the one in `client/.env.local`.
 */
function discoveredPlay(dirs: readonly string[], env: NodeJS.ProcessEnv, home: string): Source | undefined {
  for (const dir of dirs) {
    const names = [...Object.keys(env), ...['.env.local', '.env'].flatMap((base) => [...readProperties(readIfThere(join(dir, base))).keys()])].filter((name) => PlayVariable.test(name));

    for (const name of new Set(names)) {
      const source = localSource({ kind: 'env', name }, dir, true, env, home);

      if (source) {
        return source;
      }
    }
  }

  return undefined;
}

const isKeylo = (value: unknown): boolean =>
  (typeof value === 'object' && value !== null && 'keylo' in value) || (typeof value === 'object' && value !== null && (value as SecretRef).kind === 'keylo');

/**
 * What would be moved, from where to which names, for a project read from `dir`. Pure
 * apart from reading this PC's files; nothing is saved and the Mac isn't asked.
 */
export function planImport(project: Project, dir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): ImportPlan {
  const slug = projectSlug(project.name);
  const groups = new Map<string, { kind: KeyKind; target: string; apps: string[]; parts: ImportPart[] }>();
  const notFound: { app: string; kind: KeyKind }[] = [];

  /** Two apps with the same sources share one key, as a phone and its Wear app share an upload key. */
  const add = (app: App, kind: KeyKind, base: string, parts: Record<string, Source>) => {
    const identity = `${kind}:${JSON.stringify(Object.values(parts).map((source) => ('path' in source ? source.path : 'ref' in source ? source.ref : source.where)))}`;
    const existing = groups.get(identity);

    if (existing) {
      existing.apps.push(app.key);

      return;
    }

    const taken = [...groups.values()].some((group) => group.target === `keylo:${base}`);
    const name = taken ? `${base}-${app.key}` : base;
    const names = Object.keys(parts);

    groups.set(identity, {
      kind,
      target: `keylo:${name}`,
      apps: [app.key],
      parts: names.length === 1 && names[0] === '' ? [{ name, source: parts[''] as Source }] : names.map((part) => ({ name: `${name}/${part}`, source: parts[part] as Source })),
    });
  };

  for (const app of project.apps) {
    const appDir = join(dir, app.root);
    const android = app.android;

    if (android && !isKeylo(android.signing)) {
      const signing = android.signing as Exclude<Signing, { keylo: string }> | undefined;
      const parts = signing
        ? {
            keystore: localSource(signing.keystore, appDir, true, env, home),
            alias: localSource(signing.alias, appDir, false, env, home),
            storePassword: localSource(signing.storePassword, appDir, false, env, home),
            keyPassword: localSource(signing.keyPassword, appDir, false, env, home),
          }
        : gradleSigning(env, home);

      if (parts && Object.values(parts).every(Boolean)) {
        add(app, 'signing', `${slug}/android-signing`, parts as Record<string, Source>);
      } else {
        notFound.push({ app: app.key, kind: 'signing' });
      }
    }

    if (android && !isKeylo(android.play?.key)) {
      const elsewhere = [dir, ...project.apps.filter((other) => other !== app).map((other) => join(dir, other.root))];
      const play = android.play ? localSource(android.play.key, appDir, true, env, home) : discoveredPlay([appDir, ...new Set(elsewhere)], env, home);

      if (play) {
        add(app, 'play', `${slug}/play`, { '': play });
      } else {
        notFound.push({ app: app.key, kind: 'play' });
      }
    }

    const appStore = app.ios?.appStore;

    if (app.ios && appStore && !isKeylo(appStore)) {
      const parts = appStore as { key: SecretRef; keyId: Value; issuer: Value };
      const mac = (ref: Value, asFile: boolean): Source =>
        typeof ref === 'string'
          ? { kind: 'localText', text: ref, where: 'fluxon.yaml' }
          : { kind: asFile ? 'macFile' : 'macText', ref, root: app.root, where: `${ref.kind}:${ref.name} on the Mac` };

      add(app, 'appStore', `${slug}/app-store`, { key: mac(parts.key, true), keyId: mac(parts.keyId, false), issuer: mac(parts.issuer, false) });
    } else if (app.ios && !appStore) {
      notFound.push({ app: app.key, kind: 'appStore' });
    }
  }

  return { groups: [...groups.values()], notFound };
}

const MacRootPattern = /^[A-Za-z0-9._/-]+$/;
const EnvNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MacFilePattern = /^(~\/|\/)[A-Za-z0-9 ._/@+-]+$/;

/**
 * The script that reads the Mac's parts, each printed as `index|base64` (or `index|!`
 * when absent), so a value with any bytes in it arrives whole. An `env:` is the login
 * environment, then the app's `.env.local` and `.env`; a path starting `~/` is the home
 * folder's. Every name and path is checked here and quoted there.
 */
export function macReadScript(repo: string, wanted: readonly { readonly ref: SecretRef; readonly root: string; readonly asFile: boolean }[]): string | undefined {
  if (!isSafeMacPath(repo) || wanted.some(({ ref, root }) => !MacRootPattern.test(root) || root.split('/').includes('..') || (ref.kind === 'env' ? !EnvNamePattern.test(ref.name) : ref.kind !== 'file' || !MacFilePattern.test(ref.name)))) {
    return undefined;
  }

  const lines = [
    `R=${repo};`,
    'home() { case "$1" in "~/"*) printf %s "$HOME/${1#\\~/}";; *) printf %s "$1";; esac; }',
    'envv() { v=$(printenv "$1"); if [ -z "$v" ]; then for e in .env.local .env; do f="$R/$2/$e"; [ -f "$f" ] || continue; v=$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*//p" "$f" | tail -n 1); [ -n "$v" ] && break; done; fi; v=${v%\\"}; v=${v#\\"}; v=${v%\\\'}; v=${v#\\\'}; printf %s "$v"; }',
    'emit() { if [ -n "$2" ]; then printf "%s|" "$1"; printf %s "$2" | base64 | tr -d "\\n"; echo; else echo "$1|!"; fi; }',
    'emitf() { p=$(home "$2"); if [ -f "$p" ]; then printf "%s|" "$1"; base64 < "$p" | tr -d "\\n"; echo; else echo "$1|!"; fi; }',
  ];

  wanted.forEach(({ ref, root, asFile }, index) => {
    if (ref.kind === 'file') {
      lines.push(`emitf ${index} ${shellQuote(ref.name)};`);
    } else if (asFile) {
      lines.push(`emitf ${index} "$(envv ${shellQuote(ref.name)} ${shellQuote(root)})";`);
    } else {
      lines.push(`emit ${index} "$(envv ${shellQuote(ref.name)} ${shellQuote(root)})";`);
    }
  });

  // One command per line: shell functions defined side by side need a separator.
  return `/bin/sh -c ${shellQuote(lines.join('\n'))}`;
}

/** The script's lines back to values, by index; a missing one is absent from the map. */
export function parseMacRead(output: string): Map<number, Buffer> {
  const values = new Map<number, Buffer>();

  for (const line of output.split(/\r?\n/)) {
    const match = /^(\d+)\|([A-Za-z0-9+/=]*)$/.exec(line.trim());

    if (match && match[2] !== undefined && match[2] !== '') {
      values.set(Number(match[1]), Buffer.from(match[2], 'base64'));
    }
  }

  return values;
}

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

export interface ImportResult {
  readonly saved: readonly string[];

  /** Names whose value read back from Keylo differently, or not at all. */
  readonly mismatched: readonly string[];

  /** Why the values couldn't be read back at all, when they couldn't: Keylo's own words. */
  readonly checkFailed?: string;
}

/**
 * Saves every part, reads each back through `keylo run --file` and compares digests.
 * Mac parts are read first, in one ssh call, so nothing is saved if the Mac can't say.
 */
export async function runImport(
  keylo: string,
  plan: ImportPlan,
  options: { readonly host: string; readonly macRepo: string | undefined; readonly projectName: string },
): Promise<ImportResult> {
  const parts = plan.groups.flatMap((group) => group.parts.map((part) => ({ group, part })));
  const macParts = parts.filter(({ part }) => part.source.kind === 'macFile' || part.source.kind === 'macText');
  const macValues = new Map<string, Buffer>();

  if (macParts.length > 0) {
    const wanted = macParts.map(({ part }) => {
      const source = part.source as Extract<Source, { ref: SecretRef }>;

      return { ref: source.ref, root: source.root, asFile: source.kind === 'macFile' };
    });
    // The project's own checkout there: with none, its files can't be read, and another's never are.
    if (options.macRepo === undefined) {
      throw new Error('This project has no checkout on the Mac yet, so its files there cannot be read. Set where it is in Settings, under This project, or with "fluxon settings project set macRepo <path>".');
    }

    const script = macReadScript(options.macRepo, wanted);

    if (!script) {
      throw new Error('A name or path for the Mac is not one Fluxon will put in a command.');
    }

    const result = await runShellOn(options.host, script, { timeoutMs: 60_000 });

    if (result.code !== 0) {
      throw new Error(result.stderr.split(/\r?\n/).find((line) => line.trim()) ?? `ssh exited with ${result.code}`);
    }

    const values = parseMacRead(result.stdout.toString('utf8'));
    const missing = macParts.filter((_, index) => !values.has(index)).map(({ part }) => part.source.where);

    if (missing.length > 0) {
      throw new Error(`Not found on the Mac: ${missing.join(', ')}`);
    }

    macParts.forEach(({ part }, index) => macValues.set(part.name, values.get(index) as Buffer));
  }

  const scratch = mkdtempSync(join(tmpdir(), 'fluxon-keys-'));
  const digests = new Map<string, string>();

  try {
    for (const { group, part } of parts) {
      const source = part.source;
      const notes = `Fluxon: ${group.kind} for ${options.projectName} (${group.apps.join(', ')}), from ${source.where}.`;
      let value: KeyloValue;

      if (source.kind === 'localFile') {
        value = { file: source.path };
        digests.set(part.name, sha256(readFileSync(source.path)));
      } else if (source.kind === 'localText') {
        value = { text: source.text };
        digests.set(part.name, sha256(source.text));
      } else {
        const bytes = macValues.get(part.name) as Buffer;
        const file = join(scratch, `${digests.size}.bin`);

        writeFileSync(file, bytes, { mode: 0o600 });
        value = { file };
        digests.set(part.name, sha256(bytes));
      }

      await keyloSave(keylo, part.name, value, notes);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  try {
    return { saved: [...digests.keys()], mismatched: await verify(keylo, digests) };
  } catch (error) {
    return { saved: [...digests.keys()], mismatched: [], checkFailed: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Reads every saved value back the way a build will, `keylo run --file`, and prints only
 * each file's digest, so the comparison shows nothing of the value itself.
 */
async function verify(keylo: string, digests: Map<string, string>): Promise<string[]> {
  const names = [...digests.keys()];
  const vars = names.map((_, index) => `FLUXON_CHECK_${index}`);
  const check = `const c=require('crypto'),f=require('fs');for(const v of ${JSON.stringify(vars)})console.log(v+' '+(process.env[v]&&f.existsSync(process.env[v])?c.createHash('sha256').update(f.readFileSync(process.env[v])).digest('hex'):'-'))`;
  const args = ['run', ...names.flatMap((name, index) => ['--file', `${vars[index]}=${name}`]), '--', process.execPath, '-e', check];
  const result = await run(keylo, args, { timeoutMs: 180_000, env: { ELECTRON_RUN_AS_NODE: '1' } });

  // Keylo refusing to run at all (a declined identity check, or 2.3's `--file` turning
  // down a binary value) is its own answer, not five mismatches.
  if (result.code !== 0 && result.stdout.length === 0) {
    throw new Error(result.stderr.trim() || `keylo run exited with ${result.code}`);
  }

  const got = new Map(
    result.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((line) => line.trim().split(' '))
      .filter((pair): pair is [string, string] => pair.length === 2),
  );

  return names.filter((name, index) => got.get(vars[index] as string) !== digests.get(name));
}

/** `fluxon.yaml` with each group's apps pointing at Keylo, comments and layout kept. */
export function rewriteForKeylo(text: string, plan: ImportPlan): string {
  const doc = parseDocument(text);

  if (!isDocument(doc)) {
    return text;
  }

  for (const group of plan.groups) {
    for (const app of group.apps) {
      if (group.kind === 'signing') {
        doc.setIn(['apps', app, 'android', 'signing'], group.target);
      } else if (group.kind === 'play') {
        if (doc.hasIn(['apps', app, 'android', 'play'])) {
          doc.setIn(['apps', app, 'android', 'play', 'key'], group.target);
        } else {
          doc.setIn(['apps', app, 'android', 'play'], doc.createNode({ key: group.target }, { flow: true }));
        }
      } else {
        doc.setIn(['apps', app, 'ios', 'appStore'], group.target);
      }
    }
  }

  // The hints `fluxon init` left for a key now set (`# signing: …`) go, since the live
  // line is right above them.
  const set = new Set(plan.groups.map((group) => (group.kind === 'appStore' ? 'appStore' : group.kind)));

  return doc
    .toString()
    .split('\n')
    .filter((line) => !/^\s*# (signing|play|appStore): /.test(line) || !set.has((/# (\w+):/.exec(line)?.[1] ?? '') as KeyKind))
    .join('\n');
}

/**
 * Whether every name a reference needs is in Keylo: a key's parts, `keyPassword`
 * optional. By name alone, whatever folder Keylo shows it in.
 */
export function keyloHas(
  items: ReadonlyMap<string, string | undefined>,
  kind: KeyKind,
  name: string,
): { readonly ok: boolean; readonly missing: readonly string[] } {
  const wanted = KeyParts[kind].length === 0 ? [name] : KeyParts[kind].filter((part) => part !== 'keyPassword').map((part) => `${name}/${part}`);
  const missing = wanted.filter((item) => !items.has(item));

  return { ok: missing.length === 0, missing };
}

export { keyloItems };
