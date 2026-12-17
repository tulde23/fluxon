/**
 * A project's `fluxon.yaml`: what its apps are, where they live, and how they ship.
 *
 * The file is the whole of what Fluxon knows about a project. It names the apps and
 * their store ids, and refers to signing keys by where they are kept, never by value.
 * The builds themselves (Gradle, Xcode, the store uploads) are Fluxon's own steps, so a
 * project describes itself rather than scripting its builds; `recipes` and `hooks` are
 * for what no step covers.
 *
 * Read strictly: an unknown key is an error, with the key it was probably meant to be,
 * because a misspelled `signing` that is quietly ignored ships an unsigned build. Every
 * problem carries the line and column it is about. Nothing here reads a secret: a
 * reference is checked for its shape and left alone.
 *
 * Runs under the CLI's type stripping, like the engine: Node built-ins and `yaml` only,
 * erasable TypeScript only.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';

import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Pair, YAMLMap } from 'yaml';

import { IconTypes, isIconType } from './iconTypes.ts';

export const ProjectFileName = 'fluxon.yaml';

/** The `fluxon:` line at the top. A new schema is a new number, read alongside the old. */
export const SchemaVersion = 1;

export const Frameworks = ['expo', 'react-native', 'flutter', 'android', 'ios'] as const;
export type Framework = (typeof Frameworks)[number];

export const Platforms = ['android', 'ios'] as const;
export type Platform = (typeof Platforms)[number];

/** Where a hook runs in a build. Each is a shell command, run in the app's root (its `root:`) on whichever machine runs that step. */
export const HookIds = ['beforeBuild', 'afterBuild', 'beforeUpload', 'afterUpload'] as const;
export type HookId = (typeof HookIds)[number];
export type Hooks = Partial<Record<HookId, string>>;

/** How the next build number is chosen: the store's highest plus one, or the files' own plus one. */
export const NumberSources = ['store', 'file'] as const;
export type NumberSource = (typeof NumberSources)[number];

/**
 * Where a secret is kept: in Keylo by name, in an environment variable, or in a file
 * outside the repository. Only the reference is ever in `fluxon.yaml`.
 *
 * An `env:` variable is looked up in the environment, then in the app's `.env.local` and
 * `.env`, on the machine that runs the step (as Expo does), so a project that keeps its
 * App Store Connect key's path in `client/.env.local` on the Mac refers to it unchanged.
 */
export const SecretKinds = ['keylo', 'env', 'file'] as const;
export type SecretKind = (typeof SecretKinds)[number];

export interface SecretRef {
  readonly kind: SecretKind;
  readonly name: string;
}

/**
 * Something that isn't a secret but is kept beside one (a key alias, an App Store
 * Connect key id or issuer): written out, or referred to like a secret.
 */
export type Value = string | SecretRef;

/**
 * Everything signing an Android build takes. A keystore or a key is a file, so a
 * `file:` reference is its path, and an `env:` one names a variable holding the path.
 * Every `file:` path is read on the machine that runs the step: the keystore on
 * whichever builds Android, an App Store Connect key on the Mac.
 */
export interface AndroidSigningParts {
  readonly keystore: SecretRef;
  readonly alias: Value;
  readonly storePassword: SecretRef;

  /** Defaults to the store's password, as a PKCS12 keystore's always is. */
  readonly keyPassword: SecretRef;
}

/** An App Store Connect API key: the .p8 file, its key id and the team's issuer id. */
export interface AppStoreParts {
  readonly key: SecretRef;
  readonly keyId: Value;
  readonly issuer: Value;
}

/** Either every part named, or one Keylo item that holds them all. */
export type Signing = AndroidSigningParts | { readonly keylo: string };
export type AppStoreKey = AppStoreParts | { readonly keylo: string };

export interface AndroidTarget {
  /** The Gradle project, relative to the app's root: `android` for Expo and React Native. */
  readonly root: string;

  /** The Gradle module that is the app. */
  readonly module: string;
  readonly id: string;

  /**
   * Where this app's version codes start, so two apps on one Play listing never collide:
   * a Wear app at 100000 beside a phone counting from 1. Fluxon tells a store's codes apart by it.
   */
  readonly versionCodeBase: number;
  readonly signing?: Signing;
  /** `console` is the app's dashboard in Play Console: its address holds two numbers no API gives. */
  readonly play?: { readonly key: SecretRef; readonly track: string; readonly console?: string };
  readonly hooks: Hooks;
}

export interface IosTarget {
  /** The Xcode project's folder, relative to the app's root: `ios` for Expo and React Native. */
  readonly root: string;
  readonly scheme: string;
  readonly id: string;
  readonly team?: string;
  readonly appStore?: AppStoreKey;
  readonly hooks: Hooks;
}

export interface App {
  readonly key: string;
  readonly framework: Framework;

