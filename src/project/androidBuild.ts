/**
 * Builds a project's Android app from its `fluxon.yaml` (2026-11-24): Fluxon's own
 * Android step, so a project needs no build CLI of its own.
 *
 * For an app and a variant (a debug APK, a signed release APK, or a signed App Bundle
 * for Play), the steps are: the app's `beforeBuild` hook, an Expo prebuild when the
 * generated `android` folder is missing (or `clean` asks for one) or Flutter's
 * `--config-only` for a Flutter app (always: it carries the pubspec's number), Gradle, then the
 * `afterBuild` hook. The result is the APK or bundle Gradle wrote, newest first. Hooks run
 * in the app's root (its `root:`), which exists before any prebuild, as they do on the Mac
 * and for iOS (2026-12-04): the generated `android` folder may not be there yet.
 *
 * Signing is Android Studio's: the upload key goes to Android's Gradle plugin as its
 * `android.injected.signing.*` properties, so any project signs with the key its
 * `fluxon.yaml` names, whatever its own Gradle files set up. A key in Keylo is handed
 * over by `keylo run` (a temp file for the keystore, the environment for the rest);
 * gradle-signing.cjs turns those into Gradle's properties. The key is never an argument
 * and never printed. A release with no key named builds as the project's Gradle says,
 * which for a fresh Expo app is its debug key, and the plan says so.
 *
 * A bundle for Play can also (2026-11-25, `AndroidOptions`), with play-release.cjs:
 * take its version code from the store (one past the highest Play holds for this app,
 * when `versions.numbers` is `store` and a Play key is named) and raise it by one
 * (`bump`); be checked for the debug key after Gradle; go to the Play track the file
 * names (`upload`); and put its new version code on main (`push`). Without `push`, a number
 * taken from the store is the build's only (2026-12-14, `putBack`): the version file is put
 * back as it was when the build ends, however it ends, so nothing is left for a pull to trip
 * on and nothing needs pushing to main. The store sets the next one again. The Play key reaches
 * the script as a file, by `keylo run --file` or the project's own path, and Fluxon never
 * holds it. Fluxon's helper scripts run under `node`, never `process.execPath`, which in
 * the app is Fluxon itself.
 *
 * On the Mac (2026-12-02, `on: 'mac'`, macAndroid.ts), the hooks, the prebuild or Flutter's
 * configuration, and Gradle are the Mac's script (`mac.spec`); `steps` are what runs here
 * first (the version code), `mac.signing` prints the key for ssh's stdin, and `mac.after`
 * runs here once the output is back: the signer check, the upload and the push.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

import { onFinished } from '../engine/exec.ts';
import { ownScript } from '../modules/builds/ownScript.ts';
import { shareKeylo } from './keyloSteps.ts';
import { type KeyloFound, keyloItems } from './keylo.ts';
import { flutterPin, pinnedFlutter } from './flutterSdk.ts';
import type { MacAndroidSpec } from './macAndroid.ts';
import { hookEnv } from './hookEnv.ts';
import { jsDepsInstall } from './jsDeps.ts';
import { localSource } from './keys.ts';
import type { AndroidTarget, App, Hooks, Project, Signing, Value } from './project.ts';

export const AndroidVariants = ['debug', 'release', 'bundle'] as const;
export type AndroidVariant = (typeof AndroidVariants)[number];

export interface BuildStep {
  /** What the step is, for the console: `prebuild`, `gradle`, `hook beforeBuild`. */
  readonly label: string;

  /** A program and its arguments, or with `shell`, one command line (a hook as written). */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly shell?: boolean;

  /** Added to the environment: a key's local parts, never printed. */
  readonly env?: Readonly<Record<string, string>>;
}

/** What a build is asked to do beyond Gradle; the release options apply to a bundle only. */
export interface AndroidOptions {
  /** `expo prebuild --clean` first. */
  readonly clean?: boolean;

