/**
 * The GitHub tab's pure logic: GitHub's JSON into the tab's shapes, which runs can be
 * deleted, whether a PR may be merged, a batch delete's summary, gh's errors, the
 * window's arguments, and which answer is still wanted. No Node and no React, so main,
 * the CLI, the window and the tests all import it.
 */
import {
  type ChecksState,
  type DeleteSummary,
  MaxDeleteBatch,
  type MergeVerdict,
  type Pull,
  type Run,
  type RunState,
  RunStates,
  type RunStatusFilter,
  RunStatusFilters,
  type RunsQuery,
  type Workflow,
} from './api.ts';

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const int = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) ? value : null);

/** A positive whole number that fits: a run id, a PR number, a workflow id, a page. */
export const isPositiveId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** A full commit id, as Merge pins it. */
export const isSha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

/**
 * A link the window may open: GitHub's own pages only. The window's open handler takes
 * any https address, so the narrowing is here, where the JSON is read.
 */
export const githubUrl = (value: unknown): string | null => {
  const url = str(value);

  return url && url.startsWith('https://github.com/') ? url : null;
};

/**
 * GitHub deletes only completed runs; a queued or running one is refused (it has to be
 * cancelled first). So only `completed` is offered, and the window keeps the others'
 * checkboxes disabled. GitHub is still the judge: a run that started again between the
 * list and the press fails, and is reported.
 */
export const isDeletable = (status: string | null): boolean => status === 'completed';

function runState(status: string | null, conclusion: string | null): RunState {
  const word = status === 'completed' ? conclusion : status;

  return (RunStates as readonly string[]).includes(word ?? '') ? (word as RunState) : 'other';
}

const seconds = (from: string | null, to: number): number | null => {
  const start = from ? Date.parse(from) : NaN;

  return Number.isNaN(start) || Number.isNaN(to) ? null : Math.max(0, Math.round((to - start) / 1000));
};

export function parseRun(raw: unknown, now: number): Run | null {
  const run = record(raw);
  const id = int(run['id']);

  if (!id || id <= 0) {
    return null;
  }

  const status = str(run['status']);
  const startedAt = str(run['run_started_at']) ?? str(run['created_at']);
  const updatedAt = str(run['updated_at']) ?? startedAt ?? '';
  const end = status === 'completed' ? Date.parse(updatedAt) : now;

  return {
    id,
    workflow: str(run['name']) ?? '',
    workflowId: int(run['workflow_id']) ?? 0,
    runNumber: int(run['run_number']) ?? 0,
    attempt: int(run['run_attempt']) ?? 1,
    title: str(run['display_title']) ?? '',
    branch: str(run['head_branch']),
    event: str(run['event']) ?? '',
    sha: str(run['head_sha']) ?? '',
    state: runState(status, str(run['conclusion'])),
    deletable: isDeletable(status),
    startedAt,
    updatedAt,
    durationS: seconds(startedAt, end),
    url: githubUrl(run['html_url']),
  };
}

/** `GET …/actions/runs`: `{ total_count, workflow_runs: [...] }`. */
export function parseRuns(raw: unknown, now: number): { runs: Run[]; total: number } {
  const body = record(raw);
  const list = Array.isArray(body['workflow_runs']) ? (body['workflow_runs'] as unknown[]) : [];

  return {
    runs: list.flatMap((run) => parseRun(run, now) ?? []),
    total: int(body['total_count']) ?? 0,
  };
}

export const hasMorePages = (page: number, perPage: number, total: number): boolean => page * perPage < total;

