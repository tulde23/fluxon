/**
 * Builds a project's iOS app from its `fluxon.yaml` (2026-11-30): Fluxon's own iOS step,
 * as androidBuild.ts is its Android one, for Expo, React Native, Flutter and native Xcode apps.
 *
 * THREE VARIANTS
 *   simulator          a Debug build for the Simulator, for use with Metro.
 *   simulator-release  a Release build for the Simulator, its JavaScript bundled in.
 *   testflight         an archive, exported as an .ipa and, with `upload`, sent to App
 *                      Store Connect for TestFlight.
 *
 * WHERE IT RUNS
 *   On the Mac, in the project's checkout there, as one shell script Fluxon writes per
 *   job (`iosScript`) and runs detached under `script`, as orb's releases always ran, so
 *   it outlives the window and the ssh session (service.ts). On a Mac, the same script
 *   runs in place. Nothing of Fluxon's is needed there: Xcode, git, perl, CocoaPods,
 *   Node for an Expo app, and Flutter for a Flutter app.
 *
 * WHAT HAPPENS BEFORE, ON THIS PC (`prepareIos`)
 *   App Store Connect is asked, with the key fluxon.yaml names, for the highest build
 *   number it holds and whether the version is still open. The Mac is told only the
 *   answer, and gets the key itself over ssh's stdin, into a file in its job folder that
 *   the script deletes when it ends: xcodebuild signs and uploads with it by path.
 *
 * THE RULES, CARRIED OVER FROM ORBIT'S `orb ios release` (each one a refused upload or a
 * failed build; tools/orbit-cli/lib/commands/ios.mjs has the stories):
 *   - the build number is the file's, plus one with `bump`, then past the store's highest
 *     across every version; never lowered (decideCode, as Android's);
 *   - it is written as text, so a CRLF file stays CRLF and the diff is one line;
 *   - an Expo app prebuilds after it is written (it reaches CFBundleVersion only then),
 *     with --clean when the marketing version moved (the watch and extensions kept the
 *     old one otherwise), and pods always follow a prebuild;
 *   - pods run with a UTF-8 locale, or CocoaPods dies over ssh;
 *   - the archive is read back with PlistBuddy, and every app and extension in it must
 *     carry the version and build that were meant, before anything is exported;
 *   - export with manageAppVersionAndBuildNumber false, or Xcode renumbers the build;
 *   - sign automatically with -allowProvisioningUpdates and the API key by path; upload
 *     with xcodebuild's own export, never altool;
 *   - never CODE_SIGNING_ALLOWED=NO for a simulator app (its Keychain refuses it) and
 *     never -sdk iphonesimulator (a watch target then fails).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { type AppStoreCredentials, AppStoreClient, type Fetch } from './appStore.ts';
import { flutterPin, macPinnedFlutter } from './flutterSdk.ts';
import { hookEnv, shellExports } from './hookEnv.ts';
import { macJsDeps } from './jsDeps.ts';
import { ownScript } from '../modules/builds/ownScript.ts';
import { type KeyloFound, type KeyloReadAll, type KeyloWanted, keyloItems, keyloReadAllOrEach } from './keylo.ts';
import { localSource } from './keys.ts';
import { type App, type AppStoreKey, type Hooks, type IosTarget, type Project, pubspecVersion, type SecretRef, type Value } from './project.ts';

export const IosVariants = ['simulator', 'simulator-release', 'testflight'] as const;
export type IosVariant = (typeof IosVariants)[number];

export interface IosOptions {
  /** `expo prebuild --clean` first. */
  readonly clean?: boolean;

  /** `expo prebuild` first (a TestFlight build of an Expo app always prebuilds). */
  readonly prebuild?: boolean;

  /** Raise the build number by one. */
  readonly bump?: boolean;

  /** Send the archive to App Store Connect once built and checked. */
  readonly upload?: boolean;

  /** Put the new build number on main once the rest has worked. */
  readonly push?: boolean;
}

export type NumberKind = 'expo' | 'pbxproj' | 'plist' | 'pubspec';

/** A file holding the build number, relative to the project, with forward slashes. */
export interface NumberFile {
  readonly file: string;
  readonly kind: NumberKind;
}

/** One part of the App Store Connect key: a Keylo name, or a value or file found on this PC. */
export type KeyPart = { readonly keylo: string } | { readonly text: string } | { readonly file: string };

export interface KeySource {
  readonly key: KeyPart;
  readonly keyId: KeyPart;
  readonly issuer: KeyPart;
}

export interface IosPlan {
  readonly app: string;
  readonly variant: IosVariant;
  readonly framework: App['framework'];

  /** The app's folder and its Xcode folder, relative to the project. */
  readonly appRoot: string;
  readonly iosRoot: string;
  readonly scheme: string;
  readonly bundleId: string;
  readonly team?: string;
  readonly hooks: Hooks;

  readonly clean: boolean;
  readonly prebuild: boolean;
  readonly bump: boolean;
  readonly upload: boolean;
  readonly push: boolean;

  /** Whether App Store Connect is asked for the highest build number (`versions.numbers: store`). */
  readonly store: boolean;

  /** Where the build number is written, when this build sets one. */
  readonly numbers: readonly NumberFile[];

  /** The Xcode project file, relative to the project, where the marketing version may be. */
  readonly pbxproj?: string;