  /** `expo prebuild` first, as a release should: the generated project may be older than the app. */
  readonly prebuild?: boolean;

  /** Raise the version code by one before building. */
  readonly bump?: boolean;

  /** Send the bundle to the Play track fluxon.yaml names, once built and checked. */
  readonly upload?: boolean;

  /** Put the new version code on main once the rest has worked. */
  readonly push?: boolean;

  /** Build on the Mac (macAndroid.ts): only Gradle and what feeds it run there. */
  readonly on?: 'local' | 'mac';
}

export type Signer = { readonly from: 'keylo'; readonly name: string } | { readonly from: 'local' } | { readonly from: 'project' } | { readonly from: 'none' };

export interface AndroidPlan {
  readonly app: string;
  readonly variant: AndroidVariant;

  /** The Gradle project, absolute. */
  readonly androidRoot: string;
  readonly steps: readonly BuildStep[];

  /** Where Gradle writes what this variant makes, and its extension. */
  readonly outputDir: string;
  readonly outputExtension: '.apk' | '.aab';

  /** Whose key signs it: Keylo's, one kept on this PC, the project's own Gradle setup, or none (debug). */
  readonly signer: Signer;

  /** Where its version code is, relative to the project: app.json for Expo, else the module's Gradle file. */
  readonly versionFile?: string;

  /**
   * The version file as it was before the build, to put back when it ends (`putBackVersion`):
   * a number from the store that isn't pushed to main is this build's only.
   */
  readonly putBack?: { readonly file: string; readonly text: string };

  /** The Play track an upload goes to, when it uploads. */
  readonly track?: string;

  /**
   * A build on the Mac: its script's half (`spec`), the step that prints the upload key
   * for it, and what runs here once the output is copied back into `outputDir`.
   */
  readonly mac?: { readonly spec: MacAndroidSpec; readonly signing?: BuildStep; readonly after: readonly BuildStep[] };
}

export type PlanProblem =
  | { readonly problem: 'noApp'; readonly apps: readonly string[] }
  | { readonly problem: 'whichApp'; readonly apps: readonly string[] }
  | { readonly problem: 'noAndroid'; readonly app: string }
  | { readonly problem: 'noGradle'; readonly folder: string }
  | { readonly problem: 'keyNotFound'; readonly part: string }
  | { readonly problem: 'noKeylo' }
  | { readonly problem: 'noVersionFile'; readonly app: string }
  | { readonly problem: 'noPlayKey'; readonly app: string }
  | { readonly problem: 'flutterNotInstalled'; readonly app: string; readonly version: string; readonly file: string };

/** A problem's values for its sentence: each string as it is, each list joined. */
export const problemValues = (problem: { readonly problem: string }): Record<string, string> =>
  Object.fromEntries(
    Object.entries(problem)
      .filter(([key]) => key !== 'problem')
      .flatMap(([key, value]: [string, unknown]) => (typeof value === 'string' ? [[key, value]] : Array.isArray(value) ? [[key, value.join(', ')]] : [])),
  );

const TaskOf: Record<AndroidVariant, string> = { debug: 'assembleDebug', release: 'assembleRelease', bundle: 'bundleRelease' };

/** The environment `gradle-signing.cjs` reads each part of the key from. */
const SigningEnv = { keystore: 'FLUXON_KEYSTORE', alias: 'FLUXON_KEY_ALIAS', storePassword: 'FLUXON_STORE_PASSWORD', keyPassword: 'FLUXON_KEY_PASSWORD' } as const;

type SigningPart = keyof typeof SigningEnv;

const windows = process.platform === 'win32';

export const gradleSigningScript = (): string => ownScript('gradle-signing.cjs');

/** How a file holds the version code: Expo's app.json, a Gradle file, or Flutter's pubspec.yaml (`version: 1.2.3+45`). */
export type VersionCodeKind = 'expo' | 'gradle' | 'pubspec';

