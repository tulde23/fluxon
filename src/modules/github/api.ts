/**
 * The GitHub module's bridge and its data. Free of Node and React, like every api.ts.
 *
 * The window names a page, a filter, run ids and a pull request's number and head; it
 * never names an endpoint, a method or an account, and it never sees a token. Main
 * validates every argument (main.ts) before gh is run.
 */
import type { Transport } from '../../shared/module.ts';

/**
 * A run's state as one word: its conclusion once completed, its status before. A value
 * GitHub adds later is `other` rather than a missing key in github.json.
 */
export const RunStates = [
  'queued',
  'in_progress',
  'waiting',
  'requested',
  'pending',
  'success',
  'failure',
  'cancelled',
  'skipped',
  'neutral',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
  'other',
] as const;

export type RunState = (typeof RunStates)[number];

export interface Run {
  readonly id: number;
  readonly workflow: string;
  readonly workflowId: number;
  readonly runNumber: number;
  readonly attempt: number;

  /** The commit's first line or the PR's title, as GitHub shows it. */
  readonly title: string;
  readonly branch: string | null;

  /** GitHub's trigger name (`push`, `workflow_dispatch`): an identifier, shown as code. */
  readonly event: string;
  readonly sha: string;
  readonly state: RunState;

  /** GitHub refuses to delete a run that has not completed; see `isDeletable`. */
  readonly deletable: boolean;
  readonly startedAt: string | null;
  readonly updatedAt: string;

  /** Whole seconds from start to last update, or to now for one still running. */
  readonly durationS: number | null;

  /** Only ever an https://github.com/ address, or null. */
  readonly url: string | null;
}

export interface RunsPage {
  readonly runs: readonly Run[];
  readonly total: number;
  readonly page: number;
  readonly hasMore: boolean;
}

export interface Workflow {
  readonly id: number;
  readonly name: string;
}

/** The status filter's choices, each a value GitHub's `status` query parameter takes. */
export const RunStatusFilters = ['success', 'failure', 'cancelled', 'skipped', 'in_progress', 'queued'] as const;

export type RunStatusFilter = (typeof RunStatusFilters)[number];

export interface RunsQuery {
  readonly page: number;
  readonly workflowId?: number;
  readonly status?: RunStatusFilter;
}

export const RunsPerPage = 50;

/** Most runs one Delete may name, so a mistake cannot empty the history in one press. */
export const MaxDeleteBatch = 100;

export interface DeleteFailure {
  readonly id: number;
  readonly detail: string;
}

export interface DeleteSummary {
  readonly deleted: readonly number[];
  readonly failed: readonly DeleteFailure[];
}

/** Checks on a PR's head commit, check runs and commit statuses together. */
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none';

/** Whether Merge is offered, and if not, why. Decided by `mergeVerdict`, in main as well. */
export type MergeVerdict = 'ready' | 'draft' | 'checking' | 'conflicts' | 'blocked';

export interface Pull {
  readonly number: number;
  readonly title: string;
  readonly head: string;
  readonly base: string;
  readonly author: string;
  readonly draft: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly url: string | null;

  /** The head commit Merge is pinned to, so a push after the list was read is refused. */
  readonly sha: string;
  readonly mergeableState: string;
  readonly checks: ChecksState;
  readonly verdict: MergeVerdict;
}

export interface MergeResult {
  readonly merged: boolean;

  /** Why main refused before asking GitHub, when it did. */
  readonly verdict?: MergeVerdict;

  /** GitHub's own message when it refused. */
  readonly detail?: string;
}

/**
 * Why the tab cannot answer. Each has words in github.json saying what to run.
 * `noAccess` is a 404 or 403 from the repository: the account cannot see it, or lacks
 * the permission for what was asked.
 */
export type GitHubProblem = 'noGh' | 'noAccounts' | 'chooseAccount' | 'noneCanSee' | 'notSignedIn' | 'unauthorized' | 'noAccess' | 'failed';

export const GitHubProblems: readonly GitHubProblem[] = ['noGh', 'noAccounts', 'chooseAccount', 'noneCanSee', 'notSignedIn', 'unauthorized', 'noAccess', 'failed'];

/** Who answered: shown in the tab's header as "as tulde23", so a switch is visible. */
export interface Who {
  readonly account: string;
  readonly source: 'setting' | 'env' | 'discovered';
  readonly repo: string;
}

export type Answer<T> =
  | { readonly ok: true; readonly value: T; readonly who: Who }
  | {
      readonly ok: false;
      readonly problem: GitHubProblem;
      readonly repo: string;
      readonly account?: string;
      readonly accounts?: readonly string[];
      readonly detail?: string;
    };

export const GitHubChannels = {
  runs: 'github:runs',
  workflows: 'github:workflows',
  deleteRuns: 'github:delete-runs',
  pulls: 'github:pulls',
  merge: 'github:merge',
} as const;

export interface GitHubApi {
  runs(query: RunsQuery): Promise<Answer<RunsPage>>;
  workflows(): Promise<Answer<readonly Workflow[]>>;

  /** Deletes completed runs; each failure is reported by id with GitHub's words. */
  deleteRuns(ids: readonly number[]): Promise<Answer<DeleteSummary>>;

  /** Open pull requests, each with mergeability and checks. */
  pulls(): Promise<Answer<readonly Pull[]>>;

  /** Merges with a merge commit, pinned to `sha`. Main re-reads the PR and judges it first. */
  merge(number: number, sha: string): Promise<Answer<MergeResult>>;
}

export const githubBridge = ({ invoke }: Transport): GitHubApi => ({
  runs: (query) => invoke(GitHubChannels.runs, query) as Promise<Answer<RunsPage>>,
  workflows: () => invoke(GitHubChannels.workflows) as Promise<Answer<readonly Workflow[]>>,
  deleteRuns: (ids) => invoke(GitHubChannels.deleteRuns, ids) as Promise<Answer<DeleteSummary>>,
  pulls: () => invoke(GitHubChannels.pulls) as Promise<Answer<readonly Pull[]>>,
  merge: (number, sha) => invoke(GitHubChannels.merge, number, sha) as Promise<Answer<MergeResult>>,
});
