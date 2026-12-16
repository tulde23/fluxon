/**
 * `fluxon build [app] android <debug|release|bundle> [--clean]`: builds the app as the
 * project's `fluxon.yaml` describes it (src/project/androidBuild.ts), from anywhere in
 * the project. Gradle's output streams through; the last lines say what was built,
 * where, and whose key signed it.
 *
 * `fluxon build [app] ios <simulator|simulator-release|testflight>` (2026-11-30): the
 * same for iOS (src/project/iosBuild.ts), on the Mac in the project's checkout there, or
 * here on a Mac, as the window runs it (`runIosJob`). A TestFlight build needs the Mac's
 * password from Keylo (`mac/keychain`) when run from another machine; Ctrl+C leaves a
 * job on the Mac running, as the window closing does.
 */
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

import type ProjectText from '../../../locales/en-US/project.json';
import { type AndroidVariant, AndroidVariants, planAndroidBuild, problemValues, runAndroidBuild, runStep } from '../../project/androidBuild.ts';
import { currentProject } from '../../engine/projectScope.ts';
import { type BuildOn, BuildOnIds, type Job, type ProjectRun } from './api.ts';
import { recordBuild } from './history.ts';
import { currentVersion, versionEdits } from '../../project/versionFiles.ts';
import { placeAndroid, placementNote, runAndroidOnMac } from './service.ts';
import { IosVariants, type IosVariant, iosCommand, planIosBuild } from '../../project/iosBuild.ts';
import { findKeylo } from '../../project/keylo.ts';
import { type Project, ProjectFileName, readProject } from '../../project/project.ts';
import { macCheckout } from '../../engine/exec.ts';
import { iosSecretsFromKeylo } from './keychain.ts';
import { runIosJob } from './service.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof ProjectText>('project');

const isVariant = (value: string | undefined): value is AndroidVariant => (AndroidVariants as readonly string[]).includes(value ?? '');
const isIosVariant = (value: string | undefined): value is IosVariant => (IosVariants as readonly string[]).includes(value ?? '');

/**
 * `[app] <platform> <variant>` by position, never by looking for a platform's name: an
 * app may be called `android` or `ios` (Tauri's and others' are), and `build android
 * android debug` is that app's Android build. Three words are app, platform, variant;
 * two are platform and variant, for the project's one app on that platform.
 */
export function buildWords(words: readonly string[]): { readonly app?: string; readonly platform: 'android' | 'ios'; readonly variant: string } | undefined {
  if (words.length !== 2 && words.length !== 3) {
    return undefined;
  }

  const [platform, variant] = words.slice(-2) as ['android' | 'ios', string];
  const app = words.length === 3 ? words[0] : undefined;

  const fits = platform === 'ios' ? isIosVariant(variant) : platform === 'android' && isVariant(variant);

  return fits ? { ...(app ? { app } : {}), platform, variant } : undefined;
}

/** `fluxon build [app] ios <variant>`: plans, then runs it as the window would, its lines printed. */
async function buildIos(dir: string, project: Project, app: string | undefined, variant: IosVariant, has: (flag: string) => boolean): Promise<number> {
  const options = { clean: has('--clean'), prebuild: has('--prebuild'), bump: has('--bump'), upload: has('--upload'), push: has('--push') };

  if (process.platform !== 'darwin' && macCheckout() === undefined) {
    console.error(t('build.noMacCheckout'));

    return 1;
  }

  const plan = await planIosBuild(project, dir, app, variant, { ...options, keylo: await findKeylo() });

  if ('problem' in plan) {
    console.error(t(`build.${plan.problem}`, problemValues(plan)));

    return 1;
  }

  // The App Store Connect key and the Mac's password in one Keylo read: one identity check.
  const read = await iosSecretsFromKeylo(plan, plan.keychain && process.platform !== 'darwin');
  const fromKeylo = read.password;

  console.log(iosCommand(plan.app, plan.variant, options));
  console.log(t(process.platform === 'darwin' ? 'build.iosHere' : 'build.iosOnMac'));

  const code = await runIosJob(plan, {
    jobId: randomUUID(),
    ...(fromKeylo ? { password: fromKeylo.password } : {}),
    ...(read.secrets ? { secrets: read.secrets } : {}),
    push: (line) => console.log(line),
    onChild: () => undefined,
    cancelled: () => false,
  });

  if (code !== 0) {
    console.error(t('build.failed', { code }));
  }

  return code === 0 ? 0 : 1;
}

/** Where the build being run went, for its history entry: Auto decides only once it's placed. */
let placedOn: 'local' | 'mac' | undefined;

/**
 * Runs `fluxon build` and keeps it in Builds' history (history.ts) as the window's builds are,
 * marked as from a terminal: its lines are collected as they print, and nothing else changes.
 */
