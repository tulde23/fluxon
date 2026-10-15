/**
 * Which GitHub account the GitHub tab speaks as, and which repository: the pure half.
 * The side-effecting half (running `gh`) is gh.ts.
 *
 * Pure, so it is tested without gh: parsing what `gh auth status --json hosts` says,
 * choosing an account when none is configured, reading `owner/repo` off a remote URL,
 * and the one-entry token cache.
 */

export interface Repo {
  readonly owner: string;
  readonly name: string;
}

/**
 * The repository the tab manages when the checkout's `origin` cannot be read. One copy;
 * everything else asks `originRepo()` (gh.ts).
 */
export const DefaultRepo: Repo = { owner: 'tulde23', name: 'orbit' };

export const repoSlug = (repo: Repo): string => `${repo.owner}/${repo.name}`;

/**
 * A GitHub login: letters, digits and single hyphens, at most 39, not starting with one.
 * It becomes an argument to `gh auth token --user`, so anything else is refused rather
 * than passed: a leading `-` would be read as an option.
 */
export function isGitHubLogin(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value);
}

const isRepoPart = (value: string): boolean => /^[A-Za-z0-9._-]{1,100}$/.test(value) && value !== '.' && value !== '..';

/**
 * `owner/repo` from any remote spelling: `https://github.com/o/r(.git)`,
 * `git@github.com:o/r.git`, `ssh://git@github.com/o/r.git`, or an ssh alias such as
 * `github-personal:o/r.git` (this checkout's own origin, 2026-10-15). The last two path
 * segments, whatever the host: the alias names a key, not a site.
 */
export function parseRemote(url: string): Repo | null {
  const match = /[:/]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/.exec(url.trim());

  if (!match?.[1] || !match[2] || !isRepoPart(match[1]) || !isRepoPart(match[2])) {
    return null;
  }

  return { owner: match[1], name: match[2] };
}

export interface SignedInAccount {
  readonly login: string;

  /** gh's active account for github.com, which is not necessarily the one the tab wants. */
  readonly active: boolean;

  /** Whether gh holds a token for it that works (`state: success`). */
  readonly ok: boolean;
}

/**
 * The github.com accounts from `gh auth status --json hosts`. Chosen over the text
 * output, whose wording is for people and has changed between gh versions; the JSON is
 * documented. It never holds a token unless `--show-token` is passed, which nothing here
 * does. gh exits 1 when any account has a problem but still prints the JSON, so the
 * output is read whatever the exit code.
 */
export function parseAuthStatus(stdout: string): SignedInAccount[] {
  let raw: unknown;

  try {
    raw = JSON.parse(stdout);
  } catch {
    return [];
  }

  const hosts = (raw as { hosts?: Record<string, unknown> } | null)?.hosts;
  const entries = hosts?.['github.com'];

  if (!Array.isArray(entries)) {
    return [];
  }

  const accounts: SignedInAccount[] = [];

  for (const entry of entries as unknown[]) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const login = record['login'];

    if (typeof login === 'string' && isGitHubLogin(login) && !accounts.some((known) => known.login === login)) {
      accounts.push({ login, active: record['active'] === true, ok: record['state'] === 'success' });
    }
  }

  return accounts;
}

/** What discovery found for one account: whether it can see the repository. */
export interface AccountReach {
  readonly login: string;
  readonly sees: boolean;
}

export type AccountChoice =
  | { readonly kind: 'chosen'; readonly login: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous'; readonly logins: readonly string[] };

/**
 * The account to use when none is configured: the one signed-in account that can see
 * the repository, and only when there is exactly one. Several that can see it is a
 * question for the person (one may be a collaborator who cannot delete runs), and none
 * is a sign-in they have not done. Never "the active one": on this PC that is
 * jtully-svg, which cannot see tulde23/orbit, and guessing it is the 404 this avoids.
 */
export function chooseAccount(reach: readonly AccountReach[]): AccountChoice {
  const seeing = reach.filter((account) => account.sees);

  if (seeing.length === 1 && seeing[0]) {
    return { kind: 'chosen', login: seeing[0].login };
  }

  return seeing.length === 0 ? { kind: 'none' } : { kind: 'ambiguous', logins: seeing.map((account) => account.login) };
}

export interface TokenCache {
  /** The account's token, asked of gh once and then remembered; null when gh has none. */
  get(account: string): Promise<string | null>;

  /** Drops the remembered token: all of them, or only this account's. */
  forget(account?: string): void;
}

/**
 * Remembers one account's token, in memory only, for the life of the process.
 *
 * One entry, deliberately: asking for a different account drops the old one, so
 * switching accounts in Settings leaves nothing of the previous one behind, and the
 * next call cannot be answered with the wrong account's token. An in-flight fetch for
 * the old account that resolves after a switch lands in an entry nobody holds any more.
 * A failed or empty fetch is forgotten, so signing in to gh and pressing refresh works
 * without restarting.
 */
export function createTokenCache(fetch: (account: string) => Promise<string | null>): TokenCache {
  let entry: { readonly account: string; readonly token: Promise<string | null> } | undefined;

  return {
    get(account) {
      if (entry?.account !== account) {
        entry = { account, token: fetch(account).catch(() => null) };
      }

      const mine = entry;

      return mine.token.then((token) => {
        if (token === null && entry === mine) {
          entry = undefined;
        }

        return token;
      });
    },
    forget(account) {
      if (account === undefined || entry?.account === account) {
        entry = undefined;
      }
    },
  };
}
