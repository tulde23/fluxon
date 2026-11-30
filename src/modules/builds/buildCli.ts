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
import { dirname, resolve } from 'node:path';

import type ProjectText from '../../../locales/en-US/project.json';
import { type AndroidVariant, AndroidVariants, planAndroidBuild, runAndroidBuild } from '../../project/androidBuild.ts';
import { IosVariants, type IosVariant, iosCommand, planIosBuild } from '../../project/iosBuild.ts';
import { findKeylo } from '../../project/keylo.ts';
import { findProjectFile, type Project, readProject } from '../../project/project.ts';
import { macCheckout } from '../../engine/exec.ts';
import { keychainFromKeylo } from './keychain.ts';
import { runIosJob } from './service.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof ProjectText>('project');

const isVariant = (value: string | undefined): value is AndroidVariant => (AndroidVariants as readonly string[]).includes(value ?? '');
const isIosVariant = (value: string | undefined): value is IosVariant => (IosVariants as readonly string[]).includes(value ?? '');

const problemValues = (plan: { readonly problem: string }): Record<string, string> =>
  'apps' in plan && Array.isArray(plan.apps)
    ? { apps: plan.apps.join(', ') }
    : 'app' in plan && typeof plan.app === 'string'
      ? { app: plan.app }
      : 'folder' in plan && typeof plan.folder === 'string'
        ? { folder: plan.folder }
        : 'part' in plan && typeof plan.part === 'string'
          ? { part: plan.part }
          : {};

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

  const fromKeylo = plan.keychain && process.platform !== 'darwin' ? await keychainFromKeylo() : undefined;

  console.log(iosCommand(plan.app, plan.variant, options));
  console.log(t(process.platform === 'darwin' ? 'build.iosHere' : 'build.iosOnMac'));

  const code = await runIosJob(plan, {
    jobId: randomUUID(),
    ...(fromKeylo ? { password: fromKeylo.password } : {}),
    push: (line) => console.log(line),
    onChild: () => undefined,
    cancelled: () => false,
  });

  if (code !== 0) {
    console.error(t('build.failed', { code }));
  }

  return code === 0 ? 0 : 1;
}

export const build: CliCommand = {
  name: 'build',
  usage:
    'build [app] <android|ios> <variant> [--clean] [--prebuild] [--bump] [--upload] [--push]   build an app as fluxon.yaml describes it: android debug|release|bundle, ios simulator|simulator-release|testflight; a bundle or a TestFlight build can take its number from the store, be uploaded and have its number pushed to main',
  async run(args) {
    const flags = ['--clean', '--prebuild', '--bump', '--upload', '--push'];
    const has = (flag: string) => args.includes(flag);
    const clean = has('--clean');
    const words = args.filter((arg) => !flags.includes(arg));
    const ios = words.includes('ios');
    const at = words.indexOf(ios ? 'ios' : 'android');
    const app = at === 1 ? words[0] : undefined;
    const variant = words[at + 1];

    if (at < 0 || at > 1 || words.length !== at + 2 || !(ios ? isIosVariant(variant) : isVariant(variant))) {
      return 2;
    }

    const file = findProjectFile(resolve(process.cwd()));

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

    const plan = await planAndroidBuild(read.project, dirname(file), app, variant as AndroidVariant, {
      clean,
      prebuild: has('--prebuild'),
      bump: has('--bump'),
      upload: has('--upload'),
      push: has('--push'),
      keylo: await findKeylo(),
    });

    if ('problem' in plan) {
      console.error(t(`build.${plan.problem}`, problemValues(plan)));

      return 1;
    }

    console.log(t('build.starting', { app: plan.app, variant: t(`build.variants.${plan.variant}`) }));
    console.log(plan.signer.from === 'keylo' ? t('build.signedKeylo', { name: plan.signer.name }) : t(`build.signed.${plan.signer.from}`));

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
  },
};
