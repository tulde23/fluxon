/**
 * The GitHub tab's work: GitHub's REST API through `gh api`, as the configured account.
 *
 * Thin on purpose. What a response means is model.ts; who to speak as and the token are
 * engine/gh.ts. Everything here takes its gh and its account through `GitHubDeps`, so the
 * two calls that cannot be undone (deleting runs, merging) are tested against a fake gh
 * rather than tulde23/orbit.
 */
import {
  type AccountAnswer,
  forgetGitHub,
  type GhRunner,
  isMissingGh,
  originRepo,
  resolveAccount,
  runGh,
  tokenFor,
  withToken,
} from '../../engine/gh.ts';
import { type Repo, repoSlug } from '../../engine/ghAccounts.ts';
import { text } from '../../engine/exec.ts';
import {
  type Answer,
  type ChecksState,
  type DeleteSummary,
  type GitHubProblem,
  type MergeResult,
  type Pull,
  RunsPerPage,
  type RunsPage,
  type RunsQuery,
  type Who,
  type Workflow,
} from './api.ts';
import { checksState, ghError, hasMorePages, parsePull, parseRuns, parseWorkflows, summariseDeletes } from './model.ts';

export interface GitHubDeps {
  readonly gh: GhRunner;
  readonly repo: () => Promise<Repo>;
  readonly account: (repo: Repo) => Promise<AccountAnswer>;
  readonly token: (account: string) => Promise<string | null>;
  readonly forget: (account?: string) => void;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

export const RealDeps: GitHubDeps = {
  gh: runGh,
  repo: originRepo,
  account: (repo) => resolveAccount(repo),
  token: tokenFor,
  forget: forgetGitHub,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

type Reply = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly status: number | null; readonly message: string };

type Failure = Extract<Answer<never>, { ok: false }>;

interface Session {
  readonly who: Who;
  call(method: 'GET' | 'PUT' | 'DELETE', path: string, fields?: Readonly<Record<string, string>>): Promise<Reply>;
  fail(reply: Extract<Reply, { ok: false }>): Failure;
}

/**
 * The account, its token and the repository, or why not. Asked on every call, so a new
 * account in Settings is the next call's account; the token cache holds one account, so
 * the old one's token goes with the switch (ghAccounts.ts).
 */
async function open(deps: GitHubDeps): Promise<Session | Failure> {
  const repo = await deps.repo();
  const slug = repoSlug(repo);
  const answer = await deps.account(repo);

  if (answer.kind !== 'account') {
    return answer.kind === 'chooseAccount' || answer.kind === 'noneCanSee'
      ? { ok: false, problem: answer.kind, repo: slug, accounts: answer.accounts }
      : { ok: false, problem: answer.kind, repo: slug };
  }

  const account = answer.login;
  const token = await deps.token(account);

  if (!token) {
    const version = await deps.gh(['--version'], { timeoutMs: 10_000 });

    return { ok: false, problem: isMissingGh(version) ? 'noGh' : 'notSignedIn', repo: slug, account };
  }

  const gh = withToken(deps.gh, token);

  return {
    who: { account, source: answer.source, repo: slug },
    async call(method, path, fields = {}) {
      const args = ['api', '-X', method, `repos/${slug}/${path}`, ...Object.entries(fields).flatMap(([key, value]) => ['-f', `${key}=${value}`])];
      const result = await gh(args, { timeoutMs: 30_000 });

      if (result.code === 0) {
        const body = text(result).trim();

        try {
          return { ok: true, body: body ? (JSON.parse(body) as unknown) : null };
        } catch {
          return { ok: false, status: null, message: body.slice(0, 200) };
        }
      }

      return { ok: false, ...ghError(text(result), result.stderr) };
    },
    fail(reply) {
      // A 401 is a token gh no longer honours: forget it, so the next call asks gh again.
      if (reply.status === 401) {
        deps.forget(account);
      }

      const problem: GitHubProblem =
        reply.status === 401 ? 'unauthorized' : reply.status === 403 || reply.status === 404 ? 'noAccess' : 'failed';

      return { ok: false, problem, repo: slug, account, detail: reply.message };
    },
  };
}

const isFailure = (value: Session | Failure): value is Failure => 'ok' in value;

/** Runs `work` over `items`, at most `limit` at a time, results in the items' order. */
async function eachLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;

  const worker = async () => {
    while (next < items.length) {
      const index = next++;

      results[index] = await work(items[index] as T);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));

  return results;
}