async function runRecorded(input: string[]): Promise<number> {
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  const keep = (args: unknown[]) => lines.push(...args.map(String).join(' ').split('\n'));
  const startedAt = new Date().toISOString();

  placedOn = undefined;
  console.log = (...args: unknown[]) => {
    keep(args);
    log(...args);
  };
  console.error = (...args: unknown[]) => {
    keep(args);
    error(...args);
  };

  let code = 1;

  try {
    code = await runBuild(input);
  } finally {
    console.log = log;
    console.error = error;
  }

  const onAt = input.indexOf('--on');
  const on = onAt === -1 ? 'local' : input[onAt + 1];
  const flags = new Set(['--clean', '--prebuild', '--bump', '--upload', '--push']);
  const parsed = buildWords(input.filter((arg, index) => !flags.has(arg) && (onAt === -1 || (index !== onAt && index !== onAt + 1))));
  const root = currentProject()?.root;

  // Only a build that got as far as running: a usage error or a missing project is no build.
  if (!parsed || !root || lines.length < 2) {
    return code;
  }

  const options = Object.fromEntries(['prebuild', 'bump', 'upload', 'push'].filter((id) => input.includes(`--${id}`)).map((id) => [id, true]));
  const run: ProjectRun =
    parsed.platform === 'ios'
      ? { kind: 'ios', app: parsed.app ?? '', variant: parsed.variant as IosVariant, options }
      : { kind: 'android', app: parsed.app ?? '', variant: parsed.variant as AndroidVariant, options, ...(on === 'local' ? {} : { on: on as BuildOn }) };
  const job: Job = {
    id: randomUUID(),
    recipe: 'fluxon',
    run,
    project: root,
    machine: parsed.platform === 'ios' ? 'mac' : (placedOn ?? 'local'),
    command: `fluxon build ${input.join(' ')}`,
    status: code === 0 ? 'succeeded' : 'failed',
    startedAt,
    endedAt: new Date().toISOString(),
    exitCode: code,
  };
  let version: string | undefined;

  try {
    const file = join(root, ProjectFileName);

    version = currentVersion(versionEdits(readProject(file).project, root), root);
  } catch {
    version = undefined;
  }

  recordBuild(job, lines, { from: 'cli', ...(version ? { version } : {}) });

  return code;
}

export const build: CliCommand = {
  name: 'build',
  usage:
    'build [app] <android|ios> <variant> [--clean] [--prebuild] [--bump] [--upload] [--push] [--on local|mac|auto]   build an app as fluxon.yaml describes it: android debug|release|bundle, ios simulator|simulator-release|testflight; a bundle or a TestFlight build can take its number from the store, be uploaded and have its number pushed to main; --on builds Android on the Mac, or there when this PC is busy (auto)',
  run: (input) => runRecorded([...input]),
};

async function runBuild(input: readonly string[]): Promise<number> {
  {
    // `--on <where>`, then the flags, then the words.
    const onAt = input.indexOf('--on');
    const on = onAt === -1 ? 'local' : input[onAt + 1];
    const args = onAt === -1 ? input : input.filter((_arg, index) => index !== onAt && index !== onAt + 1);

    if (!(BuildOnIds as readonly (string | undefined)[]).includes(on)) {
      console.error(t('build.onMac'));

      return 2;
    }

    const flags = ['--clean', '--prebuild', '--bump', '--upload', '--push'];
    const has = (flag: string) => args.includes(flag);
    const clean = has('--clean');
    const parsed = buildWords(args.filter((arg) => !flags.includes(arg)));

    if (!parsed) {
      return 2;
    }

    const { app, variant } = parsed;
    const ios = parsed.platform === 'ios';

    // The command's project (src/cliScope.ts): the folder's, or --project's.
    const scope = currentProject();
    const file = scope ? join(scope.root, ProjectFileName) : undefined;

    if (!file) {
      console.error(t('cli.notFound', { folder: process.cwd() }));

      return 1;
    }

    const read = readProject(file);

    if (!read.project) {
      console.error(t('keys.fixFirst', { file }));

      return 1;
    }

    if (ios) {
      return buildIos(dirname(file), read.project, app, variant as IosVariant, has);
    }

    const placement = await placeAndroid(on as BuildOn, dirname(file));

    if ('problem' in placement) {
      console.error(t(`build.${placement.problem}`, problemValues(placement)));

      return 1;
    }

    placedOn = placement.on;

    const plan = await planAndroidBuild(read.project, dirname(file), app, variant as AndroidVariant, {
      clean,
      prebuild: has('--prebuild'),
      bump: has('--bump'),
      upload: has('--upload'),
      push: has('--push'),
      on: placement.on,
      keylo: await findKeylo(),
    });

    if ('problem' in plan) {
      console.error(t(`build.${plan.problem}`, problemValues(plan)));

      return 1;
    }

    console.log(t('build.starting', { app: plan.app, variant: t(`build.variants.${plan.variant}`) }));
    console.log(plan.signer.from === 'keylo' ? t('build.signedKeylo', { name: plan.signer.name }) : t(`build.signed.${plan.signer.from}`));

    const placed = placementNote(placement, (key, values) => t(key as never, values));

    if (placed) {
      console.log(placed);
    }

    if (plan.mac) {
      const code = await runAndroidOnMac(plan, {
        jobId: randomUUID(),
        push: (line) => console.log(line),
        onChild: () => undefined,
        cancelled: () => false,
        runHere: (step) => {
          console.log(t('build.step', { step: step.label }));

          return runStep(step, (line) => console.log(line));
        },
      });

      if (code !== 0) {
        console.error(t('build.failed', { code }));
      }

      return code === 0 ? 0 : 1;
    }

    const result = await runAndroidBuild(
      plan,
      (line) => console.log(line),
      (step) => console.log(t('build.step', { step: step.label })),
    );

    if (result.code !== 0) {
      console.error(t('build.failed', { code: result.code }));

      return 1;
    }

    console.log(result.outputs.length > 0 ? t('build.built', { file: result.outputs[0] ?? '' }) : t('build.noOutput', { folder: plan.outputDir }));

    return 0;
  }
}
