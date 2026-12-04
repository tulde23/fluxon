/**
 * `fluxon keys [folder]` and `fluxon keys import [folder] [--dry-run] [--overwrite]`.
 *
 * `keys` says where each of the project's signing and store keys is kept, and for a
 * `keylo:` one whether every part is in Keylo, from names alone: no value is read and
 * no identity check is asked for. `import` moves them into Keylo (src/project/keys.ts).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type ProjectText from '../../../locales/en-US/project.json';
import { macCheckout } from '../../engine/projects.ts';
import { macHost } from '../../engine/settings.ts';
import { findKeylo, keyloItems } from '../../project/keylo.ts';
import { keyStatuses, whereKept } from '../../project/keyStatus.ts';
import { type ImportPlan, type KeyKind, KeyParts, KeyPlatform, planImport, rewriteForKeylo, runImport } from '../../project/keys.ts';
import { currentProject } from '../../engine/projectScope.ts';
import { findProjectFile, type Project, readProject } from '../../project/project.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof ProjectText>('project');

function loadProject(folder: string | undefined): { file: string; project: Project } | undefined {
  // The folder named, else the command's project (src/cliScope.ts: this folder's, or --project's).
  const from = resolve(folder ?? currentProject()?.root ?? process.cwd());
  const file = findProjectFile(from);

  if (!file) {
    console.error(t('cli.notFound', { folder: from }));

    return undefined;
  }

  const read = readProject(file);

  if (!read.project) {
    console.error(t('keys.fixFirst', { file }));

    return undefined;
  }

  return { file, project: read.project };
}

async function status(folder: string | undefined, json: boolean): Promise<number> {
  const loaded = loadProject(folder);

  if (!loaded) {
    return 1;
  }

  const keylo = await findKeylo();
  const items = keylo.ok ? await keyloItems(keylo.path) : new Map<string, string | undefined>();
  const keys = keyStatuses(loaded.project, items);

  if (json) {
    console.log(JSON.stringify({ file: loaded.file, keylo, keys }, null, 2));

    return keys.some((key) => key.state === 'missing') ? 1 : 0;
  }

  console.log(keylo.ok ? t('keys.keylo', { version: keylo.version, path: keylo.path }) : keylo.old ? t('keys.keyloOld', keylo.old) : t('keys.keyloMissing'));

  const width = Math.max(...keys.map((key) => key.app.length));

  for (const key of keys) {
    const where = whereKept(key);

    const values = { app: key.app.padEnd(width), kind: t(`keys.kind.${key.kind}`), where, missing: key.missing.join(', ') };

    console.log(t(`keys.line.${key.state as 'notSet'}`, values));
  }

  return keys.some((key) => key.state === 'missing') ? 1 : 0;
}

function printPlan(plan: ImportPlan): void {
  for (const group of plan.groups) {
    console.log(t('keys.planGroup', { kind: t(`keys.kind.${group.kind}`), target: group.target, apps: group.apps.join(', ') }));

    for (const part of group.parts) {
      console.log(t('keys.planPart', { name: part.name, where: part.source.where }));
    }
  }

  for (const gap of plan.notFound) {
    console.log(t('keys.planNotFound', { kind: t(`keys.kind.${gap.kind}`), app: gap.app }));
  }
}

async function importKeys(args: readonly string[]): Promise<number> {
  const dryRun = args.includes('--dry-run');
  const overwrite = args.includes('--overwrite');
  const onlyAt = args.indexOf('--only');
  const only = onlyAt >= 0 ? args[onlyAt + 1] : undefined;
  const rest = args.filter((arg, index) => arg !== '--dry-run' && arg !== '--overwrite' && index !== onlyAt && index !== onlyAt + 1);

  if (rest.length > 1 || rest.some((arg) => arg.startsWith('--')) || (onlyAt >= 0 && only !== 'android' && only !== 'ios')) {
    return 2;
  }

  const loaded = loadProject(rest[0]);

  if (!loaded) {
    return 1;
  }

  // `--only android|ios`: the keys of one platform.
  const full = planImport(loaded.project, dirname(loaded.file));
  const ofPlatform = (kind: KeyKind) => only === undefined || KeyPlatform[kind].toLowerCase() === only;
  const plan = { groups: full.groups.filter((group) => ofPlatform(group.kind)), notFound: full.notFound.filter((gap) => ofPlatform(gap.kind)) };

  if (plan.groups.length === 0) {
    console.log(t('keys.nothingToImport'));
    printPlan(plan);

    return plan.notFound.length > 0 ? 1 : 0;
  }

  printPlan(plan);

  if (dryRun) {
    console.log(t('keys.dryRun'));

    return 0;
  }

  const keylo = await findKeylo();

  if (!keylo.ok) {
    console.error(keylo.old ? t('keys.keyloOld', keylo.old) : t('keys.keyloMissing'));

    return 1;
  }

  const items = await keyloItems(keylo.path);
  const taken = plan.groups.flatMap((group) => group.parts.map((part) => part.name)).filter((name) => items.has(name));

  if (taken.length > 0 && !overwrite) {
    console.error(t('keys.taken', { names: taken.join(', ') }));

    return 1;
  }

  console.log(t('keys.saving'));

  const result = await runImport(keylo.path, plan, { host: macHost(), macRepo: macCheckout(), projectName: loaded.project.name });

  if (result.checkFailed !== undefined) {
    console.error(t('keys.checkFailed', { count: result.saved.length, error: result.checkFailed }));

    return 1;
  }

  if (result.mismatched.length > 0) {
    console.error(t('keys.mismatch', { names: result.mismatched.join(', ') }));

    return 1;
  }

  writeFileSync(loaded.file, rewriteForKeylo(readFileSync(loaded.file, 'utf8'), plan), 'utf8');
  console.log(t(result.saved.length === 1 ? 'keys.done_one' : 'keys.done', { count: result.saved.length, file: loaded.file }));

  return 0;
}

const keys: CliCommand = {
  name: 'keys',
  usage: 'keys [import] [folder] [--only android|ios] [--dry-run] [--overwrite]   where the signing and store keys are kept; import moves them into Keylo',
  async run(args, json) {
    return args[0] === 'import' ? importKeys(args.slice(1)) : args.length <= 1 ? status(args[0], json) : 2;
  },
};

export const keysCli: readonly CliCommand[] = [keys];

/** For the tests: every kind has words. */
export const KeyKinds = Object.keys(KeyParts) as KeyKind[];