export async function listRuns(query: RunsQuery, deps: GitHubDeps = RealDeps): Promise<Answer<RunsPage>> {
  const session = await open(deps);

  if (isFailure(session)) {
    return session;
  }

  const params = new URLSearchParams({ per_page: String(RunsPerPage), page: String(query.page) });

  if (query.status) {
    params.set('status', query.status);
  }

  const base = query.workflowId ? `actions/workflows/${query.workflowId}/runs` : 'actions/runs';
  const reply = await session.call('GET', `${base}?${params.toString()}`);

  if (!reply.ok) {
    return session.fail(reply);
  }

  const { runs, total } = parseRuns(reply.body, deps.now());

  return { ok: true, who: session.who, value: { runs, total, page: query.page, hasMore: hasMorePages(query.page, RunsPerPage, total) } };
}

export async function listWorkflows(deps: GitHubDeps = RealDeps): Promise<Answer<readonly Workflow[]>> {
  const session = await open(deps);

  if (isFailure(session)) {
    return session;
  }

  const reply = await session.call('GET', 'actions/workflows?per_page=100');

  return reply.ok ? { ok: true, who: session.who, value: parseWorkflows(reply.body) } : session.fail(reply);
}

/**
 * Deletes runs, four at a time, each on its own. One refused (still running, already
 * gone) is reported with GitHub's words and does not stop the rest. Ids are validated in
 * main before they get here (`validRunIds`).
 */
export async function deleteRuns(ids: readonly number[], deps: GitHubDeps = RealDeps): Promise<Answer<DeleteSummary>> {
  const session = await open(deps);

  if (isFailure(session)) {
    return session;
  }

  const outcomes = await eachLimited(ids, 4, async (id) => {
    const reply = await session.call('DELETE', `actions/runs/${id}`);

    return reply.ok ? { id, ok: true } : { id, ok: false, detail: reply.message };
  });

  return { ok: true, who: session.who, value: summariseDeletes(outcomes) };
}

/**
 * GitHub computes `mergeable` after it is first asked, so a null is read once more after
 * a moment; still null is shown as "checking" and Merge waits for the next refresh.
 */
const MergeableRetryMs = 1500;

async function readPull(session: Session, number: number, deps: GitHubDeps): Promise<Reply> {
  const first = await session.call('GET', `pulls/${number}`);

  if (!first.ok || typeof (first.body as { mergeable?: unknown } | null)?.mergeable === 'boolean') {
    return first;
  }

  await deps.sleep(MergeableRetryMs);

  return session.call('GET', `pulls/${number}`);
}

async function readChecks(session: Session, sha: string): Promise<ChecksState> {
  const [runs, status] = await Promise.all([
    session.call('GET', `commits/${sha}/check-runs?per_page=100`),
    session.call('GET', `commits/${sha}/status`),
  ]);

  return checksState(runs.ok ? runs.body : null, status.ok ? status.body : null);
}

export async function listPulls(deps: GitHubDeps = RealDeps): Promise<Answer<readonly Pull[]>> {
  const session = await open(deps);

  if (isFailure(session)) {
    return session;
  }

  const reply = await session.call('GET', 'pulls?state=open&per_page=100&sort=created&direction=desc');

  if (!reply.ok) {
    return session.fail(reply);
  }

  const list = Array.isArray(reply.body) ? (reply.body as unknown[]) : [];
  const pulls = await eachLimited(list, 4, async (raw) => {
    const bare = parsePull(raw);

    if (!bare) {
      return null;
    }

    const [detail, checks] = await Promise.all([readPull(session, bare.number, deps), readChecks(session, bare.sha)]);

    return parsePull(raw, detail.ok ? detail.body : raw, checks);
  });

  return { ok: true, who: session.who, value: pulls.filter((pull): pull is Pull => pull !== null) };
}

/**
 * Merges a PR with a merge commit, the way this repository's history reads ("Merge pull
 * request #N from …"). The window's word is not taken for it: the PR is read again here
 * and judged by the same `mergeVerdict`, and the merge is pinned to the head the window
 * showed (`sha`), so a push since then is refused by GitHub rather than merged unseen.
 * The branch is never deleted here.
 */
export async function mergePull(number: number, sha: string, deps: GitHubDeps = RealDeps): Promise<Answer<MergeResult>> {
  const session = await open(deps);

  if (isFailure(session)) {
    return session;
  }

  const read = await readPull(session, number, deps);

  if (!read.ok) {
    return session.fail(read);
  }

  const pull = parsePull(read.body);

  if (!pull) {
    return { ok: true, who: session.who, value: { merged: false, verdict: 'checking' } };
  }

  if (pull.verdict !== 'ready') {
    return { ok: true, who: session.who, value: { merged: false, verdict: pull.verdict } };
  }

  const merge = await session.call('PUT', `pulls/${number}/merge`, { merge_method: 'merge', sha });

  if (merge.ok) {
    return { ok: true, who: session.who, value: { merged: true } };
  }

  // 405 (not mergeable) and 409 (head moved) are GitHub declining this merge: its words.
  return merge.status === 405 || merge.status === 409 || merge.status === 422
    ? { ok: true, who: session.who, value: { merged: false, detail: merge.message } }
    : session.fail(merge);
}
