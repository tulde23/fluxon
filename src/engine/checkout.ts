/**
 * A project's checkout on this PC: which branch it is on, and putting it on its default branch
 * (2026-11-25), or any other branch (2026-12-11), for the checkout panel.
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
 * git's words when another fetch in the same checkout moved a ref under this one (2026-12-11:
 * the picker's fetch beside the code strip's, `cannot lock ref 'refs/remotes/origin/main': is
 * at … but expected …`). Nothing is wrong; the other fetch got there first.
 */
export const isRefRace = (stderr: string): boolean => /cannot lock ref|unable to update local ref|\.lock': File exists/i.test(stderr);

/** `git fetch origin …`, tried once more, a moment later, when it lost a race with another fetch. */
async function fetchOrigin(root: string, args: readonly string[]) {
  const first = await git(root, ['fetch', '--quiet', ...args], 120_000);

  if (first.code === 0 || !isRefRace(first.stderr)) {
    return first;
  }

  await new Promise((resolve) => setTimeout(resolve, 750));

  return git(root, ['fetch', '--quiet', ...args], 120_000);
}

/** A branch the picker offers: a local one, or origin's that has no local branch yet. */
export interface BranchChoice {
  readonly name: string;
  readonly where: 'local' | 'remote';

  /** The newest commit's date, ISO. */
  readonly date: string;
}

export interface BranchList {
  readonly branches: readonly BranchChoice[];

  /** The branch checked out (null when HEAD is detached), and the one Switch to main goes to. */
  readonly current: string | null;
  readonly defaultBranch: string;

  /** Why the fetch first failed, when it did: the list is then as of the last fetch. */
  readonly fetchError?: string;
}

/**
 * `git for-each-ref` lines (`refname<TAB>date`) into the picker's list: local branches, then
 * origin's that have no local branch of the same name, each newest first. `origin/HEAD` is a
 * pointer, not a branch.
 */
export function parseBranchRefs(out: string): readonly BranchChoice[] {
  const local: BranchChoice[] = [];
  const remote: BranchChoice[] = [];

  for (const line of out.split(/\r?\n/)) {
    const [ref, date = ''] = line.split('\t');

    if (ref?.startsWith('refs/heads/')) {
      local.push({ name: ref.slice('refs/heads/'.length), where: 'local', date });
    } else if (ref?.startsWith('refs/remotes/origin/') && ref !== 'refs/remotes/origin/HEAD') {
      remote.push({ name: ref.slice('refs/remotes/origin/'.length), where: 'remote', date });
    }
  }

  const named = new Set(local.map((branch) => branch.name));
  const newest = (a: BranchChoice, b: BranchChoice) => b.date.localeCompare(a.date);

  return [...local.sort(newest), ...remote.filter((branch) => !named.has(branch.name)).sort(newest)];
}

/**
 * The branches this checkout can switch to, after fetching origin (pruning branches deleted
 * there), so one pushed from elsewhere is offered. A failed fetch still lists what is known.
 */
export async function listBranches(root: string): Promise<BranchList> {
  const fetched = await fetchOrigin(root, ['--prune', 'origin']);
  const refs = await git(root, ['for-each-ref', '--format=%(refname)%09%(committerdate:iso-strict)', 'refs/heads', 'refs/remotes/origin']);

  if (refs.code !== 0) {
    throw new Error(reason(refs, 'git could not list the branches'));
  }

  const state = await checkoutState(root);

  return {
    branches: parseBranchRefs(text(refs)),
    current: state?.branch ?? null,
    defaultBranch: state?.defaultBranch ?? 'main',
    ...(fetched.code === 0 ? {} : { fetchError: reason(fetched, 'git fetch origin failed') }),
  };
}

/** Puts the checkout on its default branch, up to date (switchTo). */
export async function switchToDefault(root: string, busy: string | undefined): Promise<SwitchReport> {
  const state = await checkoutState(root);

  return switchTo(root, state?.defaultBranch ?? 'main', busy);
}

/**
 * Puts the checkout on `to`, up to date with origin's when origin has it. `busy` is the
 * caller's: a build running in this folder, which a switch would pull the files out from
 * under. `to` must be a branch `listBranches` offers (checked again here, so a name from the
 * window can never be an option or a commit), and a remote one becomes a local branch
 * tracking it.
 */
export async function switchTo(root: string, to: string, busy: string | undefined): Promise<SwitchReport> {
  const state = await checkoutState(root);

  if (!state) {
    return { outcome: 'failed', from: null, to, detail: 'Not a git checkout, or git could not read it.' };
  }

  if (busy) {
    return { outcome: 'busy', from: state.branch, to, detail: busy };
  }

  if (state.changed > 0) {
    return { outcome: 'dirty', from: state.branch, to, detail: String(state.changed) };
  }

  const known = await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${to}`, `refs/remotes/origin/${to}`]);
  const refs = new Set(text(known).split(/\r?\n/).filter(Boolean));
  const onOrigin = refs.has(`refs/remotes/origin/${to}`);

  if (to.startsWith('-') || (!refs.has(`refs/heads/${to}`) && !onOrigin)) {
    return { outcome: 'failed', from: state.branch, to, detail: `There's no branch called ${to} here or on origin.` };
  }

  if (onOrigin) {
    const fetched = await fetchOrigin(root, ['origin', to]);

    if (fetched.code !== 0) {
      return { outcome: 'failed', from: state.branch, to, detail: reason(fetched, `git fetch origin ${to} failed`) };
    }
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

  // A branch only this PC has: nothing to bring it up to date with.
  if (!onOrigin) {
    return { outcome: moving ? 'switched' : 'upToDate', from: state.branch, to };
  }

  const before = text(await git(root, ['rev-parse', 'HEAD'])).trim();
  const merged = await git(root, ['merge', '--ff-only', '--quiet', `origin/${to}`], 60_000);

  if (merged.code !== 0) {
    return { outcome: 'diverged', from: state.branch, to, detail: reason(merged, `${to} has commits of its own that origin doesn't`) };
  }

  const after = text(await git(root, ['rev-parse', 'HEAD'])).trim();

  return { outcome: moving ? 'switched' : after === before ? 'upToDate' : 'pulled', from: state.branch, to };
}