  /** Relative to the folder holding `fluxon.yaml`, never outside it. */
  readonly root: string;
  readonly android?: AndroidTarget;
  readonly ios?: IosTarget;

  /**
   * Its Maestro flows (maestro.ts), relative to the folder holding fluxon.yaml once read:
   * written relative to the app's root, as `tests: .maestro`. The Devices tab's Tests tool
   * and `fluxon test` run them.
   */
  readonly tests?: string;

  /**
   * Where the screenshots its flows take (`takeScreenshot`) are saved when asked, relative
   * to the folder holding fluxon.yaml once read: written relative to the app's root, as
   * `screenshots: store-art/screenshots`. Each device's go in a folder of their own there.
   * Nothing is saved without asking: a run keeps them in Fluxon's own folder.
   */
  readonly screenshots?: string;

  /**
   * `match`: while its tests run on an iOS simulator, every Face ID and Touch ID prompt
   * succeeds, as if the right face or finger were there (maestro.ts). Maestro can't answer
   * them, and an app that unlocks with them can't be tested past its lock screen otherwise.
   */
  readonly biometrics?: 'match';
}

/**
 * Where the marketing version (`1.0.5`) is written: a JSON file and a key in it, a Gradle
 * file, or a Flutter app's `pubspec.yaml` (its `version:`, before the `+`).
 */
export interface VersionSource {
  readonly file: string;
  readonly key?: string;
}

export interface Recipe {
  readonly name: string;
  readonly run: string;

  /** Which platform's machine runs it: `ios` means wherever Xcode is. */
  readonly platform: Platform;
  readonly cwd: string;
}

/**
 * What the Devices tab offers for this project beyond what any app gets (2026-12-01): its
 * own links to open, notifications to send a simulator (each a payload file in the
 * repository), things worth typing into it, and the Wear OS capabilities its phone and
 * watch apps advertise, by which the watch link knows the app is on both ends. All of it
 * was Orbit's, written into Fluxon; now each project says its own, or nothing.
 */
export interface DevicesExtras {
  readonly links: readonly { readonly name: string; readonly url: string }[];
  readonly pushes: readonly { readonly name: string; readonly file: string }[];
  readonly typing: readonly string[];
  readonly wear?: { readonly phone?: string; readonly watch?: string };
}

export interface Project {
  readonly name: string;

  /** The picture on the project's tab, relative to fluxon.yaml (projectIcon.ts); else the app's own. */
  readonly icon?: string;
  readonly apps: readonly App[];
  readonly versions: { readonly marketing?: VersionSource; readonly numbers: NumberSource };
  readonly recipes: readonly Recipe[];
  readonly devices: DevicesExtras;
}

export const ProblemCodes = [
  'syntax',
  'empty',
  'unknownKey',
  'unknownKeyNear',
  'missing',
  'notMap',
  'notString',
  'notInteger',
  'schema',
  'noApps',
  'badName',
  'badFramework',
  'badBiometrics',
  'noPlatform',
  'wrongPlatform',
  'badApplicationId',
  'badBundleId',
  'badTeam',
  'badPath',
  'badIcon',
  'badPlayConsole',
  'pathNotFound',
  'hookScriptNotFound',
  'badSecret',
  'needsParts',
  'secretFileRelative',
  'badVersionFile',
  'versionKeyNotFound',
  'noVersionName',
  'badChoice',
  'badLink',
  'notList',
  'badCapability',
] as const;

export type ProblemCode = (typeof ProblemCodes)[number];

export interface Problem {
  readonly severity: 'error' | 'warning';

  /** 1-based, as an editor counts. */
  readonly line: number;
  readonly column: number;
  readonly code: ProblemCode;
  readonly values: Readonly<Record<string, string | number>>;
}

export interface ProjectRead {
  /** Only when there is no error: a warning still leaves a usable project. */
  readonly project?: Project;
  readonly problems: readonly Problem[];
}

/** A key: lower case, digits and dashes, starting with a letter. App and recipe names. */
const NamePattern = /^[a-z][a-z0-9-]{0,39}$/;

/** Android's applicationId: two or more dot-separated parts, each starting with a letter. */
const ApplicationIdPattern = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

/** A bundle id: letters, digits, dashes and dots, at least two parts. */
const BundleIdPattern = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** An Apple team id: ten capitals and digits. Not a secret; it is in every signed app. */
const TeamPattern = /^[A-Z0-9]{10}$/;

const SecretPattern = /^(keylo|env|file):(.+)$/;
const EnvNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KeyloNamePattern = /^[A-Za-z0-9._/-]+$/;

/** The yaml library's message names the position again; the problem carries it already. */
const tidyMessage = (message: string): string => (message.split('\n')[0] ?? '').replace(/ at line \d+, column \d+:?$/, '');

