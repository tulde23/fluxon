/**
 * `fluxon tests [flaky] [--prune]` (2026-12-10): this project's test runs, the window's and the
 * terminal's, newest first, as the Tests tab's History shows them; `flaky` lists only the flows
 * that both passed and failed. Running tests stays `fluxon test` (Devices' command).
 */
import type Tests from '../../../locales/en-US/tests.json';
import { KeepDays, pruneRecordings } from '../../engine/captures.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { flakiness, type TestRun } from './api.ts';
import { history } from './service.ts';

const t = loadT<typeof Tests>('tests');

/** Each flow that has been flaky over the runs, with how often it passed. */
export function flakyFlows(runs: readonly TestRun[]): { readonly flow: string; readonly passed: number; readonly count: number }[] {
  const flows = [...new Set(runs.flatMap((run) => run.cases.map((found) => found.name)))];

  return flows
    .filter((flow) => flakiness(runs, flow) === 'flaky')
    .map((flow) => {
      const results = runs.flatMap((run) => run.cases.filter((found) => found.name === flow));

      return { flow, passed: results.filter((found) => found.ok).length, count: results.length };
    });
}

function resultOf(run: TestRun): string {
  if (run.status === 'running') {
    return t('history.running');
  }

  if (run.cases.length === 0) {
    return run.status === 'cancelled' ? t('history.cancelled') : t('history.noReport');
  }

  return t('history.passed', { passed: run.cases.filter((found) => found.ok).length, count: run.cases.length });
}

const tests: CliCommand = {
  name: 'tests',
  usage: 'tests [flaky] [--prune]',
  async run(args, json) {
    if (args.includes('--prune')) {
      console.log(t('cli.pruned', { count: pruneRecordings(), days: KeepDays }));
    }

    const runs = history();
    const flaky = flakyFlows(runs);

    if (json) {
      console.log(JSON.stringify(args.includes('flaky') ? flaky : runs, null, 2));

      return 0;
    }

    if (!args.includes('flaky')) {
      if (runs.length === 0) {
        console.log(t('cli.none'));
      }

      for (const run of runs.slice(0, 40)) {
        console.log(
          t('cli.row', {
            when: new Date(run.startedAt).toLocaleString('en-US'),
            device: run.deviceName ?? run.serial,
            result: resultOf(run),
            what: run.flows?.join(', ') ?? (run.tags ? run.tags.map((tag) => `#${tag}`).join(' ') : t('history.allFlows', { app: run.app })),
          }),
        );
      }
    }

    if (flaky.length > 0) {
      console.log(t('cli.flakyHead'));

      for (const each of flaky) {
        console.log(t('cli.flakyRow', each));
      }
    } else if (args.includes('flaky')) {
      console.log(t('history.flakyNone'));
    }

    return 0;
  },
};

export const testsCli: readonly CliCommand[] = [tests];