  /** The marketing version in this PC's checkout, which App Store Connect is asked about. */
  readonly marketing?: string;

  /** Where the App Store Connect key comes from, when this build uses one. */
  readonly key?: KeySource;

  /** Whether the Mac's keychain must be unlocked: a TestFlight build signs for distribution. */
  readonly keychain: boolean;

  /** The Flutter version a Flutter app pins (flutterSdk.ts), which the Mac must build with. */
  readonly flutterVersion?: string;
}

export type IosPlanProblem =
  | { readonly problem: 'noApp'; readonly apps: readonly string[] }
  | { readonly problem: 'whichApp'; readonly apps: readonly string[] }
  | { readonly problem: 'noIos'; readonly app: string }
  | { readonly problem: 'noBuildNumber'; readonly app: string }
  | { readonly problem: 'noReleaseSimulator'; readonly app: string }
  | { readonly problem: 'noAppStoreKey'; readonly app: string }
  | { readonly problem: 'keyNotFound'; readonly part: string }
  | { readonly problem: 'noKeylo' };

const isProblem = (value: unknown): value is IosPlanProblem => typeof value === 'object' && value !== null && 'problem' in value;

/** Picks the app: the one named, or the only one with an iOS side. */
export function chooseIosApp(project: Project, name: string | undefined): (App & { readonly ios: IosTarget }) | IosPlanProblem {
  const ios = project.apps.filter((app): app is App & { ios: IosTarget } => app.ios !== undefined);

  if (name) {
    const found = project.apps.find((app) => app.key === name);

    if (!found) {
      return { problem: 'noApp', apps: project.apps.map((app) => app.key) };
    }

    return found.ios ? (found as App & { ios: IosTarget }) : { problem: 'noIos', app: name };
  }

  if (ios.length === 1 && ios[0]) {
    return ios[0];
  }

  return { problem: 'whichApp', apps: ios.map((app) => app.key) };
}

const readIfThere = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** `"buildNumber": "12"` in an Expo app.json, exactly once. */
const ExpoNumber = /"buildNumber"\s*:\s*"(\d+)"/g;
const PbxNumber = /CURRENT_PROJECT_VERSION = (\d+);/g;
const PlistNumber = /<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/g;