/** `GET …/actions/workflows`: `{ workflows: [{ id, name }] }`, by name. */
export function parseWorkflows(raw: unknown): Workflow[] {
  const list = record(raw)['workflows'];

  return (Array.isArray(list) ? list : [])
    .flatMap((entry: unknown) => {
      const workflow = record(entry);
      const id = int(workflow['id']);
      const name = str(workflow['name']);

      return id && id > 0 && name ? [{ id, name }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether Merge is offered. GitHub computes `mergeable` lazily: the first read after a
 * push says null and `unknown`, and starts the computation, so that is "checking", not
 * a refusal (service.ts reads again once). `blocked` is branch protection (a required
 * check or review); `behind` and `unstable` merge, as on github.com.
 */
export function mergeVerdict(draft: boolean, mergeable: boolean | null, state: string): MergeVerdict {
  if (draft || state === 'draft') {
    return 'draft';
  }

  if (mergeable === false || state === 'dirty') {
    return 'conflicts';
  }

  if (mergeable === null || state === 'unknown' || state === '') {
    return 'checking';
  }

  return state === 'blocked' ? 'blocked' : 'ready';
}

/** The head commit's check runs and combined status, as one state. */
export function checksState(checkRuns: unknown, combinedStatus: unknown): ChecksState {
  const runs = record(checkRuns)['check_runs'];
  const words: ChecksState[] = [];

  for (const entry of Array.isArray(runs) ? runs : []) {
    const run = record(entry);

    if (str(run['status']) !== 'completed') {
      words.push('pending');
    } else {
      const conclusion = str(run['conclusion']);

      words.push(conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped' ? 'passing' : 'failing');
    }
  }

  // A combined status of `pending` with no statuses means nobody reports one: ignore it.
  const status = record(combinedStatus);

  if ((int(status['total_count']) ?? 0) > 0) {
    const state = str(status['state']);

    words.push(state === 'success' ? 'passing' : state === 'pending' ? 'pending' : 'failing');
  }

  return words.includes('failing') ? 'failing' : words.includes('pending') ? 'pending' : words.length > 0 ? 'passing' : 'none';
}

/** One entry of `GET …/pulls` (or `…/pulls/{n}`), before its detail and checks are known. */
export function parsePull(raw: unknown, detail: unknown = raw, checks: ChecksState = 'none'): Pull | null {
  const pull = record(raw);
  const more = record(detail);
  const number = int(pull['number']);
  const head = record(pull['head']);
  const sha = str(head['sha']);

  if (!number || number <= 0 || !sha || !isSha(sha)) {
    return null;
  }

  const draft = pull['draft'] === true || more['draft'] === true;
  const mergeable = typeof more['mergeable'] === 'boolean' ? (more['mergeable'] as boolean) : null;
  const mergeableState = str(more['mergeable_state']) ?? '';

  return {
    number,
    title: str(pull['title']) ?? '',
    head: str(head['ref']) ?? '',
    base: str(record(pull['base'])['ref']) ?? '',
    author: str(record(pull['user'])['login']) ?? '',
    draft,
    createdAt: str(pull['created_at']) ?? '',
    updatedAt: str(pull['updated_at']) ?? '',
    url: githubUrl(pull['html_url']),
    sha,
    mergeableState,
    checks,
    verdict: mergeVerdict(draft, mergeable, mergeableState),
  };
}

/** A batch's outcomes, deleted and failed apart, each in the order asked. */
export function summariseDeletes(outcomes: readonly { id: number; ok: boolean; detail?: string }[]): DeleteSummary {
  return {
    deleted: outcomes.filter((outcome) => outcome.ok).map((outcome) => outcome.id),
    failed: outcomes.filter((outcome) => !outcome.ok).map((outcome) => ({ id: outcome.id, detail: outcome.detail ?? '' })),
  };
}

/**
 * What gh said when a call failed. On an HTTP error gh prints GitHub's JSON body on
 * stdout (`{"message": "…"}`) and `gh: Not Found (HTTP 404)` on stderr, and exits 1; the
 * body's message is the one to show, with the first validation error when there is one.
 */
export function ghError(stdout: string, stderr: string): { status: number | null; message: string } {
  const status = /\(HTTP (\d{3})\)/.exec(stderr)?.[1];
  let message = '';

  try {
    const body = record(JSON.parse(stdout));
    const first = Array.isArray(body['errors']) ? record(body['errors'][0])['message'] : undefined;

    message = [str(body['message']), str(first)].filter(Boolean).join(': ');
  } catch {
    // Not JSON: gh's own words on stderr instead.
  }

  return {
    status: status ? Number(status) : null,
    message: message || stderr.trim().split(/\r?\n/).at(-1) || '',
  };
}

/** The window's runs query, checked: a page, an optional workflow id, a known status. */
export function validRunsQuery(raw: unknown): RunsQuery {
  const query = record(raw);
  const page = query['page'] ?? 1;

  if (!isPositiveId(page) || page > 1000) {
    throw new Error('Not a page');
  }

  const workflowId = query['workflowId'];

  if (workflowId !== undefined && !isPositiveId(workflowId)) {
    throw new Error('Not a workflow');
  }

  const status = query['status'];

  if (status !== undefined && !(RunStatusFilters as readonly unknown[]).includes(status)) {
    throw new Error('Not a status');
  }

  return {
    page,
    ...(workflowId !== undefined ? { workflowId } : {}),
    ...(status !== undefined ? { status: status as RunStatusFilter } : {}),
  };
}

/** The window's run ids, checked: a non-empty list of positive ids, at most a batch, deduplicated. */
export function validRunIds(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MaxDeleteBatch || !raw.every(isPositiveId)) {
    throw new Error('Not a list of run ids');
  }

  return [...new Set(raw)];
}

/**
 * Which request's answer is still wanted (2026-10-15). Each load takes a ticket; a later
 * load, or `invalidate` (the account changed), makes every earlier ticket stale, and a
 * stale answer is dropped rather than drawn. Without it a list asked for as jtully-svg,
 * answering after the switch to tulde23, would overwrite tulde23's.
 */
export interface Latest {
  begin(): number;
  isCurrent(ticket: number): boolean;
  invalidate(): void;
}

export function createLatest(): Latest {
  let current = 0;

  return {
    begin: () => ++current,
    isCurrent: (ticket) => ticket === current,
    invalidate: () => {
      current += 1;
    },
  };
}

/**
 * Shift-click selection: every selectable id between the last clicked and this one, in
 * the order shown, added to (or removed from) the selection along with this one.
 */
export function selectRange(
  order: readonly number[],
  selectable: ReadonlySet<number>,
  selected: ReadonlySet<number>,
  anchor: number | null,
  clicked: number,
  on: boolean,
): Set<number> {
  const next = new Set(selected);
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(clicked);
  const span = from < 0 || to < 0 ? [clicked] : order.slice(Math.min(from, to), Math.max(from, to) + 1);

  for (const id of span) {
    if (selectable.has(id)) {
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
    }
  }

  return next;
}
