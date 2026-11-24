/**
 * Builds a project's Android app from its `fluxon.yaml` (2026-11-24): Fluxon's own
 * Android step, so a project needs no build CLI of its own.
 *
 * For an app and a variant (a debug APK, a signed release APK, or a signed App Bundle
 * for Play), the steps are: the app's `beforeBuild` hook, an Expo prebuild when the
 * generated `android` folder is missing (or `clean` asks for one), Gradle, then the
 * `afterBuild` hook. The result is the APK or bundle Gradle wrote, newest first.
 *
 * Signing is Android Studio's: the upload key goes to Android's Gradle plugin as its
 * `android.injected.signing.*` properties, so any project signs with the key its
 * `fluxon.yaml` names, whatever its own Gradle files set up. A key in Keylo is handed
 * over by `keylo run` (a temp file for the keystore, the environment for the rest);
 * gradle-signing.cjs turns those into Gradle's properties. The key is never an argument
 * and never printed. A release with no key named builds as the project's Gradle says,
 * which for a fresh Expo app is its debug key, and the plan says so.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { type KeyloFound, keyloItems } from './keylo.ts';
import { localSource } from './keys.ts';
import type { App, Hooks, Project, Signing, Value } from './project.ts';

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
}

export type PlanProblem =
  | { readonly problem: 'noApp'; readonly apps: readonly string[] }
  | { readonly problem: 'whichApp'; readonly apps: readonly string[] }
  | { readonly problem: 'noAndroid'; readonly app: string }
  | { readonly problem: 'noGradle'; readonly folder: string }
  | { readonly problem: 'keyNotFound'; readonly part: string }
  | { readonly problem: 'noKeylo' };

const TaskOf: Record<AndroidVariant, string> = { debug: 'assembleDebug', release: 'assembleRelease', bundle: 'bundleRelease' };

/** The environment `gradle-signing.cjs` reads each part of the key from. */
const SigningEnv = { keystore: 'FLUXON_KEYSTORE', alias: 'FLUXON_KEY_ALIAS', storePassword: 'FLUXON_STORE_PASSWORD', keyPassword: 'FLUXON_KEY_PASSWORD' } as const;

type SigningPart = keyof typeof SigningEnv;

const windows = process.platform === 'win32';

export const gradleSigningScript = (): string => join(import.meta.dirname, 'gradle-signing.cjs');

function hookStep(hooks: Hooks, which: 'beforeBuild' | 'afterBuild', cwd: string): BuildStep[] {
  const command = hooks[which];

  return command ? [{ label: `hook ${which}`, command, args: [], cwd, shell: true }] : [];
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
  options: { readonly clean?: boolean; readonly keylo: KeyloFound; readonly env?: NodeJS.ProcessEnv; readonly home?: string },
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
  const gradlew = join(androidRoot, windows ? 'gradlew.bat' : 'gradlew');
  const generated = chosen.framework === 'expo';
  const steps: BuildStep[] = [...hookStep(android.hooks, 'beforeBuild', androidRoot)];

  if (generated && (options.clean || !existsSync(gradlew))) {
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
    const parts = await signingParts(android.signing, appDir, options.keylo, options.env ?? process.env, options.home ?? homedir());

    if (isProblem(parts)) {
      return parts;
    }

    const runner = [process.execPath, gradleSigningScript(), gradlew, task];
    const env = Object.fromEntries(Object.entries(parts.local).map(([part, value]) => [SigningEnv[part as SigningPart], value]));
    const keyloArgs = Object.entries(parts.keylo).flatMap(([part, name]) => [part === 'keystore' ? '--file' : '--env', `${SigningEnv[part as SigningPart]}=${name}`]);

    if (keyloArgs.length > 0 && options.keylo.ok) {
      steps.push({ label: 'gradle', command: options.keylo.path, args: ['run', ...keyloArgs, '--', ...runner], cwd: androidRoot, env });
      signer = { from: 'keylo', name: 'keylo' in android.signing ? android.signing.keylo : 'parts' };
    } else {
      steps.push({ label: 'gradle', command: runner[0] as string, args: runner.slice(1), cwd: androidRoot, env });
      signer = { from: 'local' };
    }
  } else {
    steps.push({ label: 'gradle', command: gradlew, args: [task], cwd: androidRoot, shell: windows });
  }

  steps.push(...hookStep(android.hooks, 'afterBuild', androidRoot));

  const outputDir =
    variant === 'bundle'
      ? join(androidRoot, android.module, 'build', 'outputs', 'bundle', 'release')
      : join(androidRoot, android.module, 'build', 'outputs', 'apk', variant === 'debug' ? 'debug' : 'release');

  return { app: chosen.key, variant, androidRoot, steps, outputDir, outputExtension: variant === 'bundle' ? '.aab' : '.apk', signer };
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
    child.on('close', (code) => {
      if (rest) {
        out(rest);
      }

      resolve(code ?? -1);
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

/** Runs every step in turn, stopping at the first that fails. */
export async function runAndroidBuild(plan: AndroidPlan, out: (line: string) => void, onStep: (step: BuildStep) => void): Promise<{ code: number; outputs: string[] }> {
  const started = Date.now();

  for (const step of plan.steps) {
    onStep(step);

    const code = await runStep(step, out);

    if (code !== 0) {
      return { code, outputs: [] };
    }
  }

  return { code: 0, outputs: builtOutputs(plan, started) };
}