interface Entry {
  readonly key: string;
  readonly keyNode: unknown;
  readonly value: unknown;
}

interface Context {
  readonly dir: string;
  readonly lines: LineCounter;
  readonly problems: Problem[];
}

function report(ctx: Context, node: unknown, code: ProblemCode, values: Problem['values'] = {}, severity: Problem['severity'] = 'error'): void {
  const range = (node as { range?: readonly number[] } | null | undefined)?.range;
  const { line, col } = ctx.lines.linePos(range?.[0] ?? 0);

  ctx.problems.push({ severity, line, column: col, code, values });
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);

  for (let i = 1; i <= a.length; i++) {
    let previous = row[0] ?? 0;

    row[0] = i;

    for (let j = 1; j <= b.length; j++) {
      const held = row[j] ?? 0;

      row[j] = Math.min(held + 1, (row[j - 1] ?? 0) + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = held;
    }
  }

  return row[b.length] ?? 0;
}

/** The map's entries by key, with every key not in `allowed` reported, and its likely intent. */
function entries(ctx: Context, map: YAMLMap, allowed: readonly string[] | 'any'): Map<string, Entry> {
  const found = new Map<string, Entry>();

  for (const pair of map.items as Pair[]) {
    const key = isScalar(pair.key) ? String(pair.key.value) : '';

    if (allowed !== 'any' && !allowed.includes(key)) {
      const near = allowed.map((candidate) => ({ candidate, d: distance(key.toLowerCase(), candidate.toLowerCase()) })).sort((x, y) => x.d - y.d)[0];

      if (near && near.d <= 2) {
        report(ctx, pair.key, 'unknownKeyNear', { key, near: near.candidate });
      } else {
        report(ctx, pair.key, 'unknownKey', { key, keys: allowed.join(', ') });
      }

      continue;
    }

    found.set(key, { key, keyNode: pair.key, value: pair.value });
  }

  return found;
}

/** Where to point at for an entry: its value, or its key when the value is empty. */
const nodeOf = (entry: Entry): unknown => entry.value ?? entry.keyNode;

function mapOf(ctx: Context, entry: Entry | undefined): YAMLMap | undefined {
  if (!entry) {
    return undefined;
  }

  // `android:` with nothing under it (or only comments) is an empty block, so what it
  // lacks is reported as missing keys rather than as the wrong shape.
  if (entry.value === null || (isScalar(entry.value) && entry.value.value === null)) {
    return new YAMLMap();
  }

  if (!isMap(entry.value)) {
    report(ctx, nodeOf(entry), 'notMap', { key: entry.key });

    return undefined;
  }

  return entry.value;
}

/**
 * Any page of the app in Play Console, as its dashboard. `/u/<n>` is dropped: it is which
 * Google account this browser signed in to, and the file is everybody's.
 */
