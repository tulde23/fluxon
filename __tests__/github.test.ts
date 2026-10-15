import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { forgetGitHub, type GhRunner, resolveAccount } from '../src/engine/gh.ts';
import {
  chooseAccount,
  createTokenCache,
  DefaultRepo,
  isGitHubLogin,
  parseAuthStatus,
  parseRemote,
} from '../src/engine/ghAccounts.ts';
import type { RunOptions, RunResult } from '../src/engine/exec.ts';
import { saveSetting, useSettingsFile } from '../src/engine/settings.ts';
import { GitHubProblems, RunStates } from '../src/modules/github/api.ts';
import {
  checksState,
  createLatest,
  ghError,
  mergeVerdict,
  parsePull,
  parseRuns,
  selectRange,
  summariseDeletes,
  validRunIds,
  validRunsQuery,
} from '../src/modules/github/model.ts';
import { deleteRuns, type GitHubDeps, listRuns, mergePull } from '../src/modules/github/service.ts';
import { durationWords, problemWords } from '../src/modules/github/words.ts';
import github from '../locales/en-US/github.json';
import { createT } from '../src/shared/i18n.ts';

const Token = 'gho_FAKE0000000000000000000000000000000000';
const Sha = 'e3ae2a1'.padEnd(40, '0');

const result = (code: number, stdout = '', stderr = ''): RunResult => ({ code, stdout: Buffer.from(stdout), stderr });

interface Call {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>> | undefined;
}

/** A gh that records what it was asked and answers from a table keyed on "METHOD path". */
function fakeGh(answer: (method: string, path: string, args: readonly string[]) => RunResult): { gh: GhRunner; calls: Call[] } {
  const calls: Call[] = [];
  const gh: GhRunner = async (args, options: RunOptions = {}) => {
    calls.push({ args, env: options.env });

    if (args[0] !== 'api') {
      return result(0, 'gh version 2.81.0');
    }

    const method = args[args.indexOf('-X') + 1] ?? 'GET';
    const path = args.find((arg) => arg.startsWith('repos/')) ?? '';

    return answer(method, path, args);
  };

  return { gh, calls };
}

function deps(gh: GhRunner, overrides: Partial<GitHubDeps> = {}): GitHubDeps & { forgotten: (string | undefined)[] } {
  const forgotten: (string | undefined)[] = [];

  return {
    gh,
    repo: async () => DefaultRepo,
    account: async () => ({ kind: 'account', login: 'tulde23', source: 'setting' }),
    token: async () => Token,
    forget: (account) => forgotten.push(account),
    now: () => Date.parse('2026-10-15T12:00:00Z'),
    sleep: async () => undefined,
    forgotten,
    ...overrides,
  };
}

const pullJson = (extra: Record<string, unknown> = {}) => ({
  number: 470,
  title: 'Apple Watch: live location',
  draft: false,
  created_at: '2026-10-13T21:51:30Z',
  updated_at: '2026-10-13T21:51:30Z',
  html_url: 'https://github.com/tulde23/orbit/pull/470',
  head: { ref: 'feat/apple-watch-live-updates', sha: Sha },
  base: { ref: 'master' },
  user: { login: 'tulde23' },
  ...extra,
});

