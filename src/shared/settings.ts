/**
 * The things fluxon has to be told where to find, as data: which they are,
 * where an effective value came from, and what a safe value looks like.
 *
 * Here rather than in the settings module's api.ts because the engine reads them too
 * (repo.ts, sdk.ts, exec.ts), and the engine must not reach into a module. Pure: the
 * window imports it, and so does the CLI under type stripping.
 */

/** Every setting, in the order the page and `fluxon settings` list them. */
export const SettingKeys = ['repo', 'androidSdk', 'macHost', 'macRepo', 'githubAccount'] as const;

/**
 * What a project may set for itself (engine/projects.ts), over the app's own: its
 * checkout on the Mac and its GitHub account. Its checkout here is the project itself.
 */
export const ProjectSettingKeys = ['macRepo', 'githubAccount'] as const;

export type ProjectSettingKey = (typeof ProjectSettingKeys)[number];

/** Whom a save is for: this window's project, or the app (the settings file). */
export type SettingScope = 'project' | 'app';

export type SettingKey = (typeof SettingKeys)[number];

/** The two that are folders on this PC, and so can be browsed for and checked on disk. */
export const LocalFolderKeys: readonly SettingKey[] = ['repo', 'androidSdk'];

/**
 * Where an effective value came from. The environment wins over a saved setting, which
 * wins over the built-in default or discovery: an environment variable is set for one
 * shell or one session on purpose, and saving a setting must not quietly undo that.
 */
export type SettingSource = 'project' | 'env' | 'setting' | 'default';

/** What became of a saved value: used, beaten by the environment, or refused as invalid. */
export type SavedStatus = 'inEffect' | 'overridden' | 'invalid';

export interface SettingState {
  readonly key: SettingKey;

  /** What the engine uses. Null only when nothing was found (no repository, no SDK). */
  readonly value: string | null;
  readonly source: SettingSource;

  /** The variable it came from, when `source` is `env`. */
  readonly envName?: string;

  /** The saved value, shown whether or not it is in effect. */
  readonly saved?: string;
  readonly savedStatus?: SavedStatus;

  /**
   * A variable that is set but holds nothing usable, so it was passed over. Shown,
   * because a variable that silently does nothing is the confusing case.
   */
  readonly ignoredEnv?: string;
}

/** Why a value was refused or accepted. Each has words in settings.json. */
export type SettingCheckStatus = 'ok' | 'empty' | 'notAbsolute' | 'notFound' | 'unsafe' | 'unreachable';

export interface SettingCheck {
  readonly key: SettingKey;
  readonly status: SettingCheckStatus;

  /** The value that was checked, and for `unreachable` the last line ssh printed. */
  readonly value?: string;
  readonly detail?: string;
}

/** The ssh host alias from ~/.ssh/config (root CLAUDE.md, "Reaching the machines"). */
export const DefaultMacHost = 'mac';

/** Where the repository is on the Mac. The one copy: builds, devices and doctor read it through `macRepo()`. */
export const DefaultMacRepo = '~/development/orbit';

/** The variables each setting has always honoured, in the order they are read. */
export const SettingEnv: Record<SettingKey, readonly string[]> = {
  repo: [],
  androidSdk: ['ANDROID_HOME', 'ANDROID_SDK_ROOT'],
  macHost: ['FLUXON_MAC_HOST', 'ORB_INSIGHTS_MAC_HOST'],
  macRepo: [],
  githubAccount: ['FLUXON_GITHUB_ACCOUNT', 'ORB_INSIGHTS_GITHUB_ACCOUNT'],
};

/** The file whose presence proves a folder is what it claims, relative to that folder. */
export const RepoMarker = ['client', 'app.json'] as const;

/**
 * An ssh host or alias, optionally with a user: `mac`, `me@studio.local`. The shape of
 * `isSafeName` (engine/parse.ts) plus `@`, and never a leading `-`, which ssh would read
 * as an option: `-oProxyCommand=…` is a command, not a host.
 */
export function isSafeHost(value: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,119}$/.test(value);
}

/**
 * A path on the Mac, absolute or under `~/`, in letters, digits and `. _ -` only.
 *
 * It is interpolated into remote shell lines unquoted (`cd ~/development/orbit`), and
 * deliberately so: quoting it would stop `~` expanding. So rather than quote, anything
 * that would need quoting is refused. A folder with a space in its name is renamed or
 * symlinked on the Mac, not escaped here.
 */
export function isSafeMacPath(value: string): boolean {
  return /^(~|)(\/[A-Za-z0-9._-]+)+$/.test(value) && value.length <= 200 && !/(^|\/)\.\.(\/|$)/.test(value);
}

/** A Mac path as stored: trimmed, with no trailing slash. */
export const normaliseMacPath = (value: string): string => value.trim().replace(/\/+$/, '');
