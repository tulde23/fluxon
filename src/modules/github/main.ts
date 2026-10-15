/**
 * The GitHub module in the main process. The window is untrusted input like everywhere
 * else in this tool: a query is checked field by field, run ids and PR numbers must be
 * positive whole numbers, and a commit must be forty hex digits, before gh is run.
 */
import type { MainModule } from '../../shared/module.ts';
import { GitHubChannels as C } from './api.ts';
import { isPositiveId, isSha, validRunIds, validRunsQuery } from './model.ts';
import { deleteRuns, listPulls, listRuns, listWorkflows, mergePull } from './service.ts';

function pullNumber(value: unknown): number {
  if (!isPositiveId(value)) {
    throw new Error('Not a pull request number');
  }

  return value;
}

function commit(value: unknown): string {
  if (!isSha(value)) {
    throw new Error('Not a commit');
  }

  return value;
}

export const githubMain: MainModule = {
  register(ipc) {
    ipc.handle(C.runs, (_event, query: unknown) => listRuns(validRunsQuery(query)));
    ipc.handle(C.workflows, () => listWorkflows());
    ipc.handle(C.deleteRuns, (_event, ids: unknown) => deleteRuns(validRunIds(ids)));
    ipc.handle(C.pulls, () => listPulls());
    ipc.handle(C.merge, (_event, number: unknown, sha: unknown) => mergePull(pullNumber(number), commit(sha)));
  },
};