describe('which account and repository', () => {
  it('reads owner/repo from every remote spelling, this checkout\'s ssh alias included', () => {
    expect(parseRemote('github-personal:tulde23/orbit.git')).toEqual({ owner: 'tulde23', name: 'orbit' });
    expect(parseRemote('git@github.com:tulde23/orbit.git\n')).toEqual({ owner: 'tulde23', name: 'orbit' });
    expect(parseRemote('https://github.com/tulde23/orbit')).toEqual({ owner: 'tulde23', name: 'orbit' });
    expect(parseRemote('ssh://git@github.com/tulde23/orbit.git')).toEqual({ owner: 'tulde23', name: 'orbit' });
    expect(parseRemote('not a remote')).toBeNull();
    expect(parseRemote('host:a/..')).toBeNull();
  });

  it('accepts a GitHub login and nothing gh could read as an option', () => {
    expect(isGitHubLogin('tulde23')).toBe(true);
    expect(isGitHubLogin('jtully-svg')).toBe(true);
    expect(isGitHubLogin('-oProxy')).toBe(false);
    expect(isGitHubLogin('a b')).toBe(false);
    expect(isGitHubLogin('')).toBe(false);
  });

  it('parses the signed-in accounts from gh auth status --json hosts', () => {
    const stdout = JSON.stringify({
      hosts: {
        'github.com': [
          { state: 'success', active: true, host: 'github.com', login: 'jtully-svg', tokenSource: 'keyring' },
          { state: 'success', active: false, host: 'github.com', login: 'tulde23', tokenSource: 'keyring' },
          { state: 'error', active: false, host: 'github.com', login: 'old-one' },
        ],
        'ghe.example.com': [{ state: 'success', login: 'elsewhere' }],
      },
    });

    expect(parseAuthStatus(stdout)).toEqual([
      { login: 'jtully-svg', active: true, ok: true },
      { login: 'tulde23', active: false, ok: true },
      { login: 'old-one', active: false, ok: false },
    ]);
    expect(parseAuthStatus('')).toEqual([]);
    expect(parseAuthStatus('{"hosts":{}}')).toEqual([]);
  });

  it('chooses the one account that can see the repository, never just the active one', () => {
    expect(chooseAccount([{ login: 'jtully-svg', sees: false }, { login: 'tulde23', sees: true }])).toEqual({ kind: 'chosen', login: 'tulde23' });
    expect(chooseAccount([{ login: 'jtully-svg', sees: false }])).toEqual({ kind: 'none' });
    expect(chooseAccount([])).toEqual({ kind: 'none' });
    expect(chooseAccount([{ login: 'a', sees: true }, { login: 'b', sees: true }])).toEqual({ kind: 'ambiguous', logins: ['a', 'b'] });
  });
});

describe('the token cache', () => {
  it('asks gh once per account, and drops the old account\'s token on a switch', async () => {
    const asked: string[] = [];
    const cache = createTokenCache(async (account) => {
      asked.push(account);

      return `token-${account}`;
    });

    expect(await cache.get('jtully-svg')).toBe('token-jtully-svg');
    expect(await cache.get('jtully-svg')).toBe('token-jtully-svg');
    expect(await cache.get('tulde23')).toBe('token-tulde23');
    expect(await cache.get('jtully-svg')).toBe('token-jtully-svg');
    expect(asked).toEqual(['jtully-svg', 'tulde23', 'jtully-svg']);
  });

  it('forgets a failed fetch, so signing in to gh and refreshing works', async () => {
    let signedIn = false;
    const cache = createTokenCache(async () => (signedIn ? 'token' : null));

    expect(await cache.get('tulde23')).toBeNull();
    signedIn = true;
    expect(await cache.get('tulde23')).toBe('token');
  });

  it('does not let a fetch for the old account, answering after the switch, become the new account\'s', async () => {
    let release: (token: string) => void = () => undefined;
    const cache = createTokenCache((account) =>
      account === 'old' ? new Promise<string>((resolve) => (release = resolve)) : Promise.resolve('new-token'),
    );

    const stale = cache.get('old');

    expect(await cache.get('new')).toBe('new-token');
    release('old-token');
    expect(await stale).toBe('old-token');
    expect(await cache.get('new')).toBe('new-token');
  });

  it('forgets on request: one account, or all', async () => {
    let n = 0;
    const cache = createTokenCache(async () => `t${++n}`);

    expect(await cache.get('a')).toBe('t1');
    cache.forget('b');
    expect(await cache.get('a')).toBe('t1');
    cache.forget();
    expect(await cache.get('a')).toBe('t2');
  });
});

