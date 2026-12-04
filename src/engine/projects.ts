/**
 * The projects this PC has opened, and what each one sets for itself here.
 *
 * Kept beside the settings file, in `projects.json`: one record per project folder,
 * holding what differs between developers and so never goes in the project's committed
 * `fluxon.yaml` (where its checkout is on the Mac, which GitHub account to use), and
 * when it was last opened, for the recent list. A record is a project's scope
 * (projectScope.ts) when its window handles a request.
 *
 * The first time this runs, the single repository the settings file named becomes the
 * first record, with the Mac checkout and GitHub account saved beside it, so the project
 * that was open before opens the same way now.
 *
 * The Mac checkout is only ever a project's own (2026-12-04). Before, the settings file
 * held an app-wide one, defaulting to Orbit's checkout (`LegacyMacRepo`), which the settings
 * file's repository used when its record named none. Once, on the first read after that
 * change, the checkout that repository was using is written into its record, and the
 * app-wide value is taken out of the settings file (`moveAppMacCheckout`). The file says
 * it was done (`macCheckoutMoved`), so a checkout later cleared from the project stays
 * cleared.
 *
 * Node built-ins and `yaml` only: the CLI reads it too.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { isMap, isScalar, parseDocument } from 'yaml';

import { isSafeMacPath, LegacyMacRepo, normaliseMacPath, type SettingState } from '../shared/settings.ts';
import { isGitHubLogin } from './ghAccounts.ts';
import { currentProject, type ProjectScope } from './projectScope.ts';
import { repoSetting } from './repo.ts';
import { clearSetting, readSettings, settingsFile, tidyFolder } from './settings.ts';

export interface ProjectRecord {
  /** The project's folder on this PC, absolute: its key. */
  readonly root: string;

  /** Where its checkout is on the Mac. None means it has none there: there is no default. */
  readonly macRepo?: string;

  /** The `gh` account to use for it, when not the machine's. */
  readonly githubAccount?: string;
  readonly lastOpened: string;

  /** Pinned on the New tab page (2026-12-03): shown apart from Recent, and never trimmed off the list. */
  readonly pinned?: true;
}

/** A record as the recent list shows it. */
export interface ProjectSummary extends ProjectRecord {
  /** From its `fluxon.yaml`, or its folder's name. */
  readonly name: string;

  /** Whether the folder is still there and still a project. */
  readonly available: boolean;
  readonly hasProjectFile: boolean;
}

/** How many projects the recent list remembers. */
export const MaxRecent = 20;

export const projectsFile = (): string => join(dirname(settingsFile()), 'projects.json');

/** Two folders the same, as Windows compares them: without case. */
export const sameFolder = (a: string, b: string): boolean =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function valid(raw: unknown): ProjectRecord | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }

  const record = raw as Record<string, unknown>;

  if (typeof record.root !== 'string' || typeof record.lastOpened !== 'string') {
    return undefined;
  }

  return {
    root: tidyFolder(record.root),
    ...(typeof record.macRepo === 'string' && isSafeMacPath(record.macRepo) ? { macRepo: record.macRepo } : {}),
    ...(typeof record.githubAccount === 'string' && isGitHubLogin(record.githubAccount) ? { githubAccount: record.githubAccount } : {}),
    lastOpened: record.lastOpened,
    ...(record.pinned === true ? { pinned: true } : {}),
  };
}

/**
 * Replaces the file. Every write follows a `readProjects`, which has already moved the
 * app-wide Mac checkout into the records, so every file written says so.
 */
