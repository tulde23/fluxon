/**
 * Pulling a machine's checkout from origin, for the code bar's Pull button (2026-11-20).
 *
 * Fast-forward only, never a merge commit and never a rebase: a build tool should not
 * write history on anybody's behalf. What it does instead, by case:
 *
 * - behind, nothing local in the way: fast-forwards;
 * - behind, with uncommitted changes to files the incoming commits also change: stops and
 *   names those files (`blockers`), so the window can offer to discard exactly those and
 *   fast-forward. Other uncommitted work is left alone, and git itself carries it across;
 * - ahead and behind (diverged): stops, and says whether merging would conflict and in
 *   which files (`git merge-tree`, which touches neither the tree nor the index);
 * - ahead only, up to date, no upstream, detached: says so.
 *
 * The same git commands run on either machine through `GitRunner`: `git -C` on this PC,
 * `cd <repo> && git …` over ssh on the Mac, every argument single-quoted there.
 *
 * The parsing is pure and exported for the tests.
 */
import type { MachineId } from '../../shared/types.ts';

export type PullOutcome = 'upToDate' | 'fastForwarded' | 'ahead' | 'diverged' | 'blocked' | 'noUpstream' | 'detached' | 'unreachable' | 'failed';

export interface PullReport {
  readonly machine: MachineId;
  readonly outcome: PullOutcome;
  readonly branch?: string;
  readonly ahead?: number;
  readonly behind?: number;

  /** Diverged: the files a merge would conflict in. Empty means it would merge cleanly. */
  readonly conflicts?: readonly string[];

  /** Blocked: uncommitted changes the incoming commits would overwrite. */
  readonly blockers?: readonly string[];
  readonly detail?: string;
}

export interface GitResult {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

export type GitRunner = (args: readonly string[]) => Promise<GitResult>;

/** One uncommitted path from `git status --porcelain -z`, and how it is uncommitted. */
export interface DirtyPath {
  readonly path: string;
  readonly untracked: boolean;