describe('resolving the account when none is configured', () => {
  let dir: string;
  const saved = process.env['ORB_INSIGHTS_GITHUB_ACCOUNT'];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orb-github-'));
    useSettingsFile(join(dir, 'settings.json'));
    delete process.env['ORB_INSIGHTS_GITHUB_ACCOUNT'];
    forgetGitHub();
  });

  afterEach(() => {
    useSettingsFile(undefined);
    forgetGitHub();

    if (saved !== undefined) {
      process.env['ORB_INSIGHTS_GITHUB_ACCOUNT'] = saved;
    }

    rmSync(dir, { recursive: true, force: true });
  });

  /** gh with two accounts signed in, of which only `seer` can see the repository. */
  const twoAccounts = (seer: string | null): GhRunner => async (args, options = {}) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      return result(1, JSON.stringify({ hosts: { 'github.com': [{ state: 'success', login: 'jtully-svg' }, { state: 'success', login: 'tulde23' }] } }));
    }

    if (args[0] === 'auth' && args[1] === 'token') {
      return result(0, `token-${args.at(-1)}\n`);
    }

    return options.env?.['GH_TOKEN'] === `token-${seer}` ? result(0) : result(1, '{"message":"Not Found"}', 'gh: Not Found (HTTP 404)');
  };

  it('uses the only signed-in account that can see the repository', async () => {
    expect(await resolveAccount(DefaultRepo, twoAccounts('tulde23'))).toEqual({ kind: 'account', login: 'tulde23', source: 'discovered' });
  });

  it('asks the person to sign in with one that can when none can', async () => {
    expect(await resolveAccount(DefaultRepo, twoAccounts(null))).toEqual({ kind: 'noneCanSee', accounts: ['jtully-svg', 'tulde23'] });
  });

  it('prefers the saved setting and asks gh nothing', async () => {
    saveSetting('githubAccount', 'jtully-svg');

    const never: GhRunner = async () => {
      throw new Error('gh was asked');
    };

    expect(await resolveAccount(DefaultRepo, never)).toEqual({ kind: 'account', login: 'jtully-svg', source: 'setting' });
  });

  it('says gh is missing when it cannot be started', async () => {
    const missing: GhRunner = async () => result(-1, '', 'spawn gh ENOENT');

    expect(await resolveAccount(DefaultRepo, missing)).toEqual({ kind: 'noGh' });
  });
});