function write(records: readonly ProjectRecord[]): void {
  const file = projectsFile();
  const temp = `${file}.${process.pid}.tmp`;

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temp, `${JSON.stringify({ macCheckoutMoved: true, projects: records }, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

/**
 * The Mac checkout the settings file's repository was using before the checkout became a
 * project's own: the app-wide one when it was saved and usable, otherwise the default it
 * fell back to. Undefined when the settings name no repository, which nothing used it for.
 */
function appMacCheckout(): { readonly root: string; readonly macRepo: string } | undefined {
  const saved = readSettings();

  if (!saved.repo) {
    return undefined;
  }

  const macRepo = saved.macRepo === undefined ? undefined : normaliseMacPath(saved.macRepo);

  return { root: tidyFolder(saved.repo), macRepo: macRepo !== undefined && isSafeMacPath(macRepo) ? macRepo : LegacyMacRepo };
}

/** The settings file's one repository, as the first record: what was open before projects. */
function adopted(): ProjectRecord[] {
  const saved = readSettings();
  const app = appMacCheckout();

  if (!app) {
    return [];
  }

  return [
    {
      root: app.root,
      macRepo: app.macRepo,
      ...(saved.githubAccount && isGitHubLogin(saved.githubAccount) ? { githubAccount: saved.githubAccount } : {}),
      lastOpened: new Date().toISOString(),
    },
  ];
}

/**
 * Gives the settings file's repository the Mac checkout it was using, when its record
 * names none (2026-12-04, see the top of this file). One with its own keeps it. A
 * repository no longer on the list goes back on it, at the bottom, rather than lose the
 * checkout it was building from.
 */
export function moveAppMacCheckout(records: readonly ProjectRecord[]): ProjectRecord[] {
  const app = appMacCheckout();

  if (!app) {
    return [...records];
  }

  const existing = records.find((record) => sameFolder(record.root, app.root));

  if (!existing) {
    return [...records, { root: app.root, macRepo: app.macRepo, lastOpened: new Date(0).toISOString() }];
  }

  if (existing.macRepo !== undefined) {
    return [...records];
  }

  const { root, ...rest } = existing;

  return records.map((record) => (record === existing ? { root, macRepo: app.macRepo, ...rest } : record));
}

/** Takes the old app-wide Mac checkout out of the settings file, once its project has it. */
function dropAppMacCheckout(): void {
  if (readSettings().macRepo !== undefined) {
    clearSetting('macRepo');
  }
}

export function readProjects(): ProjectRecord[] {
  const file = projectsFile();

  if (!existsSync(file)) {
    const first = adopted();

    if (first.length > 0) {
      write(first);
      dropAppMacCheckout();
    }

    return first;
  }

  let raw: { projects?: unknown; macCheckoutMoved?: unknown };

  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw;
  } catch {
    return [];
  }

  const records = Array.isArray(raw.projects) ? raw.projects.map(valid).filter((record): record is ProjectRecord => record !== undefined) : [];

  if (raw.macCheckoutMoved === true) {
    // Moved already; only a settings file written back by an older Fluxon still has it.
    dropAppMacCheckout();

    return records;
  }

  const moved = moveAppMacCheckout(records);

  write(moved);
  dropAppMacCheckout();

  return moved;
}

export const projectRecord = (root: string): ProjectRecord | undefined => readProjects().find((record) => sameFolder(record.root, root));

/** A project's name: `name:` in its `fluxon.yaml`, or its folder's. Read leniently; `fluxon project` is the strict check. */
export function projectName(root: string): string {
  try {
    const doc = parseDocument(readFileSync(join(root, 'fluxon.yaml'), 'utf8'));
    const name: unknown = isMap(doc.contents) ? doc.contents.get('name', true) : undefined;
    const value: unknown = isScalar(name) ? name.value : undefined;

    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  } catch {
    // No file, or not readable: the folder's name will do.
  }

  return basename(root);
}

/** Newest first, with what the recent list shows. */
export function listProjects(): ProjectSummary[] {
  return readProjects()
    .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
    .map((record) => ({
      ...record,
      name: projectName(record.root),
      // Any folder that is still there: one with no fluxon.yaml opens the setup steps.
      available: isAbsolute(record.root) && existsSync(record.root),
      hasProjectFile: existsSync(join(record.root, 'fluxon.yaml')),
    }));
}

/**
 * Marks a project opened now, adding it when new. The list keeps the newest `MaxRecent`
 * that aren't pinned, and every pinned one: pinning is how a project stays however long
 * since it was opened.
 */
export function recordOpened(root: string): ProjectRecord {
  const records = readProjects();
  const existing = records.find((record) => sameFolder(record.root, root));
  const opened: ProjectRecord = { ...(existing ?? { root: tidyFolder(root) }), lastOpened: new Date().toISOString() };
  const all = [opened, ...records.filter((record) => record !== existing).sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))];
  const recent = new Set(all.filter((record) => !record.pinned).slice(0, MaxRecent));

  write(all.filter((record) => record.pinned || recent.has(record)));

  return opened;
}

/** Pins a project on the list, or unpins it. Only one the list has: a folder is opened before it is pinned. */
export function setPinned(root: string, pinned: boolean): ProjectRecord {
  const records = readProjects();
  const existing = records.find((record) => sameFolder(record.root, root));

  if (!existing) {
    throw new Error(`Not a project on the list: ${root}`);
  }

  const { pinned: _was, ...base } = existing;
  const next: ProjectRecord = pinned ? { ...base, pinned: true } : base;

  write(records.map((record) => (record === existing ? next : record)));

  return next;
}

/** Sets or clears what a project sets for itself. A value that isn't safe is refused. */
export function updateProject(root: string, change: { readonly macRepo?: string | null; readonly githubAccount?: string | null }): ProjectRecord {
  if (change.macRepo && !isSafeMacPath(change.macRepo)) {
    throw new Error(`Not a Mac path Fluxon will use: ${change.macRepo}`);
  }

  if (change.githubAccount && !isGitHubLogin(change.githubAccount)) {
    throw new Error(`Not a GitHub account name: ${change.githubAccount}`);
  }

  const records = readProjects();
  const existing = records.find((record) => sameFolder(record.root, root)) ?? { root: tidyFolder(root), lastOpened: new Date().toISOString() };
  const { macRepo, githubAccount, ...base } = existing;
  const next: ProjectRecord = {
    ...base,
    ...((change.macRepo === undefined ? macRepo : change.macRepo) ? { macRepo: (change.macRepo ?? macRepo) as string } : {}),
    ...((change.githubAccount === undefined ? githubAccount : change.githubAccount) ? { githubAccount: (change.githubAccount ?? githubAccount) as string } : {}),
  };

  write([next, ...records.filter((record) => record !== existing && !sameFolder(record.root, root))]);

  return next;
}

/** Takes a project off the recent list. Its folder is untouched. */
export function forgetProject(root: string): void {
  write(readProjects().filter((record) => !sameFolder(record.root, root)));
}

/** What a project's window runs as: its folder, and whatever it sets for itself. */
export const scopeOf = (record: ProjectRecord): ProjectScope => ({
  root: record.root,
  values: { repo: record.root, ...(record.macRepo ? { macRepo: record.macRepo } : {}), ...(record.githubAccount ? { githubAccount: record.githubAccount } : {}) },
});

/**
 * The project the work is for when nothing scoped it (a command outside every project, a
 * tab with no project): the settings file's repository, as `repoRoot()` answers.
 */
function unscopedRecord(): ProjectRecord | undefined {
  const root = repoSetting().value;

  return root ? projectRecord(root) : undefined;
}

/**
 * Where this project's checkout is on the Mac (2026-12-04): its own, from its record, or
 * none (value null). Never another project's and never a default: a checkout on the Mac
 * belongs to one project. Without a scope it is the settings file's repository's own.
 */
export function macRepoSetting(): SettingState {
  const project = currentProject();
  const own = project ? project.values.macRepo : unscopedRecord()?.macRepo;
  const value = own === undefined ? undefined : normaliseMacPath(own);

  return value !== undefined && isSafeMacPath(value) ? { key: 'macRepo', value, source: 'project' } : { key: 'macRepo', value: null, source: 'default' };
}

/**
 * Where this project's checkout is on the Mac, or undefined when it has none there (see
 * `macRepoSetting`). Safe to put into a remote shell line unquoted (`isSafeMacPath`),
 * which every caller does so that `~` expands.
 */
export const macCheckout = (): string | undefined => macRepoSetting().value ?? undefined;

/** Why a step on the Mac can't run for this project, and how to fix it. */
export const NoMacCheckout =
  'This project has no checkout on the Mac yet. Set where it is in Settings, under This project, or with "fluxon settings project set macRepo <path>" in the project folder.';

/** This project's Mac checkout for a step that needs one, or an error saying how to set it. */
export function requireMacCheckout(): string {
  const checkout = macCheckout();

  if (checkout === undefined) {
    throw new Error(NoMacCheckout);
  }

  return checkout;
}
