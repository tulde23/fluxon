/**
 * A project's checkout on this PC: which branch it is on, and putting it back on its
 * default branch (2026-11-25), for the project switcher.
 *
 * Several agents and people can share one checkout, and a build builds whatever branch is
 * checked out, so the switcher shows each project's branch, what is uncommitted, and what
 * there is to push or pull. Read from local state only (`git status --porcelain=v2
 * --branch`, no fetch), so opening the switcher never waits on the network.
 *
 * Switching is careful in the same way pull.ts is: it never discards anything and never
 * writes history. It refuses with uncommitted changes to tracked files (untracked files
 * are carried across by git, or git refuses and says which), then fetches, switches to
 * the default branch (`origin/HEAD`, else main, else master) and fast-forwards it. The
 * branch being left keeps its commits. A local default branch with commits of its own
 * is left as it is and said so, never merged or reset.
 */
import { run, text } from './exec.ts';

export interface CheckoutState {
  /** The branch checked out, or null when HEAD is detached. */
  readonly branch: string | null;
  readonly upstream: string | null;

  /** Commits to push and to pull against the upstream, as of the last fetch. */
  readonly ahead: number;
  readonly behind: number;

  /** Tracked files changed (staged or not, or unmerged) and untracked files. */
  readonly changed: number;
  readonly untracked: number;

  /** The branch "Switch to" goes to. */
  readonly defaultBranch: string;
}

export type SwitchOutcome = 'switched' | 'pulled' | 'upToDate' | 'dirty' | 'busy' | 'diverged' | 'failed';

export interface SwitchReport {
  readonly outcome: SwitchOutcome;
  readonly from: string | null;
  readonly to: string;

  /** git's own words when it refused, or what is in the way. */
  readonly detail?: string;
}

/** `git status --porcelain=v2 --branch`: the branch headers, then one line per path. */
export function parseStatusV2(out: string): Omit<CheckoutState, 'defaultBranch'> {
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let changed = 0;
  let untracked = 0;

  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();

      branch = head === '(detached)' ? null : head;
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length).trim();
    } else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(line);

      ahead = Number(match?.[1] ?? 0);
      behind = Number(match?.[2] ?? 0);
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      changed++;
    } else if (line.startsWith('? ')) {
      untracked++;
    }
  }

  return { branch, upstream, ahead, behind, changed, untracked };
}

/** The default branch's name from `origin/HEAD` (`origin/main` → `main`). */
export const defaultFromOriginHead = (out: string): string | null => {
  const name = out.trim();

  return name.startsWith('origin/') && name.length > 'origin/'.length ? name.slice('origin/'.length) : null;
};

const git = (root: string, args: readonly string[], timeoutMs = 20_000) => run('git', ['-C', root, ...args], { timeoutMs });

async function defaultBranch(root: string): Promise<string> {
  const head = await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const named = head.code === 0 ? defaultFromOriginHead(text(head)) : null;

  if (named) {
    return named;
  }

  for (const candidate of ['main', 'master']) {
    if ((await git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`])).code === 0) {
      return candidate;
    }
  }

  return 'main';
}

/** The checkout's state, or null when the folder isn't a git checkout (or git isn't there). */
export async function checkoutState(root: string): Promise<CheckoutState | null> {
  const status = await git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal']);

  if (status.code !== 0) {
    return null;
  }

  return { ...parseStatusV2(text(status)), defaultBranch: await defaultBranch(root) };
}

const reason = (result: { stderr: string }, fallback: string) => result.stderr.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? fallback;

/**
 * Puts the checkout on its default branch, up to date. `busy` is the caller's: a build
 * running in this folder, which a switch would pull the files out from under.
 */
export async function switchToDefault(root: string, busy: string | undefined): Promise<SwitchReport> {
  const state = await checkoutState(root);
  const to = state?.defaultBranch ?? 'main';

  if (!state) {
    return { outcome: 'failed', from: null, to, detail: 'Not a git checkout, or git could not read it.' };
  }

  if (busy) {
    return { outcome: 'busy', from: state.branch, to, detail: busy };
  }

  if (state.changed > 0) {
    return { outcome: 'dirty', from: state.branch, to, detail: String(state.changed) };
  }

  const fetched = await git(root, ['fetch', '--quiet', 'origin', to], 120_000);

  if (fetched.code !== 0) {
    return { outcome: 'failed', from: state.branch, to, detail: reason(fetched, `git fetch origin ${to} failed`) };
  }

  const moving = state.branch !== to;

  if (moving) {
    // `git switch` makes a local branch tracking origin's when there's none yet. It
    // refuses, and says why, when the branch is checked out in another worktree or an
    // untracked file would be overwritten.
    const switched = await git(root, ['switch', '--quiet', to], 60_000);

    if (switched.code !== 0) {
      return { outcome: 'failed', from: state.branch, to, detail: reason(switched, `git switch ${to} failed`) };
    }
  }

  const before = text(await git(root, ['rev-parse', 'HEAD'])).trim();
  const merged = await git(root, ['merge', '--ff-only', '--quiet', `origin/${to}`], 60_000);

  if (merged.code !== 0) {
    return { outcome: 'diverged', from: state.branch, to, detail: reason(merged, `${to} has commits of its own that origin doesn't`) };
  }

  const after = text(await git(root, ['rev-parse', 'HEAD'])).trim();

  return { outcome: moving ? 'switched' : after === before ? 'upToDate' : 'pulled', from: state.branch, to };
}