describe('runs', () => {
  const now = Date.parse('2026-10-15T12:00:00Z');
  const body = {
    total_count: 254,
    workflow_runs: [
      {
        id: 38730418427,
        name: 'Admin',
        display_title: 'Merge pull request #505',
        head_branch: 'master',
        event: 'push',
        status: 'completed',
        conclusion: 'success',
        run_started_at: '2026-10-15T11:52:14Z',
        updated_at: '2026-10-15T11:54:11Z',
        html_url: 'https://github.com/tulde23/orbit/actions/runs/38730418427',
        run_number: 71,
        workflow_id: 360643112,
        head_sha: Sha,
        run_attempt: 1,
      },
      { id: 2, name: 'API', status: 'in_progress', conclusion: null, run_started_at: '2026-10-15T11:59:00Z', html_url: 'https://evil.example/x' },
      { id: 3, status: 'completed', conclusion: 'brand_new_conclusion' },
      { id: -4, status: 'completed' },
    ],
  };

  it('reads GitHub\'s runs into rows, deletable only once completed', () => {
    const { runs, total } = parseRuns(body, now);

    expect(total).toBe(254);
    expect(runs.map((run) => [run.id, run.state, run.deletable])).toEqual([
      [38730418427, 'success', true],
      [2, 'in_progress', false],
      [3, 'other', true],
    ]);
    expect(runs[0]?.durationS).toBe(117);
    expect(runs[1]?.durationS).toBe(60);
    expect(runs[1]?.url).toBeNull();
  });

  it('words a duration', () => {
    const t = createT(github);

    expect(durationWords(t, 42)).toBe('42s');
    expect(durationWords(t, 117)).toBe('1m 57s');
    expect(durationWords(t, 7500)).toBe('2h 5m');
  });

  it('checks the window\'s query and run ids', () => {
    expect(validRunsQuery({ page: 2, status: 'failure', workflowId: 9 })).toEqual({ page: 2, status: 'failure', workflowId: 9 });
    expect(() => validRunsQuery({ page: 0 })).toThrow();
    expect(() => validRunsQuery({ page: 1, status: 'drop table' })).toThrow();
    expect(() => validRunsQuery({ page: 1, workflowId: '9' })).toThrow();
    expect(validRunIds([5, 5, 6])).toEqual([5, 6]);
    expect(() => validRunIds([])).toThrow();
    expect(() => validRunIds([1.5])).toThrow();
    expect(() => validRunIds(['1'])).toThrow();
    expect(() => validRunIds(Array.from({ length: 101 }, (_, i) => i + 1))).toThrow();
  });

  it('selects a range with shift, skipping what cannot be deleted', () => {
    const order = [10, 11, 12, 13, 14];
    const selectable = new Set([10, 12, 13, 14]);

    expect([...selectRange(order, selectable, new Set(), 10, 13, true)].sort()).toEqual([10, 12, 13]);
    expect([...selectRange(order, selectable, new Set([10, 12, 13]), 14, 12, false)].sort()).toEqual([10]);
    expect([...selectRange(order, selectable, new Set(), null, 14, true)]).toEqual([14]);
  });

  it('summarises a batch, failures with GitHub\'s words', () => {
    expect(summariseDeletes([{ id: 1, ok: true }, { id: 2, ok: false, detail: 'Cannot delete' }, { id: 3, ok: true }])).toEqual({
      deleted: [1, 3],
      failed: [{ id: 2, detail: 'Cannot delete' }],
    });
  });

  it('reads gh\'s error: GitHub\'s message and the status', () => {
    expect(ghError('{"message":"Not Found","status":"404"}', 'gh: Not Found (HTTP 404)')).toEqual({ status: 404, message: 'Not Found' });
    expect(ghError('{"message":"Validation Failed","errors":[{"message":"bad sha"}]}', 'gh: (HTTP 422)')).toEqual({ status: 422, message: 'Validation Failed: bad sha' });
    expect(ghError('', 'error connecting to api.github.com')).toEqual({ status: null, message: 'error connecting to api.github.com' });
  });

  it('deletes each run as the account, with the token in the environment and never an argument', async () => {
    const { gh, calls } = fakeGh((_method, path) =>
      path.endsWith('/2') ? result(1, '{"message":"Cannot delete a running workflow run"}', 'gh: Conflict (HTTP 409)') : result(0, ''),
    );
    const answer = await deleteRuns([1, 2, 3], deps(gh));

    expect(answer).toEqual({
      ok: true,
      who: { account: 'tulde23', source: 'setting', repo: 'tulde23/orbit' },
      value: { deleted: [1, 3], failed: [{ id: 2, detail: 'Cannot delete a running workflow run' }] },
    });

    const deletes = calls.filter((call) => call.args.includes('DELETE'));

    expect(deletes.map((call) => call.args.find((arg) => arg.startsWith('repos/')))).toEqual([
      'repos/tulde23/orbit/actions/runs/1',
      'repos/tulde23/orbit/actions/runs/2',
      'repos/tulde23/orbit/actions/runs/3',
    ]);

    for (const call of calls) {
      expect(call.args.join(' ')).not.toContain(Token);
      expect(call.env?.['GH_TOKEN']).toBe(Token);
    }
  });

  it('says plainly when the account cannot see the repository, and forgets a refused token', async () => {
    const notFound = fakeGh(() => result(1, '{"message":"Not Found"}', 'gh: Not Found (HTTP 404)'));
    const answer = await listRuns({ page: 1 }, deps(notFound.gh));

    expect(answer).toMatchObject({ ok: false, problem: 'noAccess', account: 'tulde23', repo: 'tulde23/orbit', detail: 'Not Found' });

    const refused = fakeGh(() => result(1, '{"message":"Bad credentials"}', 'gh: Bad credentials (HTTP 401)'));
    const d = deps(refused.gh);

    expect(await listRuns({ page: 1 }, d)).toMatchObject({ ok: false, problem: 'unauthorized' });
    expect(d.forgotten).toEqual(['tulde23']);
  });

  it('says the account is not signed in when gh has no token for it', async () => {
    const { gh } = fakeGh(() => result(0, '{}'));

    expect(await listRuns({ page: 1 }, deps(gh, { token: async () => null }))).toMatchObject({ ok: false, problem: 'notSignedIn', account: 'tulde23' });
  });
});