export function playDashboard(address: string): string | undefined {
  const found = /^https:\/\/play\.google\.com\/console\/(?:u\/\d+\/)?developers\/(\d+)\/app\/(\d+)(?:[/?#]|$)/.exec(address);

  return found ? `https://play.google.com/console/developers/${found[1]}/app/${found[2]}/app-dashboard` : undefined;
}

function stringOf(ctx: Context, entry: Entry | undefined): string | undefined {
  if (!entry) {
    return undefined;
  }

  if (!isScalar(entry.value) || typeof entry.value.value !== 'string' || entry.value.value.trim() === '') {
    report(ctx, nodeOf(entry), 'notString', { key: entry.key });

    return undefined;
  }

  return entry.value.value.trim();
}

function required<T>(ctx: Context, parent: unknown, fields: Map<string, Entry>, key: string, read: (entry: Entry) => T | undefined): T | undefined {
  const entry = fields.get(key);

  if (!entry) {
    report(ctx, parent, 'missing', { key });

    return undefined;
  }

  return read(entry);
}

function choiceOf<T extends string>(ctx: Context, entry: Entry | undefined, choices: readonly T[]): T | undefined {
  const value = stringOf(ctx, entry);

  if (value === undefined || !entry) {
    return undefined;
  }

  if (!(choices as readonly string[]).includes(value)) {
    report(ctx, nodeOf(entry), 'badChoice', { key: entry.key, found: value, choices: choices.join(', ') });

    return undefined;
  }

  return value as T;
}

/**
 * A folder or file inside the project, as written: relative, forward slashes, no `..`.
 * Whether it exists is a warning, since an Expo app's `android` folder is generated.
 */
function pathOf(ctx: Context, entry: Entry | undefined, base: string, mustExist: boolean): string | undefined {
  const value = stringOf(ctx, entry);

  return value === undefined || !entry ? undefined : resolvePath(ctx, nodeOf(entry), entry.key, value, base, mustExist);
}

function resolvePath(ctx: Context, node: unknown, key: string, value: string, base: string, mustExist: boolean): string | undefined {
  const posix = value.replace(/\\/g, '/').replace(/\/+$/, '') || '.';

  if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || posix.split('/').includes('..')) {
    report(ctx, node, 'badPath', { key, path: value });

    return undefined;
  }

  const joined = normalize(base === '.' ? posix : `${base}/${posix}`).split(sep).join('/');

  if (mustExist && !existsSync(join(ctx.dir, joined))) {
    report(ctx, node, 'pathNotFound', { path: joined }, 'warning');
  }

  return joined;
}

function secretOf(ctx: Context, entry: Entry | undefined): SecretRef | undefined {
  const value = stringOf(ctx, entry);

  if (value === undefined || !entry) {
    return undefined;
  }

  const match = SecretPattern.exec(value);
  const kind = match?.[1] as SecretKind | undefined;
  const name = match?.[2] ?? '';

  if (!kind || (kind === 'env' && !EnvNamePattern.test(name)) || (kind === 'keylo' && !KeyloNamePattern.test(name))) {
    // Never the value: a password pasted where its reference belongs would be printed.
    report(ctx, nodeOf(entry), 'badSecret', { key: entry.key });

    return undefined;
  }

  // A relative path means something different from every working directory, and one
  // inside the repository is a key one commit away from being published.
  if (kind === 'file' && !isAbsolute(name) && !name.startsWith('~/')) {
    report(ctx, nodeOf(entry), 'secretFileRelative', { key: entry.key });

    return undefined;
  }

  return { kind, name };
}

/** A value written out, or a reference when it starts like one. */
function valueOf(ctx: Context, entry: Entry | undefined): Value | undefined {
  const value = stringOf(ctx, entry);

  if (value === undefined || !entry) {
    return undefined;
  }

  return /^(keylo|env|file):/.test(value) ? secretOf(ctx, entry) : value;
}

/**
 * A block of named parts, or one `keylo:` item holding them all. Any other single
 * reference can't hold several parts, and says which it needs.
 */
function partsOf<T>(ctx: Context, entry: Entry | undefined, names: readonly string[], read: (fields: Map<string, Entry>, at: unknown) => T | undefined): T | { keylo: string } | undefined {
  if (!entry) {
    return undefined;
  }

  if (isScalar(entry.value) && entry.value.value !== null) {
    const ref = secretOf(ctx, entry);

    if (ref && ref.kind !== 'keylo') {
      report(ctx, nodeOf(entry), 'needsParts', { key: entry.key, parts: names.join(', ') });

      return undefined;
    }

    return ref ? { keylo: ref.name } : undefined;
  }

  const map = mapOf(ctx, entry);

  return map ? read(entries(ctx, map, names), entry.keyNode) : undefined;
}

function signingOf(ctx: Context, entry: Entry | undefined): Signing | undefined {
  return partsOf(ctx, entry, ['keystore', 'alias', 'storePassword', 'keyPassword'], (fields, at) => {
    const keystore = required(ctx, at, fields, 'keystore', (field) => secretOf(ctx, field));
    const alias = required(ctx, at, fields, 'alias', (field) => valueOf(ctx, field));
    const storePassword = required(ctx, at, fields, 'storePassword', (field) => secretOf(ctx, field));
    const keyPassword = fields.has('keyPassword') ? secretOf(ctx, fields.get('keyPassword')) : storePassword;

    return keystore && alias && storePassword && keyPassword ? { keystore, alias, storePassword, keyPassword } : undefined;
  });
}

function appStoreOf(ctx: Context, entry: Entry | undefined): AppStoreKey | undefined {
  return partsOf(ctx, entry, ['key', 'keyId', 'issuer'], (fields, at) => {
    const key = required(ctx, at, fields, 'key', (field) => secretOf(ctx, field));
    const keyId = required(ctx, at, fields, 'keyId', (field) => valueOf(ctx, field));
    const issuer = required(ctx, at, fields, 'issuer', (field) => valueOf(ctx, field));

    return key && keyId && issuer ? { key, keyId, issuer } : undefined;
  });
}

/**
 * The script a hook starts with `node <relative path>`, as written, for the check that it
 * exists. Anything else (an absolute path, a variable, a flag, another program) is the
 * hook's own business.
 */
export function hookScript(command: string): string | undefined {
  const match = /^\s*node\s+(?:"([^"]+)"|'([^']+)'|([^\s"';&|<>]+))/.exec(command);
  const script = match ? (match[1] ?? match[2] ?? match[3]) : undefined;

  if (!script || script.startsWith('-') || isAbsolute(script) || /^[A-Za-z]:/.test(script) || /[$%~]/.test(script)) {
    return undefined;
  }

  return script;
}

/**
 * A platform's hooks. They run in the app's root (`appRoot`, relative to the project) on
 * whichever machine runs the step, so a `node <script>` hook whose script isn't there,
 * relative to that root, is a warning: it would fail at build time.
 */
