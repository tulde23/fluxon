/**
 * `fluxon new <kind> <app name>` (2026-12-02): a new project, as the New project page makes
 * one (src/project/createProject.ts), in the current folder unless `--in` names another.
 */
import { resolve } from 'node:path';

import type CreateText from '../../../locales/en-US/create.json';
import type ProjectText from '../../../locales/en-US/project.json';
import { signedInAccounts } from '../../engine/gh.ts';
import { createProject } from '../../project/createProject.ts';
import { failureText, problemText } from '../../project/createWords.ts';
import { folderNameOf, type ScaffoldKind, ScaffoldKinds, suggestedId } from '../../project/scaffold.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';

const t = loadT<typeof CreateText>('create');
const tp = loadT<typeof ProjectText>('project');

interface NewArgs {
  kind: ScaffoldKind;
  displayName: string;
  name?: string;
  id?: string;
  parent?: string;
  owner?: string;
  account?: string;
  visibility: 'private' | 'public';
}

/** The kind, the app's name, then options in any order; undefined when they don't parse. */
export function newArgs(args: readonly string[]): NewArgs | undefined {
  const [kind, displayName, ...rest] = args;

  if (!kind || !(ScaffoldKinds as readonly string[]).includes(kind) || !displayName || displayName.startsWith('--')) {
    return undefined;
  }

  const parsed: NewArgs = { kind: kind as ScaffoldKind, displayName, visibility: 'private' };
  const options: Record<string, 'name' | 'id' | 'parent' | 'owner' | 'account'> = { '--name': 'name', '--id': 'id', '--in': 'parent', '--github': 'owner', '--account': 'account' };

  for (let index = 0; index < rest.length; index++) {
    const option = rest[index] ?? '';
    const field = options[option];

    if (option === '--public') {
      parsed.visibility = 'public';
    } else if (field && rest[index + 1] !== undefined) {
      parsed[field] = rest[++index] ?? '';
    } else {
      return undefined;
    }
  }

  return parsed.account !== undefined && parsed.owner === undefined ? undefined : parsed;
}

/** The gh account to create with: the one named, else the owner when gh holds it, else gh's active one. */
async function accountFor(owner: string, named: string | undefined): Promise<string | undefined> {
  if (named) {
    return named;
  }

  const accounts = ((await signedInAccounts()) ?? []).filter((account) => account.ok);

  return (accounts.find((account) => account.login.toLowerCase() === owner.toLowerCase()) ?? accounts.find((account) => account.active) ?? accounts[0])?.login;
}

const newProject: CliCommand = {
  name: 'new',
  usage: t('cli.usage'),
  async run(args) {
    const parsed = newArgs(args);

    if (!parsed) {
      return 2;
    }

    const name = parsed.name ?? folderNameOf(parsed.displayName);
    const account = parsed.owner ? await accountFor(parsed.owner, parsed.account) : undefined;
    const request = {
      kind: parsed.kind,
      displayName: parsed.displayName,
      name,
      id: parsed.id ?? suggestedId(name),
      parent: resolve(parsed.parent ?? process.cwd()),
      ...(parsed.owner ? { github: { owner: parsed.owner, account: account ?? '', visibility: parsed.visibility } } : {}),
    };

    const result = await createProject(request, { project: tp, create: t }, (event) => {
      console.log(event.type === 'step' ? t('cli.step', { step: t(`steps.${event.step}`) }) : event.text);
    });

    if ('problems' in result) {
      for (const problem of result.problems) {
        console.error(problemText(t, problem));
      }

      return 1;
    }

    if (!result.ok) {
      console.error(failureText(t, result.failure));

      return 1;
    }

    console.log(t('cli.made', { name: parsed.displayName, folder: result.folder }));

    if (result.url) {
      console.log(t('cli.pushed', { url: result.url }));
    }

    console.log(t('cli.next', { folder: result.folder }));

    return 0;
  },
};

export const newCli: readonly CliCommand[] = [newProject];