/** Where an app's version code is written, and how: Expo's app.json, Flutter's pubspec.yaml, or the module's Gradle file. */
export function versionCodeFile(app: App, dir: string): { readonly file: string; readonly kind: VersionCodeKind } | undefined {
  const android = app.android;

  if (!android) {
    return undefined;
  }

  if (app.framework === 'expo') {
    const file = join(dir, app.root, 'app.json');

    return existsSync(file) ? { file, kind: 'expo' } : undefined;
  }

  // Flutter's Gradle file says `versionCode = flutter.versionCode`, which Flutter's tool
  // copies from the pubspec into local.properties: the pubspec is where it is kept.
  if (app.framework === 'flutter') {
    const file = join(dir, app.root, 'pubspec.yaml');

    return existsSync(file) ? { file, kind: 'pubspec' } : undefined;
  }

  const module = join(dir, android.root, android.module);
  const file = [join(module, 'build.gradle.kts'), join(module, 'build.gradle')].find((candidate) => existsSync(candidate));

  return file ? { file, kind: 'gradle' } : undefined;
}

/**
 * Where the next app's version codes start, on the same Play listing: this app's range
 * ends there, so the store's codes are told apart (`versionCodeBase`).
 */
export function versionCodeCeiling(project: Project, app: App): number | undefined {
  const own = app.android;

  if (!own) {
    return undefined;
  }

  const above = project.apps
    .map((other) => other.android)
    .filter((other): other is AndroidTarget => other !== undefined && other.id === own.id && other.versionCodeBase > own.versionCodeBase)
    .map((other) => other.versionCodeBase);

  return above.length > 0 ? Math.min(...above) : undefined;
}

/**
 * A step of play-release.cjs with the Play key in hand: Keylo's by `keylo run --file`,
 * or this PC's file named in its environment. Without a key, the step as it is.
 */