/** The Xcode project file under the iOS folder, relative to the project. */
export function findPbxproj(dir: string, iosRoot: string): string | undefined {
  try {
    const project = readdirSync(join(dir, iosRoot)).find((name) => name.endsWith('.xcodeproj'));

    return project && existsSync(join(dir, iosRoot, project, 'project.pbxproj')) ? `${iosRoot === '.' ? '' : `${iosRoot}/`}${project}/project.pbxproj` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where an app's build number is written. Expo: app.json's `expo.ios.buildNumber`,
 * which must be there already (the generated project takes it from there). React Native
 * and native: the Xcode project's CURRENT_PROJECT_VERSION, and the target's Info.plist
 * too when it holds a number of its own rather than `$(CURRENT_PROJECT_VERSION)`.
 */
export function numberFiles(app: App & { readonly ios: IosTarget }, dir: string): NumberFile[] {
  // Flutter: the `+45` of the pubspec's `version: 1.2.3+45`, which Flutter's tool writes
  // into Generated.xcconfig as FLUTTER_BUILD_NUMBER, and the Info.plist reads from there.
  if (app.framework === 'flutter') {
    const file = `${app.root === '.' ? '' : `${app.root}/`}pubspec.yaml`;
    const text = readIfThere(join(dir, file));

    return text && pubspecVersion(text)?.build !== undefined ? [{ file, kind: 'pubspec' }] : [];
  }

  if (app.framework === 'expo') {
    const file = `${app.root === '.' ? '' : `${app.root}/`}app.json`;
    const text = readIfThere(join(dir, file));

    return text && [...text.matchAll(ExpoNumber)].length === 1 ? [{ file, kind: 'expo' }] : [];
  }

  const found: NumberFile[] = [];
  const pbxproj = findPbxproj(dir, app.ios.root);

  if (pbxproj && PbxNumber.test(readIfThere(join(dir, pbxproj)) ?? '')) {
    found.push({ file: pbxproj, kind: 'pbxproj' });
  }

  PbxNumber.lastIndex = 0;

  const plist = `${app.ios.root === '.' ? '' : `${app.ios.root}/`}${app.ios.scheme}/Info.plist`;
  const plistText = readIfThere(join(dir, plist));

  if (plistText && [...plistText.matchAll(PlistNumber)].length === 1) {
    found.push({ file: plist, kind: 'plist' });
  }

  return found;
}

/** The marketing version in this PC's checkout: app.json's for Expo, the pubspec's for Flutter, else the Xcode project's. */
export function marketingVersion(app: App & { readonly ios: IosTarget }, dir: string): string | undefined {
  if (app.framework === 'flutter') {
    return pubspecVersion(readIfThere(join(dir, app.root, 'pubspec.yaml')) ?? '')?.name;
  }

  if (app.framework === 'expo') {
    try {
      const json = JSON.parse(readIfThere(join(dir, app.root, 'app.json')) ?? '') as { expo?: { version?: unknown } };

      return typeof json.expo?.version === 'string' ? json.expo.version : undefined;
    } catch {
      return undefined;
    }
  }

  const pbxproj = findPbxproj(dir, app.ios.root);
  const found = /MARKETING_VERSION = ([0-9][0-9.]*);/.exec(pbxproj ? (readIfThere(join(dir, pbxproj)) ?? '') : '');

  return found?.[1];
}

/** Where each part of the key comes from, checked on this PC: Keylo's names, or found here. */
async function keySource(appStore: AppStoreKey, appDir: string, keylo: KeyloFound, env: NodeJS.ProcessEnv, home: string): Promise<KeySource | IosPlanProblem> {
  const parts: Record<'key' | 'keyId' | 'issuer', SecretRef | Value> =
    'keylo' in appStore
      ? { key: { kind: 'keylo', name: `${appStore.keylo}/key` }, keyId: { kind: 'keylo', name: `${appStore.keylo}/keyId` }, issuer: { kind: 'keylo', name: `${appStore.keylo}/issuer` } }
      : appStore;
  const items = keylo.ok && Object.values(parts).some((ref) => typeof ref !== 'string' && ref.kind === 'keylo') ? await keyloItems(keylo.path) : undefined;
  const source: Partial<Record<'key' | 'keyId' | 'issuer', KeyPart>> = {};

  for (const name of ['key', 'keyId', 'issuer'] as const) {
    const ref = parts[name];

    if (typeof ref === 'string') {
      source[name] = { text: ref };
      continue;
    }

    if (ref.kind === 'keylo') {
      if (!keylo.ok) {
        return { problem: 'noKeylo' };
      }

      if (!items?.has(ref.name)) {
        return { problem: 'keyNotFound', part: ref.name };
      }

      source[name] = { keylo: ref.name };
      continue;
    }

    const found = localSource(ref, appDir, name === 'key', env, home);

    if (!found || (found.kind !== 'localFile' && found.kind !== 'localText')) {
      return { problem: 'keyNotFound', part: `${ref.kind}:${ref.name}` };
    }

    source[name] = found.kind === 'localFile' ? { file: found.path } : { text: found.text };
  }

  return source as KeySource;
}

/** The steps' plan for one app's iOS variant. Reads Keylo's names (never a value) to check the key is there. */
export async function planIosBuild(
  project: Project,
  dir: string,
  appName: string | undefined,
  variant: IosVariant,
  options: IosOptions & { readonly keylo: KeyloFound; readonly env?: NodeJS.ProcessEnv; readonly home?: string },
): Promise<IosPlan | IosPlanProblem> {
  const chosen = chooseIosApp(project, appName);

  if (isProblem(chosen)) {
    return chosen;
  }

  const ios = chosen.ios;
  const release = variant === 'testflight';

  // Flutter builds Release only for a device: its ahead-of-time compiler has no Simulator target.
  if (chosen.framework === 'flutter' && variant === 'simulator-release') {
    return { problem: 'noReleaseSimulator', app: chosen.key };
  }

  const store = release && project.versions.numbers === 'store' && ios.appStore !== undefined;
  const numbered = release && (options.bump === true || store || options.push === true);
  const numbers = numbered ? numberFiles(chosen, dir) : [];

  if (numbered && numbers.length === 0) {
    return { problem: 'noBuildNumber', app: chosen.key };
  }

  if (release && options.upload && !ios.appStore) {
    return { problem: 'noAppStoreKey', app: chosen.key };
  }

  let key: KeySource | undefined;

  if (release && ios.appStore) {
    const source = await keySource(ios.appStore, join(dir, chosen.root), options.keylo, options.env ?? process.env, options.home ?? homedir());

    if (isProblem(source)) {
      return source;
    }

    key = source;
  }

  const pbxproj = chosen.framework === 'expo' ? undefined : findPbxproj(dir, ios.root);
  const marketing = release ? marketingVersion(chosen, dir) : undefined;
  const pin = chosen.framework === 'flutter' ? flutterPin(join(dir, chosen.root), dir) : undefined;

  return {
    app: chosen.key,
    variant,
    framework: chosen.framework,
    appRoot: chosen.root,
    iosRoot: ios.root,
    scheme: ios.scheme,
    bundleId: ios.id,
    ...(ios.team ? { team: ios.team } : {}),
    hooks: ios.hooks,
    clean: options.clean === true,
    prebuild: options.prebuild === true,
    bump: release && options.bump === true,
    upload: release && options.upload === true,
    push: release && options.push === true,
    store,
    numbers,
    ...(pbxproj ? { pbxproj } : {}),
    ...(marketing ? { marketing } : {}),
    ...(key ? { key } : {}),
    keychain: release,
    ...(pin ? { flutterVersion: pin.version } : {}),
  };
}

/** A part's value: from what Keylo handed over, a file on this PC, or as written. */
function partValue(part: KeyPart, fromKeylo: ReadonlyMap<string, string>): string | undefined {
  if ('text' in part) {
    return part.text;
  }

  if ('file' in part) {
    return readIfThere(part.file);
  }

  return fromKeylo.get(part.keylo);
}

export type KeyRead = AppStoreCredentials | { readonly missing: string };

/** What `readIosSecrets` read: the key (when there is one), the other names asked for, and Keylo's refusal if any. */
export interface IosSecrets {
  readonly credentials?: KeyRead;
  readonly values: ReadonlyMap<string, string>;

  /** Why Keylo handed nothing over (its own message, names only); absent when it did or wasn't asked. */
  readonly problem?: string;
}

/**
 * The key's parts and any `more` Keylo names (the Mac's keychain password) in ONE `keylo run`,
 * so a build asks for one identity check, not one per part (2026-12-16). The .p8 is handed over
 * as a file, as a private key should be; the rest as variables. Parts fluxon.yaml gives as a
 * file or text on this PC are read here, without Keylo, as before. Never printed by anybody.
 */
export async function readIosSecrets(
  source: KeySource | undefined,
  keylo: KeyloFound,
  more: readonly string[] = [],
  read: (path: string, wanted: readonly KeyloWanted[]) => Promise<KeyloReadAll> = (path, wanted) => keyloReadAllOrEach(path, wanted, ownScript('keylo-read.cjs')),
): Promise<IosSecrets> {
  const wanted: KeyloWanted[] = [];

  for (const name of ['key', 'keyId', 'issuer'] as const) {
    const part = source?.[name];

    if (part && 'keylo' in part && !wanted.some((want) => want.name === part.keylo)) {
      wanted.push({ name: part.keylo, ...(name === 'key' ? { file: true } : {}) });
    }
  }

  for (const name of more) {
    if (!wanted.some((want) => want.name === name)) {
      wanted.push({ name });
    }
  }

  let values: ReadonlyMap<string, string> = new Map();
  let problem: string | undefined;

  if (wanted.length > 0) {
    const answer = keylo.ok ? await read(keylo.path, wanted) : { error: 'Keylo was not found' };

    if ('values' in answer) {
      values = answer.values;
    } else {
      problem = answer.error;
    }
  }

  return { ...(source ? { credentials: credentialsOf(source, values) } : {}), values, ...(problem ? { problem } : {}) };
}

/** The key's three parts, read, or why not. Never printed by anybody. */
export async function readKey(source: KeySource, keylo: KeyloFound): Promise<KeyRead> {
  return (await readIosSecrets(source, keylo)).credentials!;
}

/** The key's three parts from what was read, checked, or which part is missing. */
function credentialsOf(source: KeySource, fromKeylo: ReadonlyMap<string, string>): KeyRead {
  const key = partValue(source.key, fromKeylo);
  const keyId = partValue(source.keyId, fromKeylo)?.trim();
  const issuer = partValue(source.issuer, fromKeylo)?.trim();

  if (!key || !key.includes('PRIVATE KEY')) {
    return { missing: 'key' };
  }

  // Both go into the script as they are, so only the characters Apple uses get there.
  if (!keyId || !/^[A-Za-z0-9]{6,20}$/.test(keyId)) {
    return { missing: 'keyId' };
  }

  if (!issuer || !/^[A-Za-z0-9-]{6,64}$/.test(issuer)) {
    return { missing: 'issuer' };
  }

  return { key, keyId, issuer };
}

/** What the store said, and the key for the Mac, once `prepareIos` has asked. */
export interface Prepared {
  /** The highest build App Store Connect holds; null when none; undefined when not asked. */
  readonly highest?: number | null;
  readonly credentials?: AppStoreCredentials;

  /** The version App Store Connect was asked about, which the Mac must be building. */
  readonly checked?: string;
}

/**
 * Asks App Store Connect what a TestFlight build needs to know, on this PC, before the
 * Mac does anything: whether the version can still take builds (it stops here if not:
 * Apple would refuse the upload after the whole archive), and the highest build number
 * it holds. Reads the key for that, and hands it on for the Mac. A store that can't be
 * reached is said and gone past, as orb did: the file's own number is used then.
 */
export async function prepareIos(
  plan: IosPlan,
  keylo: KeyloFound,
  say: (line: string) => void,
  fetchImpl?: Fetch,
  given?: IosSecrets,
): Promise<Prepared | { readonly error: string }> {
  if (!plan.key) {
    return {};
  }

  // Read with the keychain password before the job started (one identity check), or now.
  const read = given?.credentials ? given : await readIosSecrets(plan.key, keylo);
  const credentials = read.credentials!;

  if ('missing' in credentials) {
    if (read.problem) {
      say(`fluxon: Keylo: ${read.problem}`);
    }

    return { error: `the App Store Connect key's ${credentials.missing} couldn't be read; "fluxon keys" shows where fluxon.yaml says it is` };
  }

  const client = new AppStoreClient(credentials, fetchImpl);
  let highest: number | null | undefined;

  try {
    const appId = await client.appId(plan.bundleId);

    if (plan.marketing) {
      const version = await client.versionClosed(appId, plan.marketing);

      if (version.closed) {
        return { error: `version ${plan.marketing} is ${version.state} in App Store Connect and takes no more builds: raise the version first (Set version)` };
      }

      say(`fluxon: App Store Connect: version ${plan.marketing} can take builds`);
    }

    if (plan.store) {
      highest = await client.highestBuild(appId);
      say(`fluxon: App Store Connect's highest build number for ${plan.bundleId}: ${highest ?? 'none yet'}`);
    }
  } catch (error) {
    say(`fluxon: App Store Connect couldn't be asked (${error instanceof Error ? error.message : String(error)}); going on with the file's own build number`);
  }

  return { ...(highest !== undefined ? { highest } : {}), credentials, ...(plan.marketing ? { checked: plan.marketing } : {}) };
}

const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * A folder on the Mac for the shell, quoted, with a leading `~/` as the home folder: the
 * Mac's checkout is often kept as `~/<folder>`, and a quoted `~` is never expanded
 * (the first real run stopped at "no checkout at ~/…", 2026-11-30).
 */
export const macFolder = (path: string): string => (path === '~' ? '"$HOME"' : path.startsWith('~/') ? `"$HOME"/${quote(path.slice(2))}` : quote(path));

/** A path under the checkout, for the script: `"$P"/client/ios`, or `"$P"` for the root. */
const under = (root: string, path: string): string => (path === '.' || path === '' ? `"${root}"` : `"${root}"/${quote(path)}`);

/**
 * The shell script for the Mac: every step, in order, each announced with a `fluxon:`
 * line, stopping at the first that fails. `checkout` is the project's folder there;
 * `jobDir` the job's own (the key, when sent, is `$J/asc.p8`); `exitFile` where its code
 * goes, which is how a detached job's end is known (service.ts `detachedFollow`).
 */
export function iosScript(plan: IosPlan, prepared: Prepared, where: { readonly checkout: string; readonly jobDir: string; readonly exitFile: string; readonly path: string }): string {
  const release = plan.variant === 'testflight';
  const expo = plan.framework === 'expo';
  const flutter = plan.framework === 'flutter';
  const bundled = plan.framework === 'expo' || plan.framework === 'react-native';
  const configuration = plan.variant === 'simulator' ? 'Debug' : 'Release';
  const hasKey = prepared.credentials !== undefined;
  const lines: string[] = [];
  const add = (...more: string[]) => lines.push(...more);
  const exports = shellExports(hookEnv('ios', plan.variant, configuration === 'Release'));
  const hook = (which: 'beforeBuild' | 'afterBuild') => {
    const command = plan.hooks[which];

    if (command) {
      add(`say "hook ${which}"`, `(${exports} cd "$A" && ${command}) || fail "the ${which} hook failed"`);
    }
  };

  add(
    '#!/bin/sh',
    where.path,
    `J=${quote(where.jobDir)}`,
    // The key is deleted however the script ends, and the code it ends with is written
    // where the follower looks for it.
    `trap 'c=$?; rm -f "$J/asc.p8"; echo $c > ${quote(where.exitFile)}' EXIT`,
    `say() { printf '\\nfluxon: %s\\n' "$*"; }`,
    `fail() { printf 'fluxon: %s\\n' "$*" >&2; exit 1; }`,
    // Push HEAD of $1 to main; where main takes only pull requests (GH006, GH013), to the branch $2
    // instead, with the line Fluxon opens the pull request from (set-version.cjs's pushMain).
    `push_main() { O=$(git -C "$1" push --quiet origin HEAD:main 2>&1) && return 0; case "$O" in *GH006*|*GH013*|*[Pp]rotected\\ branch*|*repository\\ rule*|*[Pp]ull\\ request*) ;; *) printf '%s\\n' "$O" >&2; return 1;; esac; git -C "$1" push --quiet --force origin "HEAD:refs/heads/$2" || return 1; printf 'fluxon: pull-request %s :: %s\\n' "$2" "$3"; return 2; }`,
    // CocoaPods dies on a non-UTF-8 locale, which is what a non-interactive ssh gets.
    'case "$LC_ALL$LC_CTYPE$LANG" in *[Uu][Tt][Ff]-8*|*[Uu][Tt][Ff]8*) ;; *) export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 ;; esac',
    `cd ${macFolder(where.checkout)} || fail "no checkout at ${where.checkout.replace(/"/g, '')} on this Mac"`,
    'P=$(pwd)',
    // PlistBuddy reads binary plists, as an archive's are; FLUXON_PLISTBUDDY is for the tests.
    'PB="${FLUXON_PLISTBUDDY:-/usr/libexec/PlistBuddy}"',
    `A=${under('$P', plan.appRoot)}`,
    `I=${under('$P', plan.iosRoot)}`,
  );

  // A JavaScript app's packages, when missing or older than its lockfile (jsDeps.ts): CocoaPods
  // and the hooks read node_modules.
  if (bundled) {
    add(macJsDeps);
  }

  hook('beforeBuild');

  // The build number: read, decided, written, committed (TestFlight only).
  if (release && plan.numbers.length > 0) {
    const first = plan.numbers[0] as NumberFile;

    add(
      // `-` reads stdin, for main's copy in the push below.
      `num_read() { case $1 in`,
      `  expo) perl -0ne '@m = /"buildNumber"\\s*:\\s*"(\\d+)"/g; print $m[0] if @m == 1' "$2" ;;`,
      `  pbxproj) perl -0ne '@m = /CURRENT_PROJECT_VERSION = (\\d+);/g; print((sort { $b <=> $a } @m)[0]) if @m' "$2" ;;`,
      `  plist) perl -0ne '@m = /<key>CFBundleVersion<\\/key>\\s*<string>(\\d+)<\\/string>/g; print $m[0] if @m == 1' "$2" ;;`,
      `  pubspec) perl -0ne '@m = /^version:[ \\t]*["\\x27]?[0-9][^\\s+"\\x27#]*\\+(\\d+)/mg; print $m[0] if @m == 1' "$2" ;;`,
      `esac; }`,
      `num_write() { case $1 in`,
      `  expo) N=$3 perl -0pi -e 's/("buildNumber"\\s*:\\s*")\\d+(")/$1$ENV{N}$2/' "$2" ;;`,
      `  pbxproj) N=$3 perl -0pi -e 's/(CURRENT_PROJECT_VERSION = )\\d+;/$1$ENV{N};/g' "$2" ;;`,
      `  plist) N=$3 perl -0pi -e 's/(<key>CFBundleVersion<\\/key>\\s*<string>)\\d+(<\\/string>)/$1$ENV{N}$2/' "$2" ;;`,
      `  pubspec) N=$3 perl -0pi -e 's/^(version:[ \\t]*["\\x27]?[0-9][^\\s+"\\x27#]*\\+)\\d+/$1$ENV{N}/m' "$2" ;;`,
      `esac; }`,
      `write_all() { ${plan.numbers.map((entry) => `num_write ${entry.kind} "$1"/${quote(entry.file)} "$2" || return 1;`).join(' ')} }`,
      'say "build number"',
      `CUR=$(num_read ${first.kind} "$P"/${quote(first.file)})`,
      `[ -n "$CUR" ] || fail "no build number in ${first.file}"`,
      `NEXT=$((CUR + ${plan.bump ? 1 : 0}))`,
      `HIGHEST=${prepared.highest === undefined || prepared.highest === null ? '' : String(prepared.highest)}`,
      'if [ -n "$HIGHEST" ] && [ "$NEXT" -le "$HIGHEST" ]; then NEXT=$((HIGHEST + 1)); fi',
      `STORE=${prepared.highest === undefined ? quote('not asked') : prepared.highest === null ? quote('none yet') : String(prepared.highest)}`,
      'if [ "$NEXT" != "$CUR" ]; then',
      '  write_all "$P" "$NEXT" || fail "could not write the build number"',
      `  echo "build number $CUR -> $NEXT (App Store Connect's highest: $STORE)"`,
      `  git commit --quiet -m "Bump the iOS build number to $NEXT" -- ${plan.numbers.map((entry) => quote(entry.file)).join(' ')} || echo "fluxon: the new number is written but not committed"`,
      'else',
      `  echo "build number $CUR (App Store Connect's highest: $STORE)"`,
      'fi',
    );
  }

  // The marketing version the Mac builds: it must be the one App Store Connect was asked about.
  if (release) {
    add(
      expo
        ? `MV=$(cd "$A" && node -p "require('./app.json').expo.version" 2>/dev/null)`
        : flutter
          ? `MV=$(perl -0ne '@m = /^version:[ \\t]*["\\x27]?([0-9][^\\s+"\\x27#]*)/mg; print $m[0] if @m == 1' "$A/pubspec.yaml")`
          : plan.pbxproj
            ? `MV=$(perl -0ne '@m = /MARKETING_VERSION = ([0-9][0-9.]*);/g; print $m[0] if @m' "$P"/${quote(plan.pbxproj)})`
            : 'MV=',
    );

    if (prepared.checked) {
      add(
        `if [ -n "$MV" ] && [ "$MV" != ${quote(prepared.checked)} ]; then fail "this Mac builds version $MV, but App Store Connect was asked about ${prepared.checked}: put the Mac on this PC's code first (Match Mac)"; fi`,
      );
    }
  }

  // Expo's generated project.
  if (expo) {
    const plist = `"$I"/${quote(`${plan.scheme}/Info.plist`)}`;

    if (release) {
      add(
        // The marketing version moved: --clean, or the watch and extensions keep the old one.
        `GEN=$("$PB" -c 'Print :CFBundleShortVersionString' ${plist} 2>/dev/null)`,
        `CLEAN=${plan.clean ? '--clean' : ''}`,
        'if [ -z "$CLEAN" ] && [ -n "$GEN" ] && [ -n "$MV" ] && [ "$GEN" != "$MV" ]; then CLEAN=--clean; echo "fluxon: the generated project says $GEN and app.json $MV, so the prebuild is a clean one"; fi',
        'say "prebuild $CLEAN"',
        '(cd "$A" && npx expo prebuild --platform ios --no-install $CLEAN) || fail "expo prebuild failed"',
        'PREBUILT=1',
      );
    } else {
      add(
        `if [ -n ${quote(plan.clean || plan.prebuild ? 'yes' : '')} ] || [ ! -d "$I" ]; then`,
        `  say "prebuild${plan.clean ? ' --clean' : ''}"`,
        `  (cd "$A" && npx expo prebuild --platform ios --no-install${plan.clean ? ' --clean' : ''}) || fail "expo prebuild failed"`,
        '  PREBUILT=1',
        'fi',
      );
    }
  }

  // Flutter's own tool, every build: it writes Generated.xcconfig (the SDK's path, and the
  // version and build number from the pubspec, written just above), which the Xcode
  // project reads, and the plugins' registrant and Podfile entries. Flutter is often
  // installed outside Homebrew, so its usual places are added to the PATH.
  // A pinned version is FVM's, and goes first on the PATH; never another Flutter instead.
  if (flutter && plan.flutterVersion) {
    add(
      macPinnedFlutter(plan.flutterVersion),
      '[ -n "$F" ] || fail "Flutter $V, which this project pins, is not installed on this Mac. Run fvm install $V there."',
      'PATH="$F:$PATH"; export PATH',
    );
  } else if (flutter) {
    add(
      'for d in "$HOME/development/flutter/bin" "$HOME/flutter/bin" "$HOME/fvm/default/bin"; do [ -d "$d" ] && PATH="$PATH:$d"; done; export PATH',
      'command -v flutter >/dev/null 2>&1 || fail "Flutter is not on this Mac\'s PATH (looked in Homebrew, ~/development/flutter and ~/flutter)"',
    );
  }

  if (flutter) {
    add(
      ...(plan.clean ? ['say "flutter clean"', '(cd "$A" && flutter clean) || fail "flutter clean failed"'] : []),
      'say "flutter config"',
      `(cd "$A" && flutter build ios --config-only ${plan.variant === 'simulator' ? '--debug --simulator' : '--release'}) || fail "flutter build ios --config-only failed"`,
      'PREBUILT=1',
    );
  }

  // Pods: after a prebuild always, otherwise when the lock and what is installed differ.
  add(
    'if [ -f "$I/Podfile" ] && { [ -n "$PREBUILT" ] || ! cmp -s "$I/Podfile.lock" "$I/Pods/Manifest.lock"; }; then',
    '  say "pods"',
    '  if command -v pod >/dev/null 2>&1; then (cd "$I" && pod install) || fail "pod install failed"',
    expo ? '  else (cd "$A" && npx pod-install) || fail "pod install failed"' : '  else fail "CocoaPods is not installed on this Mac (brew install cocoapods)"',
    '  fi',
    'fi',
    'cd "$I" || fail "no iOS folder at $I"',
    'W=$(ls -d *.xcworkspace 2>/dev/null | head -n 1); WF=-workspace',
    'if [ -z "$W" ]; then W=$(ls -d *.xcodeproj 2>/dev/null | head -n 1); WF=-project; fi',
    `[ -n "$W" ] || fail "no Xcode workspace or project in ${plan.iosRoot}"`,
  );

  if (!release) {
    add(
      `say "xcodebuild ${configuration} for the Simulator"`,
      `xcodebuild build "$WF" "$W" -scheme ${quote(plan.scheme)} -configuration ${configuration} -destination 'generic/platform=iOS Simulator' -derivedDataPath build/fluxon || fail "xcodebuild failed; search the log above for error:"`,
      `APP=$(ls -d build/fluxon/Build/Products/${configuration}-iphonesimulator/*.app 2>/dev/null | head -n 1)`,
      '[ -n "$APP" ] || fail "xcodebuild finished, but no .app was found"',
    );

    if (plan.variant === 'simulator-release' && bundled) {
      add('[ -f "$APP/main.jsbundle" ] || fail "the Release build has no JavaScript bundle in it, so it would need Metro"');
    }

    hook('afterBuild');
    add('echo "fluxon: built $I/$APP"');

    return `${lines.join('\n')}\n`;
  }

  // TestFlight: archive, check, export, upload.
  const archive = `"$I"/build/fluxon/${quote(`${plan.scheme}.xcarchive`)}`;
  const plistFor = (destination: 'export' | 'upload') =>
    [
      `cat > "$I/build/fluxon/ExportOptions-${destination}.plist" <<'FLUXON_PLIST'`,
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>method</key><string>app-store-connect</string>',
      `<key>destination</key><string>${destination}</string>`,
      ...(plan.team ? [`<key>teamID</key><string>${plan.team}</string>`] : []),
      '<key>signingStyle</key><string>automatic</string>',
      '<key>uploadSymbols</key><true/>',
      '<key>manageAppVersionAndBuildNumber</key><false/>',
      '</dict></plist>',
      'FLUXON_PLIST',
    ].join('\n');

  add(
    // Signing: automatic, with the API key by path when there is one.
    hasKey
      ? `set -- -allowProvisioningUpdates -authenticationKeyPath "$J/asc.p8" -authenticationKeyID ${prepared.credentials?.keyId} -authenticationKeyIssuerID ${prepared.credentials?.issuer}`
      : 'set -- -allowProvisioningUpdates',
    'mkdir -p "$I/build/fluxon" && rm -rf ' + archive + ' "$I/build/fluxon/export" "$I/build/fluxon/upload"',
    'say "archive"',
    `xcodebuild archive "$WF" "$W" -scheme ${quote(plan.scheme)} -configuration Release -destination generic/platform=iOS -archivePath ${archive} "$@"${plan.team ? ` DEVELOPMENT_TEAM=${plan.team}` : ''} || fail "the archive failed; search the log above for error:"`,
    'say "check the archive"',
    'pv() { "$PB" -c "Print :$1" "$2/Info.plist" 2>/dev/null; }',
    `APP=$(ls -d ${archive}/Products/Applications/*.app 2>/dev/null | head -n 1)`,
    '[ -n "$APP" ] || fail "the archive holds no app"',
    'AV=$(pv CFBundleShortVersionString "$APP"); AB=$(pv CFBundleVersion "$APP")',
    '[ -n "$AB" ] || fail "the archive\'s build number can\'t be read"',
    ...(plan.numbers.length > 0 ? ['[ "$AB" = "$NEXT" ] || fail "the archive says build $AB, but $NEXT was written: the generated project is stale; run it again with Clean"'] : []),
    '[ -z "$MV" ] || [ "$AV" = "$MV" ] || fail "the archive says version $AV, but the project says $MV"',
    'find "$APP" -mindepth 1 -type d \\( -name "*.app" -o -name "*.appex" \\) | while read -r B; do',
    '  if [ "$(pv CFBundleShortVersionString "$B")" != "$AV" ] || [ "$(pv CFBundleVersion "$B")" != "$AB" ]; then echo "fluxon: ${B##*/} says $(pv CFBundleShortVersionString "$B") ($(pv CFBundleVersion "$B")), not $AV ($AB)"; exit 1; fi',
    'done || fail "every app and extension in the archive must carry the same version and build"',
    'echo "fluxon: archived $AV ($AB)"',
    plistFor('export'),
    'say "export"',
    `xcodebuild -exportArchive -archivePath ${archive} -exportOptionsPlist "$I/build/fluxon/ExportOptions-export.plist" -exportPath "$I/build/fluxon/export" "$@" || fail "the export failed"`,
    'IPA=$(ls "$I"/build/fluxon/export/*.ipa 2>/dev/null | head -n 1)',
    '[ -n "$IPA" ] || fail "the export made no .ipa"',
    // Named from the archive, never the file: an .ipa once said 14 while its build was 13.
    `NAMED="$I/build/fluxon/export/${plan.app}-$AV-$AB.ipa"; mv "$IPA" "$NAMED" && echo "fluxon: built $NAMED"`,
  );

  if (plan.upload) {
    add(
      plistFor('upload'),
      'say "upload to App Store Connect"',
      `xcodebuild -exportArchive -archivePath ${archive} -exportOptionsPlist "$I/build/fluxon/ExportOptions-upload.plist" -exportPath "$I/build/fluxon/upload" "$@" || fail "the upload failed"`,
      'echo "fluxon: uploaded $AV ($AB). App Store Connect processes it for a few minutes to an hour before TestFlight offers it."',
    );
  }

  hook('afterBuild');

  if (plan.push && plan.numbers.length > 0) {
    const first = plan.numbers[0] as NumberFile;
    const sorted = [...plan.numbers.map((entry) => entry.file)].sort().map((file) => `${file} `).join('');

    add(
      'say "push the build number to main"',
      'cd "$P" || fail "no checkout"',
      'git fetch --quiet origin main || fail "could not fetch main"',
      `MAINN=$(git show origin/main:${quote(first.file)} 2>/dev/null | num_read ${first.kind} -)`,
      'if [ -n "$MAINN" ] && [ "$NEXT" -le "$MAINN" ]; then echo "fluxon: main already has build $MAINN"; else',
      '  BR=$(git rev-parse --abbrev-ref HEAD)',
      `  OWN=$(git diff --name-only origin/main HEAD | sort | tr '\\n' ' ')`,
      // Main with only this build's bump ahead of origin: that commit, as it is.
      `  if [ "$BR" = main ] && git merge-base --is-ancestor origin/main HEAD && [ "$OWN" = ${quote(sorted)} ]; then`,
      '    push_main . "fluxon/ios-build-number-$NEXT" "Bump the iOS build number to $NEXT"; R=$?',
      '    [ $R = 1 ] && fail "could not push build $NEXT to main"',
      '    if [ $R = 2 ]; then echo "fluxon: main takes changes only by pull request: build $NEXT is on fluxon/ios-build-number-$NEXT; merge it before the next upload"; else echo "fluxon: pushed build $NEXT to main, as the commit this build made"; fi',
      // Anywhere else: one commit on the latest main, changing only the number. Never forced.
      '  else',
      '    T=$(mktemp -d /tmp/fluxon-number.XXXXXX) || fail "no temporary folder"',
      '    git worktree add --quiet --detach "$T" origin/main || fail "could not check out main"',
      '    (write_all "$T" "$NEXT" && git -C "$T" commit --quiet -am "Bump the iOS build number to $NEXT" || exit 1; push_main "$T" "fluxon/ios-build-number-$NEXT" "Bump the iOS build number to $NEXT"); R=$?',
      '    git worktree remove --force "$T"',
      '    [ $R = 0 ] || [ $R = 2 ] || fail "could not push build $NEXT to main"',
      '    if [ $R = 2 ]; then echo "fluxon: main takes changes only by pull request: build $NEXT is on fluxon/ios-build-number-$NEXT; merge it before the next upload"; else echo "fluxon: pushed build $NEXT to main as one commit (it said $MAINN)"; fi',
      '  fi',
      // The Mac's own main onto origin's when all it has of its own is this number, so its
      // next pull doesn't stop at divergent branches.
      '  if [ "$BR" = main ]; then',
      '    git fetch --quiet origin main',
      `    MINE=$(git diff --name-only "$(git merge-base HEAD origin/main)" HEAD | sort | tr '\\n' ' ')`,
      `    if [ -z "$MINE" ] || [ "$MINE" = ${quote(sorted)} ]; then git reset --quiet --keep origin/main && echo "fluxon: moved this Mac's main onto origin/main"; fi`,
      '  fi',
      'fi',
    );
  }

  return `${lines.join('\n')}\n`;
}

/** The `fluxon build` line a job is the same as. */
export const iosCommand = (app: string, variant: IosVariant, options: IosOptions = {}): string =>
  [`fluxon build ${app} ios ${variant}`, ...(['clean', 'prebuild', 'bump', 'upload', 'push'] as const).filter((id) => options[id]).map((id) => `--${id}`)].join(' ');