function hooksOf(ctx: Context, entry: Entry | undefined, appRoot: string): Hooks {
  const map = mapOf(ctx, entry);
  const hooks: Hooks = {};

  if (!map) {
    return hooks;
  }

  for (const [key, hook] of entries(ctx, map, HookIds)) {
    const command = stringOf(ctx, hook);

    if (command !== undefined) {
      hooks[key as HookId] = command;

      const script = hookScript(command);
      const path = script === undefined ? undefined : normalize(join(appRoot, script)).split(sep).join('/');

      if (path !== undefined && !existsSync(join(ctx.dir, path))) {
        report(ctx, nodeOf(hook), 'hookScriptNotFound', { hook: key, script: script as string, root: appRoot, path }, 'warning');
      }
    }
  }

  return hooks;
}

function androidOf(ctx: Context, entry: Entry, app: { root: string; framework: Framework }): AndroidTarget | undefined {
  const map = mapOf(ctx, entry);

  if (!map) {
    return undefined;
  }

  const fields = entries(ctx, map, ['root', 'module', 'id', 'versionCodeBase', 'signing', 'play', 'hooks']);
  const generated = app.framework === 'expo';
  const rootEntry = fields.get('root');
  const root = rootEntry ? pathOf(ctx, rootEntry, app.root, !generated) : resolvePath(ctx, entry.keyNode, 'root', app.framework === 'android' ? '.' : 'android', app.root, false);
  const module = fields.has('module') ? stringOf(ctx, fields.get('module')) : 'app';
  const id = required(ctx, entry.keyNode, fields, 'id', (field) => {
    const value = stringOf(ctx, field);

    if (value !== undefined && !ApplicationIdPattern.test(value)) {
      report(ctx, nodeOf(field), 'badApplicationId', { found: value });

      return undefined;
    }

    return value;
  });

  let versionCodeBase = 0;
  const offset = fields.get('versionCodeBase');

  if (offset) {
    if (isScalar(offset.value) && Number.isInteger(offset.value.value) && (offset.value.value as number) >= 0) {
      versionCodeBase = offset.value.value as number;
    } else {
      report(ctx, nodeOf(offset), 'notInteger', { key: 'versionCodeBase' });
    }
  }

  const signing = signingOf(ctx, fields.get('signing'));
  let play: AndroidTarget['play'];
  const playMap = mapOf(ctx, fields.get('play'));

  if (playMap) {
    const playFields = entries(ctx, playMap, ['key', 'track', 'console']);
    const key = required(ctx, fields.get('play')?.keyNode, playFields, 'key', (field) => secretOf(ctx, field));
    const track = playFields.has('track') ? stringOf(ctx, playFields.get('track')) : 'internal';

    const consoleEntry = playFields.get('console');
    const pasted = stringOf(ctx, consoleEntry);
    const dashboard = pasted === undefined ? undefined : playDashboard(pasted);

    if (consoleEntry && pasted !== undefined && !dashboard) {
      report(ctx, nodeOf(consoleEntry), 'badPlayConsole');
    }

    if (key && track) {
      play = { key, track, ...(dashboard ? { console: dashboard } : {}) };
    }
  }

  const hooks = hooksOf(ctx, fields.get('hooks'), app.root);

  if (root === undefined || module === undefined || id === undefined) {
    return undefined;
  }

  return { root, module, id, versionCodeBase, ...(signing ? { signing } : {}), ...(play ? { play } : {}), hooks };
}

function iosOf(ctx: Context, entry: Entry, app: { root: string; framework: Framework }): IosTarget | undefined {
  const map = mapOf(ctx, entry);

  if (!map) {
    return undefined;
  }

  const fields = entries(ctx, map, ['root', 'scheme', 'id', 'team', 'appStore', 'hooks']);
  const generated = app.framework === 'expo';
  const rootEntry = fields.get('root');
  const root = rootEntry ? pathOf(ctx, rootEntry, app.root, !generated) : resolvePath(ctx, entry.keyNode, 'root', app.framework === 'ios' ? '.' : 'ios', app.root, false);
  const scheme = required(ctx, entry.keyNode, fields, 'scheme', (field) => stringOf(ctx, field));
  const id = required(ctx, entry.keyNode, fields, 'id', (field) => {
    const value = stringOf(ctx, field);

    if (value !== undefined && !BundleIdPattern.test(value)) {
      report(ctx, nodeOf(field), 'badBundleId', { found: value });

      return undefined;
    }

    return value;
  });

  let team: string | undefined;
  const teamEntry = fields.get('team');

  if (teamEntry) {
    team = stringOf(ctx, teamEntry);

    if (team !== undefined && !TeamPattern.test(team)) {
      report(ctx, nodeOf(teamEntry), 'badTeam', { found: team });
      team = undefined;
    }
  }

  const appStore = appStoreOf(ctx, fields.get('appStore'));

  const hooks = hooksOf(ctx, fields.get('hooks'), app.root);

  if (root === undefined || scheme === undefined || id === undefined) {
    return undefined;
  }

  return { root, scheme, id, ...(team ? { team } : {}), ...(appStore ? { appStore } : {}), hooks };
}

