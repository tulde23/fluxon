/**
 * `fluxon build [app] android <debug|release|bundle> [--clean]`: builds the app as the
 * project's `fluxon.yaml` describes it (src/project/androidBuild.ts), from anywhere in
 * the project. Gradle's output streams through; the last lines say what was built,
 * where, and whose key signed it.
 */
import { dirname, resolve } from 'node:path';

import type ProjectText from '../../../locales/en-US/project.json';
import { type AndroidVariant, AndroidVariants, planAndroidBuild, runAndroidBuild } from '../../project/androidBuild.ts';
import { findKeylo } from '../../project/keylo.ts';
import { findProjectFile, readProject } from '../../project/project.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof ProjectText>('project');

const isVariant = (value: string | undefined): value is AndroidVariant => (AndroidVariants as readonly string[]).includes(value ?? '');

export const build: CliCommand = {
  name: 'build',
  usage:
    'build [app] android <debug|release|bundle> [--clean] [--prebuild] [--bump] [--upload] [--push]   build an app as fluxon.yaml describes it; a bundle can take its version code from Play, be uploaded and have its number pushed to main',
  async run(args) {
    const flags = ['--clean', '--prebuild', '--bump', '--upload', '--push'];
    const has = (flag: string) => args.includes(flag);
    const clean = has('--clean');
    const words = args.filter((arg) => !flags.includes(arg));
    const at = words.indexOf('android');
    const app = at === 1 ? words[0] : undefined;
    const variant = words[at + 1];

    if (at < 0 || at > 1 || !isVariant(variant) || words.length !== at + 2) {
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

    const plan = await planAndroidBuild(read.project, dirname(file), app, variant, {
      clean,
      prebuild: has('--prebuild'),
      bump: has('--bump'),
      upload: has('--upload'),
      push: has('--push'),
      keylo: await findKeylo(),
    });

    if ('problem' in plan) {
      const values: Record<string, string> =
        'apps' in plan ? { apps: plan.apps.join(', ') } : 'app' in plan ? { app: plan.app } : 'folder' in plan ? { folder: plan.folder } : 'part' in plan ? { part: plan.part } : {};

      console.error(t(`build.${plan.problem}`, values));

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