describe('pull requests', () => {
  it('decides whether Merge is offered', () => {
    expect(mergeVerdict(true, true, 'clean')).toBe('draft');
    expect(mergeVerdict(false, null, 'unknown')).toBe('checking');
    expect(mergeVerdict(false, false, 'dirty')).toBe('conflicts');
    expect(mergeVerdict(false, true, 'blocked')).toBe('blocked');
    expect(mergeVerdict(false, true, 'clean')).toBe('ready');
    expect(mergeVerdict(false, true, 'behind')).toBe('ready');
    expect(mergeVerdict(false, true, 'unstable')).toBe('ready');
  });

  it('reads checks and statuses together', () => {
    const runs = (...list: [string, string | null][]) => ({ check_runs: list.map(([status, conclusion]) => ({ status, conclusion })) });

    expect(checksState(runs(['completed', 'success'], ['completed', 'skipped']), { state: 'pending', total_count: 0 })).toBe('passing');
    expect(checksState(runs(['completed', 'success'], ['in_progress', null]), null)).toBe('pending');
    expect(checksState(runs(['completed', 'failure']), null)).toBe('failing');
    expect(checksState(runs(), { state: 'failure', total_count: 1 })).toBe('failing');
    expect(checksState({ check_runs: [] }, { state: 'pending', total_count: 0 })).toBe('none');
  });

  it('reads a pull request with its detail', () => {
    const pull = parsePull(pullJson(), { mergeable: true, mergeable_state: 'clean' }, 'passing');

    expect(pull).toMatchObject({ number: 470, head: 'feat/apple-watch-live-updates', base: 'master', author: 'tulde23', verdict: 'ready', checks: 'passing', sha: Sha });
    expect(parsePull({ number: 1, head: { sha: 'short' } })).toBeNull();
  });

  it('refuses a draft without asking GitHub to merge it', async () => {
    const { gh, calls } = fakeGh(() => result(0, JSON.stringify(pullJson({ draft: true, mergeable: true, mergeable_state: 'draft' }))));
    const answer = await mergePull(470, Sha, deps(gh));

    expect(answer).toMatchObject({ ok: true, value: { merged: false, verdict: 'draft' } });
    expect(calls.some((call) => call.args.includes('PUT'))).toBe(false);
  });

  it('merges a ready one with a merge commit, pinned to the head shown', async () => {
    const { gh, calls } = fakeGh((method) =>
      method === 'PUT' ? result(0, '{"merged":true,"message":"Pull Request successfully merged"}') : result(0, JSON.stringify(pullJson({ mergeable: true, mergeable_state: 'clean' }))),
    );

    expect(await mergePull(470, Sha, deps(gh))).toMatchObject({ ok: true, value: { merged: true } });

    const put = calls.find((call) => call.args.includes('PUT'));

    expect(put?.args).toEqual(['api', '-X', 'PUT', 'repos/tulde23/orbit/pulls/470/merge', '-f', 'merge_method=merge', '-f', `sha=${Sha}`]);
    expect(put?.args.some((arg) => arg.includes('delete'))).toBe(false);
  });

  it('reads mergeability again once while GitHub is still working it out', async () => {
    let reads = 0;
    let slept = 0;
    const { gh } = fakeGh((method) => {
      if (method === 'PUT') {
        return result(0, '{"merged":true}');
      }

      reads += 1;

      return result(0, JSON.stringify(pullJson(reads === 1 ? { mergeable: null, mergeable_state: 'unknown' } : { mergeable: true, mergeable_state: 'clean' })));
    });

    expect(await mergePull(470, Sha, deps(gh, { sleep: async () => void (slept += 1) }))).toMatchObject({ value: { merged: true } });
    expect([reads, slept]).toEqual([2, 1]);
  });

  it('shows GitHub\'s words when it declines the merge', async () => {
    const { gh } = fakeGh((method) =>
      method === 'PUT'
        ? result(1, '{"message":"Head branch was modified. Review and try the merge again."}', 'gh: Conflict (HTTP 409)')
        : result(0, JSON.stringify(pullJson({ mergeable: true, mergeable_state: 'clean' }))),
    );

    expect(await mergePull(470, Sha, deps(gh))).toMatchObject({
      ok: true,
      value: { merged: false, detail: 'Head branch was modified. Review and try the merge again.' },
    });
  });
});

describe('stale answers', () => {
  it('keeps only the latest request, and none from before an account switch', () => {
    const latest = createLatest();
    const first = latest.begin();
    const second = latest.begin();

    expect(latest.isCurrent(first)).toBe(false);
    expect(latest.isCurrent(second)).toBe(true);

    latest.invalidate();
    expect(latest.isCurrent(second)).toBe(false);
    expect(latest.isCurrent(latest.begin())).toBe(true);
  });
});

describe('github.json', () => {
  const t = createT(github);

  it('words every problem, with what to run', () => {
    for (const problem of GitHubProblems) {
      const words = problemWords(t, { ok: false, problem, repo: 'tulde23/orbit', account: 'tulde23', accounts: ['a', 'b'], detail: 'Not Found' });

      expect(words.length).toBeGreaterThan(0);
      expect(words).not.toContain('{{');
    }
  });

  it('names every run state', () => {
    expect(Object.keys(github.runs.states).sort()).toEqual([...RunStates].sort());
  });
});