/** Which platform blocks each framework may have. */
const PlatformsOf: Record<Framework, readonly Platform[]> = {
  expo: ['android', 'ios'],
  'react-native': ['android', 'ios'],
  flutter: ['android', 'ios'],
  android: ['android'],
  ios: ['ios'],
};

function appOf(ctx: Context, key: string, keyNode: unknown, value: unknown): App | undefined {
  if (!NamePattern.test(key)) {
    report(ctx, keyNode, 'badName', { name: key });
  }

  const map = mapOf(ctx, { key, keyNode, value });

  if (!map) {
    return undefined;
  }

  const fields = entries(ctx, map, ['framework', 'root', 'android', 'ios', 'tests', 'screenshots', 'biometrics']);
  const framework = required(ctx, keyNode, fields, 'framework', (field) => {
    const found = stringOf(ctx, field);

    if (found !== undefined && !(Frameworks as readonly string[]).includes(found)) {
      report(ctx, nodeOf(field), 'badFramework', { found, choices: Frameworks.join(', ') });

      return undefined;
    }

    return found as Framework | undefined;
  });
  const root = required(ctx, keyNode, fields, 'root', (field) => pathOf(ctx, field, '.', true));

  if (framework === undefined || root === undefined) {
    return undefined;
  }

  const allowed = PlatformsOf[framework];
  let android: AndroidTarget | undefined;
  let ios: IosTarget | undefined;

  for (const platform of Platforms) {
    const entry = fields.get(platform);

    if (!entry) {
      continue;
    }

    if (!allowed.includes(platform)) {
      report(ctx, entry.keyNode, 'wrongPlatform', { platform, framework });
      continue;
    }

    if (platform === 'android') {
      android = androidOf(ctx, entry, { root, framework });
    } else {
      ios = iosOf(ctx, entry, { root, framework });
    }
  }

  if (!fields.has('android') && !fields.has('ios')) {
    report(ctx, keyNode, 'noPlatform', { name: key });

    return undefined;
  }

  const tests = fields.has('tests') ? pathOf(ctx, fields.get('tests'), root, true) : undefined;
  // A folder screenshots are saved into is made when they are, so it needn't be there yet.
  const screenshots = fields.has('screenshots') ? pathOf(ctx, fields.get('screenshots'), root, false) : undefined;
  const biometricsField = fields.get('biometrics');
  const biometricsValue = biometricsField ? stringOf(ctx, biometricsField) : undefined;

  if (biometricsField && biometricsValue !== undefined && biometricsValue !== 'match') {
    report(ctx, nodeOf(biometricsField), 'badBiometrics', { found: biometricsValue });
  }

  return {
    key,
    framework,
    root,
    ...(android ? { android } : {}),
    ...(ios ? { ios } : {}),
    ...(tests !== undefined ? { tests } : {}),
    ...(screenshots !== undefined ? { screenshots } : {}),
    ...(biometricsValue === 'match' ? { biometrics: 'match' as const } : {}),
  };
}

/**
 * A Flutter app's `version: 1.2.3+45` in its pubspec.yaml, split: the marketing version and,
 * when there is one, the build number after the `+`. Read as a line, as Flutter's own tool
 * does, so the file is never re-serialized.
 */
