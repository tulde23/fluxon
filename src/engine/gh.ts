/**
 * The GitHub CLI, run from the main process (or `orb dev`), never from the window.
 *
 * orb-insights holds no GitHub credential of its own. Every call runs `gh` with
 * `GH_TOKEN` set to the configured account's token, which `gh auth token --user <login>`
 * reads out of gh's own store. More than one account is signed in to gh on this PC
 * (jtully-svg is the active one; tulde23 owns the repository), so the account is a
 * setting rather than whatever gh happens to have active (2026-10-15).
 *
 * The token is kept in memory only (`createTokenCache`), passed to gh through its
 * environment and never as an argument (an argument shows in the process table), never
 * logged, never returned to the window and never written to disk. Only the account's
 * name is saved, in Settings.
 */
import { githubAccountSetting } from './settings.ts';
import { run, type RunOptions, type RunResult, text } from './exec.ts';
import { repoRoot } from './repo.ts';
import {
  type AccountChoice,
  type AccountReach,
  chooseAccount,
  createTokenCache,
  DefaultRepo,
  parseAuthStatus,
  parseRemote,
  type Repo,
  repoSlug,
  type SignedInAccount,
} from './ghAccounts.ts';

export { githubAccountSetting } from './settings.ts';

/** Runs gh with these arguments. Injected, so the destructive paths are tested with a fake. */
export type GhRunner = (args: readonly string[], options?: RunOptions) => Promise<RunResult>;

/**
 * Blanks the variables gh would otherwise prefer over `--user`: with `GH_TOKEN` already
 * set in the environment, `gh auth token` answers with that and ignores the account
 * asked for. Go reads an empty variable as unset.
 */
const NoInheritedToken = { GH_TOKEN: '', GITHUB_TOKEN: '' } as const;

export const runGh: GhRunner = (args, options = {}) => run('gh', args, options);

/** Whether gh is installed at all: a missing executable fails to spawn (code -1, ENOENT). */
export const isMissingGh = (result: RunResult): boolean =>
  result.code === -1 && /ENOENT|not found|not recognized/i.test(result.stderr);

/** The accounts gh holds for github.com. Null when gh is not installed. */
export async function signedInAccounts(gh: GhRunner = runGh): Promise<SignedInAccount[] | null> {
  const result = await gh(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'], { env: NoInheritedToken, timeoutMs: 20_000 });

  return isMissingGh(result) ? null : parseAuthStatus(text(result));
}

/** One account's token from gh's store, or null when gh has none for it. */
export async function fetchToken(account: string, gh: GhRunner = runGh): Promise<string | null> {
  const result = await gh(['auth', 'token', '--hostname', 'github.com', '--user', account], { env: NoInheritedToken, timeoutMs: 20_000 });
  const token = text(result).trim();

  return result.code === 0 && token && !/\s/.test(token) ? token : null;
}

const tokens = createTokenCache((account) => fetchToken(account));

export const tokenFor = (account: string): Promise<string | null> => tokens.get(account);

/** Forgets the remembered token and discovery: after a 401, or when asked to look again. */
export function forgetGitHub(account?: string): void {
  tokens.forget(account);
  discovered = undefined;
}

/**
 * The repository: `owner/repo` off this checkout's `origin`, or `DefaultRepo` when that
 * cannot be read. Asked on every call, like every other setting reader.
 */
export async function originRepo(): Promise<Repo> {
  let root: string;

  try {
    root = repoRoot();
  } catch {
    return DefaultRepo;
  }

  const result = await run('git', ['-C', root, 'remote', 'get-url', 'origin'], { timeoutMs: 10_000 });

  return (result.code === 0 && parseRemote(text(result))) || DefaultRepo;
}

/** gh with the token in its environment. The token is never an argument. */
export const withToken = (gh: GhRunner, token: string): GhRunner => (args, options = {}) =>
  gh(args, { ...options, env: { ...options.env, GH_TOKEN: token, GITHUB_TOKEN: '' } });

/** Whether this token can see the repository (`GET repos/{owner}/{repo}` answers). */
export async function canSee(gh: GhRunner, token: string, repo: Repo): Promise<boolean> {
  const result = await withToken(gh, token)(['api', `repos/${repoSlug(repo)}`, '--silent'], { timeoutMs: 20_000 });

  return result.code === 0;
}

/** Discovery's answer, kept for the session so it is not three API calls per refresh. */
let discovered: { readonly repo: string; readonly choice: AccountChoice; readonly accounts: readonly string[] } | undefined;

export type AccountAnswer =
  | { readonly kind: 'account'; readonly login: string; readonly source: 'setting' | 'env' | 'discovered' }
  | { readonly kind: 'noGh' }
  | { readonly kind: 'noAccounts' }
  | { readonly kind: 'chooseAccount'; readonly accounts: readonly string[] }
  | { readonly kind: 'noneCanSee'; readonly accounts: readonly string[] };

/**
 * The account to speak as: the setting (or `ORB_INSIGHTS_GITHUB_ACCOUNT`) when there is
 * one, else the only signed-in account that can see the repository (`chooseAccount`).
 */
export async function resolveAccount(repo: Repo, gh: GhRunner = runGh): Promise<AccountAnswer> {
  const setting = githubAccountSetting();

  if (setting.value) {
    return { kind: 'account', login: setting.value, source: setting.source === 'env' ? 'env' : 'setting' };
  }

  const slug = repoSlug(repo);

  if (!discovered || discovered.repo !== slug) {
    const accounts = await signedInAccounts(gh);

    if (accounts === null) {
      return { kind: 'noGh' };
    }

    const usable = accounts.filter((account) => account.ok);
    const reach: AccountReach[] = await Promise.all(
      usable.map(async ({ login }) => {
        // Not through the cache, which holds one account: discovery asks for several at once.
        const token = await fetchToken(login, gh);

        return { login, sees: token !== null && (await canSee(gh, token, repo)) };
      }),
    );

    discovered = { repo: slug, choice: chooseAccount(reach), accounts: usable.map((account) => account.login) };
  }

  const { choice, accounts } = discovered;

  if (choice.kind === 'chosen') {
    return { kind: 'account', login: choice.login, source: 'discovered' };
  }

  if (accounts.length === 0) {
    discovered = undefined;

    return { kind: 'noAccounts' };
  }

  // Not kept: the person is about to sign in or choose, and the next refresh should see it.
  discovered = undefined;

  return choice.kind === 'ambiguous' ? { kind: 'chooseAccount', accounts: choice.logins } : { kind: 'noneCanSee', accounts };
}
