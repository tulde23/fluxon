/**
 * `fluxon project [folder]` and `fluxon init [folder]`: the project's `fluxon.yaml`.
 *
 * In Settings because the file is where a project tells Fluxon what it is, as the
 * settings file is where this PC does. `project` finds the file from the folder given
 * (or the current one) as git finds its own, falling back to the repository in Settings,
 * and checks it; `init` writes a first one at the repository's top.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import type ProjectText from '../../../locales/en-US/project.json';
import { repoSetting } from '../../engine/repo.ts';
import { detectApps, initText } from '../../project/detect.ts';
import { findProjectFile, type Problem, type Project, ProjectFileName, readProject } from '../../project/project.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof ProjectText>('project');

export const problemWords = (problem: Problem): string => t(`problems.${problem.code}`, problem.values);

/** The folder a command acts on: the one named, or the current one. */
const folderOf = (arg: string | undefined): string => resolve(arg ?? process.cwd());

/** The repository's top, holding `.git`, at or above `from`; `from` itself when there is none. */
function repositoryTop(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      return dir;
    }

    if (dirname(dir) === dir) {
      return from;
    }
  }
}

type StoreNeed = 'signing' | 'play' | 'team' | 'appStore';

/** What each of a project's builds still lacks before it can reach its store. */
export function missingForStore(project: Project): { key: string; platform: 'android' | 'ios'; missing: StoreNeed[] }[] {
  return project.apps.flatMap((app) => [
    ...(app.android
      ? [{ key: app.key, platform: 'android' as const, missing: [...(app.android.signing ? [] : ['signing' as const]), ...(app.android.play ? [] : ['play' as const])] }]
      : []),
    ...(app.ios ? [{ key: app.key, platform: 'ios' as const, missing: [...(app.ios.team ? [] : ['team' as const]), ...(app.ios.appStore ? [] : ['appStore' as const])] }] : []),
  ]);
}

const list = (items: readonly string[]): string => new Intl.ListFormat('en-US', { type: 'conjunction' }).format(items);

function describe(project: Project): void {
  console.log(t(project.apps.length === 1 ? 'cli.title_one' : 'cli.title', { name: project.name, count: project.apps.length }));

  const width = Math.max(...project.apps.map((app) => app.key.length));
  const gaps = missingForStore(project);

  for (const app of project.apps) {
    console.log(t('cli.app', { key: app.key.padEnd(width), framework: t(`framework.${app.framework}`), root: app.root }));

    if (app.android) {
      const values = { id: app.android.id, root: app.android.root, module: app.android.module, base: app.android.versionCodeBase };

      console.log(t(app.android.versionCodeBase ? 'cli.androidBase' : 'cli.android', values));
    }

    if (app.ios) {
      console.log(t('cli.ios', { id: app.ios.id, scheme: app.ios.scheme, root: app.ios.root }));
    }

    for (const gap of gaps.filter((candidate) => candidate.key === app.key && candidate.missing.length > 0)) {
      console.log(t('cli.cantShip', { platform: t(`framework.${gap.platform}`), missing: list(gap.missing.map((item) => t(`cli.missing.${item}`))) }));
    }
  }

  const { marketing, numbers } = project.versions;

  console.log(
    marketing
      ? t('cli.version', { source: marketing.key ? `${marketing.file}#${marketing.key}` : marketing.file, numbers: t(`cli.numbers.${numbers}`) })
      : t('cli.noVersion'),
  );

  if (project.recipes.length > 0) {
    console.log(t('cli.recipes', { names: project.recipes.map((recipe) => recipe.name).join(', ') }));
  }
}

const project: CliCommand = {
  name: 'project',
  usage: 'project [folder]   check fluxon.yaml and show what it describes',
  async run(args, json) {
    const from = folderOf(args[0]);
    const saved = args[0] === undefined ? repoSetting().value : undefined;
    const file = findProjectFile(from) ?? (saved ? findProjectFile(saved) : undefined);

    if (!file) {
      console.error(t('cli.notFound', { folder: from }));

      return 1;
    }

    const read = readProject(file);
    const errors = read.problems.filter((problem) => problem.severity === 'error').length;

    if (json) {
      const problems = read.problems.map((problem) => ({ ...problem, message: problemWords(problem) }));

      console.log(JSON.stringify({ file, project: read.project ?? null, problems }, null, 2));

      return errors > 0 ? 1 : 0;
    }

    console.log(t('cli.file', { file }));

    if (read.project) {
      describe(read.project);
    }

    const shown = relative(process.cwd(), file) || ProjectFileName;

    for (const problem of read.problems) {
      const severity = t(`severity.${problem.severity}`);

      console.log(t('cli.problem', { file: shown, line: problem.line, column: problem.column, severity, message: problemWords(problem) }));
    }

    const warnings = read.problems.length - errors;

    console.log(
      read.problems.length === 0
        ? t('cli.clean')
        : t('cli.counts', { errors: t('cli.errors', { count: errors }), warnings: t('cli.warnings', { count: warnings }) }),
    );

    return errors > 0 ? 1 : 0;
  },
};

const init: CliCommand = {
  name: 'init',
  usage: 'init [folder]   write a fluxon.yaml from the apps found in a repository',
  async run(args) {
    const top = repositoryTop(folderOf(args[0]));
    const file = join(top, ProjectFileName);

    if (existsSync(file)) {
      console.error(t('cli.exists', { file }));

      return 1;
    }

    const apps = detectApps(top);

    if (apps.length === 0) {
      console.error(t('cli.nothingFound', { folder: top }));

      return 1;
    }

    // `wx`: never over a file that appeared since the check above.
    writeFileSync(file, initText(basename(top), apps, t), { encoding: 'utf8', flag: 'wx' });
    console.log(t(apps.length === 1 ? 'cli.wrote_one' : 'cli.wrote', { file, count: apps.length }));

    const width = Math.max(...apps.map((app) => app.key.length));

    for (const app of apps) {
      console.log(t('cli.found', { key: app.key.padEnd(width), framework: t(`framework.${app.framework}`), root: app.root }));
    }

    console.log(t('cli.next'));

    return 0;
  },
};

export const projectCli: readonly CliCommand[] = [project, init];