  /** Added to the index and not in HEAD, so restoring from HEAD cannot undo it. */
  readonly added: boolean;
}

/**
 * `git status --porcelain -z`: `XY path\0`, and for a rename or copy the original path
 * follows as its own entry. Both paths count as changed.
 */
export function parseStatusZ(out: string): DirtyPath[] {
  const entries = out.split('\0');
  const paths: DirtyPath[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? '';

    if (entry.length < 4) {
      continue;
    }

    const x = entry[0];
    const y = entry[1];

    paths.push({ path: entry.slice(3), untracked: x === '?' && y === '?', added: x === 'A' });

    if (x === 'R' || x === 'C') {
      const original = entries[i + 1];

      i += 1;

      if (original) {
        paths.push({ path: original, untracked: false, added: false });
      }
    }
  }

  return paths;
}

/** `git rev-list --left-right --count HEAD...@{u}`: "<ahead>\t<behind>". */
export function parseAheadBehind(out: string): { ahead: number; behind: number } | null {
  const match = /^(\d+)\s+(\d+)/.exec(out.trim());

  return match ? { ahead: Number(match[1]), behind: Number(match[2]) } : null;
}

/**
 * `git merge-tree --write-tree --name-only --no-messages HEAD @{u}`: the merged tree's id
 * on the first line, then one conflicted path per line. Exit 1 means conflicts.
 */
export function parseMergeTree(out: string): string[] {
  return [...new Set(out.split('\n').slice(1).map((line) => line.trim()).filter(Boolean))];
}

/** The uncommitted paths the incoming commits also change: what a fast-forward would refuse. */
export function blockingPaths(dirty: readonly DirtyPath[], incoming: readonly string[]): DirtyPath[] {
  const changed = new Set(incoming);

  return dirty.filter((entry) => changed.has(entry.path));
}

const lines = (out: string) => out.split('\n').map((line) => line.trim()).filter(Boolean);

/** Where the checkout stands against its upstream, after a fetch. Nothing in the tree moves. */
export async function inspect(machine: MachineId, git: GitRunner): Promise<PullReport & { dirty?: DirtyPath[]; blocking?: DirtyPath[] }> {
  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD']);

  if (head.code !== 0) {
    return { machine, outcome: 'unreachable', detail: head.err.trim() || 'Could not read the repository' };
  }

  const branch = head.out.trim();

  if (branch === 'HEAD') {
    return { machine, outcome: 'detached' };
  }

  if ((await git(['rev-parse', '--abbrev-ref', '@{u}'])).code !== 0) {
    return { machine, outcome: 'noUpstream', branch };
  }

  const fetched = await git(['fetch', '--quiet', 'origin']);

  if (fetched.code !== 0) {
    return { machine, outcome: 'failed', branch, detail: fetched.err.trim() || 'git fetch failed' };
  }

  const counts = parseAheadBehind((await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).out);

  if (!counts) {
    return { machine, outcome: 'failed', branch, detail: 'Could not compare with the upstream' };
  }

  const { ahead, behind } = counts;

  if (behind === 0) {
    return { machine, outcome: ahead > 0 ? 'ahead' : 'upToDate', branch, ahead, behind };
  }

  if (ahead > 0) {
    const merged = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', '@{u}']);

    if (merged.code > 1) {
      return { machine, outcome: 'diverged', branch, ahead, behind, detail: merged.err.trim() };
    }

    return { machine, outcome: 'diverged', branch, ahead, behind, conflicts: merged.code === 1 ? parseMergeTree(merged.out) : [] };
  }

  const dirty = parseStatusZ((await git(['status', '--porcelain', '-z', '--untracked-files=all'])).out);
  const incoming = lines((await git(['diff', '--name-only', 'HEAD', '@{u}'])).out);
  const blocking = blockingPaths(dirty, incoming);

  return { machine, outcome: blocking.length > 0 ? 'blocked' : 'upToDate', branch, ahead, behind, dirty, blocking, blockers: blocking.map((entry) => entry.path) };
}

/** Fetches and fast-forwards when nothing is in the way; otherwise says what is. */
export async function pull(machine: MachineId, git: GitRunner): Promise<PullReport> {
  const state = await inspect(machine, git);

  if (state.outcome !== 'upToDate' || !state.behind) {
    return strip(state);
  }

  const merged = await git(['merge', '--ff-only', '--quiet', '@{u}']);

  return merged.code === 0
    ? strip({ ...state, outcome: 'fastForwarded' })
    : strip({ ...state, outcome: 'failed', detail: merged.err.trim() || 'git merge --ff-only failed' });
}

/**
 * Discards the uncommitted changes in exactly `confirmed` and fast-forwards. Refused
 * unless `confirmed` is the set of blocking files as it stands now: the window can only
 * confirm what it was shown, and anything that changed since is shown again instead.
 */
export async function discardAndPull(machine: MachineId, git: GitRunner, confirmed: readonly string[]): Promise<PullReport> {
  const state = await inspect(machine, git);

  if (state.outcome !== 'blocked' || !state.blocking) {
    return strip(state);
  }

  const now = state.blocking.map((entry) => entry.path).sort();
  const asked = [...confirmed].sort();

  if (now.length !== asked.length || now.some((path, i) => path !== asked[i])) {
    return strip({ ...state, detail: 'The files in the way have changed since they were shown. Look again.' });
  }

  const untracked = state.blocking.filter((entry) => entry.untracked).map((entry) => entry.path);
  const added = state.blocking.filter((entry) => entry.added).map((entry) => entry.path);
  const tracked = state.blocking.filter((entry) => !entry.untracked && !entry.added).map((entry) => entry.path);

  const steps: (readonly string[])[] = [];

  if (added.length > 0) {
    steps.push(['rm', '--cached', '--quiet', '-f', '--', ...added]);
  }

  if (tracked.length > 0) {
    steps.push(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked]);
  }

  if (untracked.length > 0 || added.length > 0) {
    steps.push(['clean', '-f', '-q', '--', ...untracked, ...added]);
  }

  for (const step of steps) {
    const result = await git(step);

    if (result.code !== 0) {
      return strip({ ...state, outcome: 'failed', detail: result.err.trim() || `git ${step[0]} failed` });
    }
  }

  return pull(machine, git);
}

/** The report without the working lists `inspect` keeps for itself. */
function strip(state: PullReport & { dirty?: unknown; blocking?: unknown }): PullReport {
  const { dirty: _dirty, blocking: _blocking, ...report } = state;

  return report;
}
