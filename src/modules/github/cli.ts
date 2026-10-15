/**
 * `orb dev runs [page]` and `orb dev prs`: the GitHub tab's two lists, read-only.
 *
 * Deleting runs and merging stay in the window, where each is confirmed by name; in a
 * terminal `gh` itself already does both, with its own prompts.
 */
import type GitHub from '../../../locales/en-US/github.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import type { Answer, Who } from './api.ts';
import { validRunsQuery } from './model.ts';
import { listPulls, listRuns } from './service.ts';
import { problemWords } from './words.ts';

const t = loadT<typeof GitHub>('github');

/** Prints the problem and answers 1, or prints who answered and hands the value on. */
function report<T>(answer: Answer<T>, json: boolean): T | null {
  if (!answer.ok) {
    console.error(json ? JSON.stringify(answer, null, 2) : problemWords(t, answer));

    return null;
  }

  if (!json) {
    console.log(t('cli.who', who(answer.who)));
  }

  return answer.value;
}

const who = (value: Who) => ({ repo: value.repo, account: value.account });

const runs: CliCommand = {
  name: 'runs',
  usage: 'runs [page]   GitHub Actions runs, newest first',
  async run(args, json) {
    if (args.length > 1) {
      return 2;
    }

    const page = await listRuns(validRunsQuery({ page: args[0] === undefined ? 1 : Number(args[0]) }));
    const value = report(page, json);

    if (!value) {
      return 1;
    }

    if (json) {
      console.log(JSON.stringify(value, null, 2));

      return 0;
    }

    for (const run of value.runs) {
      console.log(
        t('cli.runLine', {
          id: run.id,
          state: t(`runs.states.${run.state}`).padEnd(12),
          workflow: run.workflow.padEnd(10),
          branch: (run.branch ?? '').padEnd(24),
          title: run.title,
        }),
      );
    }

    console.log(t('cli.runsFooter', { shown: value.runs.length, total: value.total, page: value.page }));

    return 0;
  },
};

const prs: CliCommand = {
  name: 'prs',
  usage: 'prs   open pull requests, with checks and whether each merges',
  async run(args, json) {
    if (args.length > 0) {
      return 2;
    }

    const value = report(await listPulls(), json);

    if (!value) {
      return 1;
    }

    if (json) {
      console.log(JSON.stringify(value, null, 2));

      return 0;
    }

    if (value.length === 0) {
      console.log(t('cli.noPulls'));
    }

    for (const pull of value) {
      console.log(
        t('cli.pullLine', {
          number: pull.number,
          verdict: t(`pulls.verdictShort.${pull.verdict}`).padEnd(9),
          checks: t(`pulls.checks.${pull.checks}`).padEnd(7),
          head: pull.head,
          base: pull.base,
          title: pull.title,
        }),
      );
    }

    return 0;
  },
};

export const githubCli: readonly CliCommand[] = [runs, prs];