export const PubspecVersion = /^version:[ \t]*(["']?)([0-9][^\s+"'#]*)(?:\+(\d+))?\1[ \t]*(?:#.*)?$/m;

export function pubspecVersion(text: string): { readonly name: string; readonly build?: number } | undefined {
  const found = PubspecVersion.exec(text);

  if (!found?.[2]) {
    return undefined;
  }

  return { name: found[2], ...(found[3] ? { build: Number(found[3]) } : {}) };
}

/** The `x.y.z` in the named file: `file.json#a.b` is a key path into JSON, a Gradle file its `versionName`. */
function versionSourceOf(ctx: Context, entry: Entry | undefined): VersionSource | undefined {
  const value = stringOf(ctx, entry);

  if (value === undefined || !entry) {
    return undefined;
  }

  const [path = '', key] = value.split('#', 2);
  const file = resolvePath(ctx, nodeOf(entry), entry.key, path, '.', false);

  if (file === undefined) {
    return undefined;
  }

  const isJson = file.endsWith('.json');
  const isGradle = /\.gradle(\.kts)?$/.test(file);
  const isPubspec = file === 'pubspec.yaml' || file.endsWith('/pubspec.yaml');

  if ((isJson && !key) || (!isJson && !isGradle && !isPubspec) || ((isGradle || isPubspec) && key)) {
    report(ctx, nodeOf(entry), 'badVersionFile', { found: value });

    return undefined;
  }

  const full = join(ctx.dir, file);

  if (!existsSync(full)) {
    report(ctx, nodeOf(entry), 'pathNotFound', { path: file }, 'warning');

    return { file, ...(key ? { key } : {}) };
  }

  const text = readFileSync(full, 'utf8');

  if (isJson && key) {
    let found: unknown;

    try {
      found = key.split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), JSON.parse(text));
    } catch {
      found = undefined;
    }

    if (typeof found !== 'string') {
      report(ctx, nodeOf(entry), 'versionKeyNotFound', { key, file });
    }

    return { file, key };
  }

  if (isPubspec) {
    if (pubspecVersion(text) === undefined) {
      report(ctx, nodeOf(entry), 'versionKeyNotFound', { key: 'version', file });
    }

    return { file };
  }

  if (!/versionName\s*=?\s*["']/.test(text)) {
    report(ctx, nodeOf(entry), 'noVersionName', { file });
  }

  return { file };
}

function recipesOf(ctx: Context, entry: Entry | undefined): Recipe[] {
  const map = mapOf(ctx, entry);
  const recipes: Recipe[] = [];

  if (!map) {
    return recipes;
  }

  for (const [name, recipe] of entries(ctx, map, 'any')) {
    if (!NamePattern.test(name)) {
      report(ctx, recipe.keyNode, 'badName', { name });
      continue;
    }

    // The short form, `name: command`, runs on this PC from the project's folder.
    if (isScalar(recipe.value)) {
      const run = stringOf(ctx, recipe);

      if (run !== undefined) {
        recipes.push({ name, run, platform: 'android', cwd: '.' });
      }

      continue;
    }

    const fields = mapOf(ctx, recipe) ? entries(ctx, recipe.value as YAMLMap, ['run', 'platform', 'cwd']) : undefined;

    if (!fields) {
      continue;
    }

    const run = required(ctx, recipe.keyNode, fields, 'run', (field) => stringOf(ctx, field));
    const platform = fields.has('platform') ? choiceOf(ctx, fields.get('platform'), Platforms) : 'android';
    const cwd = fields.has('cwd') ? pathOf(ctx, fields.get('cwd'), '.', true) : '.';

    if (run !== undefined && platform !== undefined && cwd !== undefined) {
      recipes.push({ name, run, platform, cwd });
    }
  }

  return recipes;
}

/** A link to open on a device: https, or an app's own scheme. Never a file, script or intent. */
const LinkPattern = /^(?!(?:javascript|file|content|intent|data|about|blob):)[a-z][a-z0-9+.-]{0,30}:\S{1,500}$/i;

/** A Wear OS capability's name, as an app declares it in its wear.xml. */
const CapabilityPattern = /^[A-Za-z0-9_.-]{1,80}$/;

function devicesOf(ctx: Context, entry: Entry | undefined): DevicesExtras {
  const none: DevicesExtras = { links: [], pushes: [], typing: [] };
  const map = mapOf(ctx, entry);

  if (!map) {
    return none;
  }

  const fields = entries(ctx, map, ['links', 'pushes', 'typing', 'wear']);
  const links: { name: string; url: string }[] = [];
  const pushes: { name: string; file: string }[] = [];
  const typing: string[] = [];
  let wear: DevicesExtras['wear'];

  const named = mapOf(ctx, fields.get('links'));

  if (named) {
    for (const [name, link] of entries(ctx, named, 'any')) {
      const url = stringOf(ctx, link);

      if (url !== undefined && !LinkPattern.test(url)) {
        report(ctx, nodeOf(link), 'badLink', { found: url });
      } else if (url !== undefined) {
        links.push({ name, url });
      }
    }
  }

  const files = mapOf(ctx, fields.get('pushes'));

  if (files) {
    for (const [name, push] of entries(ctx, files, 'any')) {
      const file = pathOf(ctx, push, '.', true);

      if (file !== undefined) {
        pushes.push({ name, file });
      }
    }
  }

  const list = fields.get('typing');

  if (list) {
    if (!isSeq(list.value)) {
      report(ctx, nodeOf(list), 'notList', { key: 'typing' });
    } else {
      for (const item of list.value.items) {
        if (isScalar(item) && typeof item.value === 'string' && item.value.trim() !== '' && item.value.length <= 200) {
          typing.push(item.value.trim());
        } else {
          report(ctx, item, 'notString', { key: 'typing' });
        }
      }
    }
  }

  const wearMap = mapOf(ctx, fields.get('wear'));

  if (wearMap) {
    const sides = entries(ctx, wearMap, ['phone', 'watch']);
    const side = (key: 'phone' | 'watch') => {
      const value = sides.has(key) ? stringOf(ctx, sides.get(key)) : undefined;

      if (value !== undefined && !CapabilityPattern.test(value)) {
        report(ctx, nodeOf(sides.get(key) as Entry), 'badCapability', { found: value });

        return undefined;
      }

      return value;
    };
    const phone = side('phone');
    const watch = side('watch');

    wear = { ...(phone ? { phone } : {}), ...(watch ? { watch } : {}) };
  }

  return { links, pushes, typing, ...(wear ? { wear } : {}) };
}

/**
 * Reads `fluxon.yaml`'s text. `dir` is the folder holding it, which every path in the
 * file is relative to and which the checks for files on disk look in.
 */
export function parseProject(text: string, dir: string): ProjectRead {
  const lines = new LineCounter();
  const ctx: Context = { dir, lines, problems: [] };
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false });

  // Placed by the error's offset: the library fills in `linePos` only with prettyErrors,
  // which also writes the offending line into the message.
  for (const error of doc.errors) {
    const { line, col } = lines.linePos(error.pos[0]);

    ctx.problems.push({ severity: 'error', line, column: col, code: 'syntax', values: { detail: tidyMessage(error.message) } });
  }

  if (doc.errors.length > 0) {
    return { problems: ctx.problems };
  }

  if (!isMap(doc.contents)) {
    report(ctx, doc.contents, 'empty');

    return { problems: ctx.problems };
  }

  const top = entries(ctx, doc.contents, ['fluxon', 'name', 'icon', 'apps', 'versions', 'recipes', 'devices']);
  const schema = top.get('fluxon');

  if (!schema) {
    report(ctx, doc.contents, 'missing', { key: 'fluxon' });
  } else if (!isScalar(schema.value) || schema.value.value !== SchemaVersion) {
    report(ctx, nodeOf(schema), 'schema', { found: isScalar(schema.value) ? String(schema.value.value) : '', supported: SchemaVersion });
  }

  const name = required(ctx, doc.contents, top, 'name', (entry) => stringOf(ctx, entry));
  const iconEntry = top.get('icon');
  const iconText = stringOf(ctx, iconEntry);
  let icon: string | undefined;

  if (iconEntry && iconText !== undefined) {
    if (isIconType(iconText)) {
      icon = pathOf(ctx, iconEntry, '.', true);
    } else {
      report(ctx, nodeOf(iconEntry), 'badIcon', { path: iconText, types: IconTypes.join(' ') });
    }
  }
  const apps: App[] = [];
  const appsMap = required(ctx, doc.contents, top, 'apps', (entry) => mapOf(ctx, entry));

  if (appsMap) {
    for (const pair of appsMap.items as Pair[]) {
      const key = isScalar(pair.key) ? String(pair.key.value) : '';
      const app = appOf(ctx, key, pair.key, pair.value);

      if (app) {
        apps.push(app);
      }
    }

    if (appsMap.items.length === 0) {
      report(ctx, top.get('apps')?.keyNode, 'noApps');
    }
  }

  let versions: Project['versions'] = { numbers: 'store' };
  const versionsMap = mapOf(ctx, top.get('versions'));

  if (versionsMap) {
    const fields = entries(ctx, versionsMap, ['marketing', 'numbers']);
    const marketing = versionSourceOf(ctx, fields.get('marketing'));
    const numbers = fields.has('numbers') ? choiceOf(ctx, fields.get('numbers'), NumberSources) : 'store';

    versions = { ...(marketing ? { marketing } : {}), numbers: numbers ?? 'store' };
  }

  const recipes = recipesOf(ctx, top.get('recipes'));
  const devices = devicesOf(ctx, top.get('devices'));
  const problems = [...ctx.problems].sort((a, b) => a.line - b.line || a.column - b.column);

  if (problems.some((problem) => problem.severity === 'error') || name === undefined) {
    return { problems };
  }

  return { project: { name, ...(icon ? { icon } : {}), apps, versions, recipes, devices }, problems };
}

/** Reads the file itself; the paths in it are taken from the folder it is in. */
export function readProject(file: string): ProjectRead {
  return parseProject(readFileSync(file, 'utf8'), dirname(file));
}

/**
 * The `fluxon.yaml` for a folder: in it, or in the nearest folder above that has one,
 * stopping at the repository's top (the folder holding `.git`), as git finds its own.
 */
export function findProjectFile(from: string): string | undefined {
  let dir = from;

  for (;;) {
    const candidate = join(dir, ProjectFileName);

    if (existsSync(candidate)) {
      return candidate;
    }

    const parent = dirname(dir);

    if (existsSync(join(dir, '.git')) || parent === dir) {
      return undefined;
    }

    dir = parent;
  }
}