async function playStep(
  label: string,
  args: readonly string[],
  cwd: string,
  play: AndroidTarget['play'],
  appDir: string,
  keylo: KeyloFound,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<BuildStep | PlanProblem> {
  const script = ownScript('play-release.cjs');

  if (!play) {
    return { label, command: 'node', args: [script, ...args], cwd };
  }

  if (play.key.kind === 'keylo') {
    if (!keylo.ok) {
      return { problem: 'noKeylo' };
    }

    if (!(await keyloItems(keylo.path)).has(play.key.name)) {
      return { problem: 'keyNotFound', part: play.key.name };
    }

    return { label, command: keylo.path, args: ['run', '--file', `FLUXON_PLAY_KEY=${play.key.name}`, '--', 'node', script, ...args], cwd };
  }

  const source = localSource(play.key, appDir, true, env, home);

  if (!source || source.kind !== 'localFile') {
    return { problem: 'keyNotFound', part: `${play.key.kind}:${play.key.name}` };
  }

  return { label, command: 'node', args: [script, ...args], cwd, env: { FLUXON_PLAY_KEY: source.path } };
}

/** A hook, run in the app's root (`appDir`): the one folder hooks run in, on every platform; told the variant (hookEnv.ts). */
function hookStep(hooks: Hooks, which: 'beforeBuild' | 'afterBuild', appDir: string, variant: AndroidVariant): BuildStep[] {
  const command = hooks[which];

  return command ? [{ label: `hook ${which}`, command, args: [], cwd: appDir, shell: true, env: hookEnv('android', variant, variant !== 'debug') }] : [];
}

/** Picks the app: the one named, or the only one with an Android side. */
export function chooseApp(project: Project, name: string | undefined): App | PlanProblem {
  const android = project.apps.filter((app) => app.android);

  if (name) {
    const found = project.apps.find((app) => app.key === name);

    if (!found) {
      return { problem: 'noApp', apps: project.apps.map((app) => app.key) };
    }

    return found.android ? found : { problem: 'noAndroid', app: name };
  }

  if (android.length === 1 && android[0]) {
    return android[0];
  }

  return { problem: 'whichApp', apps: android.map((app) => app.key) };
}

const isProblem = (value: unknown): value is PlanProblem => typeof value === 'object' && value !== null && 'problem' in value;

/**
 * Where each part of the key comes from: Keylo (a name, delivered by `keylo run`) or
 * this PC (a file's path or a value, put in the environment).
 */
async function signingParts(
  signing: Signing,
  appDir: string,
  keylo: KeyloFound,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<{ keylo: Partial<Record<SigningPart, string>>; local: Partial<Record<SigningPart, string>> } | PlanProblem> {
  const fromKeylo: Partial<Record<SigningPart, string>> = {};
  const local: Partial<Record<SigningPart, string>> = {};

  if ('keylo' in signing) {
    if (!keylo.ok) {
      return { problem: 'noKeylo' };
    }

    const items = await keyloItems(keylo.path);
    const name = signing.keylo;

    for (const part of ['keystore', 'alias', 'storePassword'] as const) {
      if (!items.has(`${name}/${part}`)) {
        return { problem: 'keyNotFound', part: `${name}/${part}` };
      }

      fromKeylo[part] = `${name}/${part}`;
    }

    // The key's own password, or the store's when it has none, as a PKCS12 keystore has.
    fromKeylo.keyPassword = items.has(`${name}/keyPassword`) ? `${name}/keyPassword` : `${name}/storePassword`;

    return { keylo: fromKeylo, local };
  }

  const parts: Record<SigningPart, Value> = signing;

  for (const part of Object.keys(SigningEnv) as SigningPart[]) {
    const ref = parts[part];

    if (typeof ref !== 'string' && ref.kind === 'keylo') {
      if (!keylo.ok) {
        return { problem: 'noKeylo' };
      }

      fromKeylo[part] = ref.name;
      continue;
    }

    const source = localSource(ref, appDir, part === 'keystore', env, home);

    if (!source || source.kind === 'macFile' || source.kind === 'macText') {
      return { problem: 'keyNotFound', part: typeof ref === 'string' ? part : `${ref.kind}:${ref.name}` };
    }

    local[part] = source.kind === 'localFile' ? source.path : source.text;
  }

  return { keylo: fromKeylo, local };
}

/**
 * The steps that build one app's Android variant. Reads Keylo's names (never a value)
 * to check a key is there before anything runs.
 */
export async function planAndroidBuild(
  project: Project,
  dir: string,
  appName: string | undefined,
  variant: AndroidVariant,
  options: AndroidOptions & { readonly keylo: KeyloFound; readonly env?: NodeJS.ProcessEnv; readonly home?: string },
): Promise<AndroidPlan | PlanProblem> {
  const chosen = chooseApp(project, appName);

  if (isProblem(chosen)) {
    return chosen;
  }

  const android = chosen.android;

  if (!android) {
    return { problem: 'noAndroid', app: chosen.key };
  }

  const appDir = join(dir, chosen.root);
  const androidRoot = join(dir, android.root);
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();

  // A Flutter app builds with the Flutter it pins, or not at all: a newer one migrates the
  // project as it builds (flutterSdk.ts).
  const onMac = options.on === 'mac';
  const pin = chosen.framework === 'flutter' ? flutterPin(appDir, dir) : undefined;
  const pinned = pin && !onMac ? pinnedFlutter(pin, env, process.platform, home) : undefined;

  // On the Mac the pinned SDK is the Mac's, which its script looks for.
  if (pin && !pinned && !onMac) {
    return { problem: 'flutterNotInstalled', app: chosen.key, version: pin.version, file: pin.file };
  }

  const flutter = pinned ?? 'flutter';
  const gradlew = join(androidRoot, windows ? 'gradlew.bat' : 'gradlew');
  const generated = chosen.framework === 'expo';
  // A JavaScript app's packages, before the hook that may use them (jsDeps.ts); the Mac's script checks its own.
  const deps = !onMac && (chosen.framework === 'expo' || chosen.framework === 'react-native') ? jsDepsInstall(appDir) : undefined;
  const steps: BuildStep[] = onMac
    ? []
    : [
        ...(deps ? [{ label: `${deps.command} (${deps.reason})`, command: deps.command, args: [], cwd: appDir, shell: true }] : []),
        ...hookStep(android.hooks, 'beforeBuild', appDir, variant),
      ];
  const after: BuildStep[] = [];
  let macSigning: BuildStep | undefined;
  const bundle = variant === 'bundle';
  const store = project.versions.numbers === 'store' && android.play !== undefined;
  const numbered = bundle && (options.bump === true || store || options.push === true);
  const where = numbered ? versionCodeFile(chosen, dir) : undefined;

  if (numbered && !where) {
    return { problem: 'noVersionFile', app: chosen.key };
  }

  if (bundle && options.upload && !android.play) {
    return { problem: 'noPlayKey', app: chosen.key };
  }

  // The version code first: the prebuild copies app.json's into the generated project.
  if (where && (options.bump || store)) {
    const ceiling = versionCodeCeiling(project, chosen);
    const args = [
      'number',
      '--file',
      where.file,
      '--kind',
      where.kind,
      ...(where.kind === 'expo' ? ['--also', join(androidRoot, android.module, 'build.gradle')] : []),
      '--package',
      android.id,
      '--base',
      String(android.versionCodeBase),
      ...(ceiling === undefined ? [] : ['--ceiling', String(ceiling)]),
      ...(options.bump ? ['--bump'] : []),
      ...(store ? ['--store'] : []),
    ];
    const step = await playStep('version code', args, dir, store ? android.play : undefined, appDir, options.keylo, env, home);

    if (isProblem(step)) {
      return step;
    }

    steps.push(step);
  }

  if (onMac) {
    // The Mac's script prebuilds or configures Flutter itself; a native project must have its Gradle here too.
    if (chosen.framework !== 'flutter' && !generated && !existsSync(gradlew)) {
      return { problem: 'noGradle', folder: androidRoot };
    }
  } else if (chosen.framework === 'flutter') {
    // Flutter's own tool writes what Gradle reads from it, every build: local.properties
    // (the SDK, and the version name and code from the pubspec, just raised above), the
    // plugins' registrant, and the Gradle wrapper, which a Flutter app doesn't commit.
    if (options.clean) {
      steps.push({ label: 'flutter clean', command: flutter, args: ['clean'], cwd: appDir, shell: windows });
    }

    steps.push({
      label: 'flutter config',
      command: flutter,
      // `apk` for a bundle too: the configuration is the same, and `apk` is where Flutter has `--config-only`.
      args: ['build', 'apk', variant === 'debug' ? '--debug' : '--release', '--config-only'],
      cwd: appDir,
      shell: windows,
    });
  } else if (generated && (options.clean || options.prebuild || !existsSync(gradlew))) {
    steps.push({
      label: 'prebuild',
      command: 'npx',
      args: ['expo', 'prebuild', '--platform', 'android', '--no-install', ...(options.clean ? ['--clean'] : [])],
      cwd: appDir,
      shell: windows,
    });
  } else if (!existsSync(gradlew)) {
    return { problem: 'noGradle', folder: androidRoot };
  }

  const task = `:${android.module}:${TaskOf[variant]}`;
  let signer: Signer = variant === 'debug' ? { from: 'none' } : { from: 'project' };

  if (variant !== 'debug' && android.signing) {
    const parts = await signingParts(android.signing, appDir, options.keylo, env, home);

    if (isProblem(parts)) {
      return parts;
    }

    // On the Mac, the same key printed for ssh's stdin instead of handed to Gradle here.
    const runner = onMac ? ['node', ownScript('signing-payload.cjs')] : ['node', gradleSigningScript(), gradlew, task];
    const signingEnv = Object.fromEntries(Object.entries(parts.local).map(([part, value]) => [SigningEnv[part as SigningPart], value]));
    const keyloArgs = Object.entries(parts.keylo).flatMap(([part, name]) => [part === 'keystore' ? '--file' : '--env', `${SigningEnv[part as SigningPart]}=${name}`]);

    if (onMac) {
      macSigning =
        keyloArgs.length > 0 && options.keylo.ok
          ? { label: 'key', command: options.keylo.path, args: ['run', ...keyloArgs, '--', ...runner], cwd: dir, env: signingEnv }
          : { label: 'key', command: runner[0] as string, args: runner.slice(1), cwd: dir, env: signingEnv };
      signer = keyloArgs.length > 0 ? { from: 'keylo', name: 'keylo' in android.signing ? android.signing.keylo : 'parts' } : { from: 'local' };
    } else if (keyloArgs.length > 0 && options.keylo.ok) {
      steps.push({ label: 'gradle', command: options.keylo.path, args: ['run', ...keyloArgs, '--', ...runner], cwd: androidRoot, env: signingEnv });
      signer = { from: 'keylo', name: 'keylo' in android.signing ? android.signing.keylo : 'parts' };
    } else {
      steps.push({ label: 'gradle', command: runner[0] as string, args: runner.slice(1), cwd: androidRoot, env: signingEnv });
      signer = { from: 'local' };
    }
  } else if (!onMac) {
    steps.push({ label: 'gradle', command: gradlew, args: [task], cwd: androidRoot, shell: windows });
  }

  // A Flutter app's Gradle files move every module's build folder to `build/<module>`
  // beside the pubspec, out of the Gradle project.
  const moduleBuild = chosen.framework === 'flutter' ? join(androidRoot, '..', 'build', android.module) : join(androidRoot, android.module, 'build');
  const outputDir =
    variant === 'bundle'
      ? join(moduleBuild, 'outputs', 'bundle', 'release')
      : join(moduleBuild, 'outputs', 'apk', variant === 'debug' ? 'debug' : 'release');

  // Who signed the bundle: a debug-signed one builds and Play refuses it afterwards, so
  // before an upload that stops the build; otherwise it is said.
  // What follows runs here: after Gradle for a build here, after the copy for one on the Mac.
  const later = onMac ? after : steps;

  if (bundle) {
    later.push({
      label: 'signer',
      command: 'node',
      args: [ownScript('play-release.cjs'), 'check', '--aab-dir', outputDir, '--android-root', androidRoot, ...(options.upload ? ['--strict'] : [])],
      cwd: androidRoot,
    });
  }

  if (bundle && options.upload && android.play) {
    const step = await playStep(
      'upload',
      ['upload', '--aab-dir', outputDir, '--package', android.id, '--track', android.play.track],
      androidRoot,
      android.play,
      appDir,
      options.keylo,
      env,
      home,
    );

    if (isProblem(step)) {
      return step;
    }

    later.push(step);
  }

  if (!onMac) {
    steps.push(...hookStep(android.hooks, 'afterBuild', appDir, variant));
  }

  if (where && options.push) {
    later.push({ label: 'push', command: 'node', args: [ownScript('push-build-number.cjs'), 'file', dir, relative(dir, where.file), where.kind], cwd: dir });
  }

  return {
    app: chosen.key,
    variant,
    androidRoot,
    // One `keylo run` for every step that needs a key, so one Windows Hello check (keyloSteps.ts).
    steps: options.keylo.ok ? shareKeylo(steps, options.keylo.path, ownScript('keylo-steps.cjs')) : steps,
    outputDir,
    outputExtension: variant === 'bundle' ? '.aab' : '.apk',
    signer,
    ...(where ? { versionFile: relative(dir, where.file) } : {}),
    ...(where && store && !options.push ? { putBack: { file: where.file, text: readFileSync(where.file, 'utf8') } } : {}),
    ...(bundle && options.upload && android.play ? { track: android.play.track } : {}),
    ...(onMac
      ? {
          mac: {
            spec: {
              framework: chosen.framework,
              appRoot: chosen.root,
              androidRoot: android.root,
              task,
              variant,
              clean: options.clean === true,
              prebuild: options.prebuild === true,
              hooks: android.hooks,
              outputDir: relative(dir, outputDir).replace(/\\/g, '/'),
              outputExtension: variant === 'bundle' ? '.aab' : '.apk',
              ...(pin ? { flutterVersion: pin.version } : {}),
              ...(where && (options.bump || store) ? { versionFile: relative(dir, where.file).replace(/\\/g, '/') } : {}),
              signed: macSigning !== undefined,
            },
            ...(macSigning ? { signing: macSigning } : {}),
            after,
          },
        }
      : {}),
  };
}

/** Runs one step, its output to `out` line by line; resolves with its exit code. */
export function runStep(step: BuildStep, out: (line: string) => void): Promise<number> {
  return new Promise((resolve) => {
    // A program path with a space in it is quoted for the shell; the arguments are Fluxon's own.
    const program = /\s/.test(step.command) && !step.args.length ? step.command : /\s/.test(step.command) ? `"${step.command}"` : step.command;
    const child = step.shell
      ? spawn([program, ...step.args].join(' '), { cwd: step.cwd, shell: true, env: { ...process.env, ...step.env }, windowsHide: true })
      : spawn(step.command, step.args, { cwd: step.cwd, env: { ...process.env, ...step.env }, windowsHide: true });
    let rest = '';
    const lines = (chunk: Buffer) => {
      const text = rest + chunk.toString('utf8');
      const parts = text.split(/\r?\n/);

      rest = parts.pop() ?? '';
      parts.forEach(out);
    };

    child.stdout?.on('data', lines);
    child.stderr?.on('data', lines);
    child.on('error', (error) => {
      out(error.message);
      resolve(-1);
    });
    onFinished(child, (code) => {
      if (rest) {
        out(rest);
      }

      resolve(code);
    });
  });
}

/** What the variant made, newest first, of the files written since `since`. */
export function builtOutputs(plan: AndroidPlan, since: number): string[] {
  if (!existsSync(plan.outputDir)) {
    return [];
  }

  return readdirSync(plan.outputDir)
    .filter((name) => name.endsWith(plan.outputExtension))
    .map((name) => join(plan.outputDir, name))
    .map((file) => ({ file, at: statSync(file).mtimeMs }))
    .filter((entry) => entry.at >= since - 2_000)
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.file);
}

/** Runs every step in turn, stopping at the first that fails; the version file is put back however it ends. */
export async function runAndroidBuild(plan: AndroidPlan, out: (line: string) => void, onStep: (step: BuildStep) => void): Promise<{ code: number; outputs: string[] }> {
  const started = Date.now();

  try {
    for (const step of plan.steps) {
      onStep(step);

      const code = await runStep(step, out);

      if (code !== 0) {
        return { code, outputs: [] };
      }
    }

    return { code: 0, outputs: builtOutputs(plan, started) };
  } finally {
    putBackVersion(plan, out);
  }
}

/**
 * Puts the version file back as it was before the build (`AndroidPlan.putBack`), when the
 * only change since is a number: the version code this build took from the store. Anything
 * else changed in it meanwhile is someone's edit, and the file is left alone and named.
 */
export function putBackVersion(plan: AndroidPlan, out: (line: string) => void): void {
  const back = plan.putBack;

  if (!back || !existsSync(back.file)) {
    return;
  }

  const now = readFileSync(back.file, 'utf8');

  if (now === back.text) {
    return;
  }

  const name = plan.versionFile ?? back.file;
  const numbersOnly = (text: string) => text.replace(/\d+/g, '#');

  if (numbersOnly(now) !== numbersOnly(back.text)) {
    out(`fluxon: ${name} changed during the build, so it was left as it is`);

    return;
  }

  writeFileSync(back.file, back.text, 'utf8');
  out(`fluxon: put ${name} back; the store sets the version code each build`);
}
