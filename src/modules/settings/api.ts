/**
 * The settings module's bridge and its data. Free of Node and React, like every api.ts.
 *
 * The window names a setting and offers a value; it never names a file or a command.
 * Main validates both before anything is saved or run (main.ts, service.ts).
 */
import type { CheckoutState, SwitchReport } from '../../engine/checkout.ts';
import type { PullOutcome } from '../builds/pull.ts';
import type { Transport } from '../../shared/module.ts';
import type { SettingCheck, SettingKey, SettingState, SettingScope } from '../../shared/settings.ts';

export type { SettingCheck, SettingCheckStatus, SettingKey, SettingSource, SettingState } from '../../shared/settings.ts';

/** Every setting's effective value and source, and where they are saved. */
export interface SettingsSnapshot {
  readonly file: string;

  /** The app's own values, as the settings file and environment make them: Settings → App. */
  readonly settings: readonly SettingState[];

  /**
   * This window's project and what it sets for itself (`ProjectSettingKeys`): each in
   * effect for it, `saved` being the project's own value, if it has one. None outside a window.
   */
  readonly project?: {
    readonly root: string;
    readonly name: string;
    readonly file: string;
    readonly settings: readonly SettingState[];
  };
}

/** What a save did: `check.status` is `ok` when it was saved, and says why when not. */
export interface SaveResult {
  readonly check: SettingCheck;
  readonly snapshot: SettingsSnapshot;
}

/**
 * Whether a newer Fluxon is on GitHub (see update.ts). `canApply` is false when this
 * copy runs from the source, which updates with git pull; `problem` says why GitHub could
 * not be asked.
 */
export interface UpdateState {
  readonly current: string;
  readonly latest: string | null;
  readonly available: boolean;
  readonly canApply: boolean;
  readonly problem?: string;
}

export const SettingsChannels = {
  list: 'settings:list',
  save: 'settings:save',
  reset: 'settings:reset',
  check: 'settings:check',
  browse: 'settings:browse',
  choices: 'settings:choices',
  version: 'settings:version',
  checkUpdate: 'settings:checkUpdate',
  applyUpdate: 'settings:applyUpdate',
  project: 'settings:project',
  projects: 'settings:projects',
  openProject: 'settings:open-project',
  chooseProject: 'settings:choose-project',
  forgetProject: 'settings:forget-project',
  projectBranches: 'settings:project-branches',
  pullProject: 'settings:pull-project',
  switchToDefault: 'settings:switch-to-default',
  newWindow: 'settings:new-window',
  keys: 'settings:keys',
  createKey: 'settings:create-key',
  importKey: 'settings:import-key',
  chooseKeyFile: 'settings:choose-key-file',
} as const;

/** What a key is for: Android signing, the Play upload key, the App Store Connect key. */
export type KeyKindId = 'signing' | 'play' | 'appStore' | 'keychain';

/** One part of a key: a file Keylo reads itself, or text; whether Keylo has it already. */
export interface KeyPartView {
  readonly id: string;
  readonly name: string;
  readonly asFile: boolean;
  readonly secret: boolean;
  readonly optional: boolean;
  readonly present: boolean;
}

/** One of the project's keys, with the apps that use it (src/project/keyStatus.ts). */
export interface ProjectKeyView {
  readonly kind: KeyKindId;
  readonly apps: readonly string[];
  readonly state: 'notSet' | 'missing' | 'misfiled' | 'inKeylo' | 'elsewhere';
  readonly where: string;
  readonly category: string;
  readonly missing: readonly string[];
  readonly misfiled: readonly string[];
  readonly target?: string;
  readonly parts: readonly KeyPartView[];
}

/**
 * Settings → Keys: whether Keylo is here, and the project's keys against it. `file` is
 * null without a fluxon.yaml; `broken`, a yaml with errors, whose keys can't be read.
 */
export interface KeysView {
  readonly keylo: { readonly ok: true; readonly version: string } | { readonly ok: false; readonly old?: string };
  readonly file: string | null;
  readonly broken: boolean;
  readonly keys: readonly ProjectKeyView[];

  /** Keylo was found but couldn't list its names. */
  readonly listError?: string;
}

/** A value typed into Settings, or a file Keylo reads itself. Never shown back. */
export type KeyPartInput = { readonly file: string } | { readonly text: string };

/** This window's project, or null for a window that has none yet. */
export interface WindowProject {
  readonly root: string;
  readonly name: string;
}

/** A project on the recent list, and whether a window has it open. */
export interface RecentProject {
  readonly root: string;
  readonly name: string;
  readonly lastOpened: string;

  /** Whether the folder is still there and still a project. */
  readonly available: boolean;
  readonly hasProjectFile: boolean;
  readonly open: boolean;
}

/** A project's checkout, for the switcher (engine/checkout.ts). Null: not a git checkout. */
export type ProjectBranch = CheckoutState | null;

/** What Pull did to a project's checkout. */
export interface ProjectPullResult {
  readonly outcome: PullOutcome;
  readonly branch?: string;
  readonly detail?: string;
  readonly blockers?: readonly string[];
}

/** Where a project opens: a window of its own, or this one. */
export type OpenWhere = 'new' | 'here';

/**
 * What opening asked for came to. A folder that is already open somewhere brings that
 * window forward (`focused`); one that isn't a project is refused, and says so.
 */
export type OpenResult = { readonly outcome: 'opened' | 'focused' | 'cancelled' } | { readonly outcome: 'notProject'; readonly folder: string };

export interface SettingsApi {
  list(): Promise<SettingsSnapshot>;

  /**
   * Judges, then saves. A folder here must be the right folder; a Mac value need only be
   * safe, since the Mac may be off. What was refused is not saved.
   */
  save(key: SettingKey, value: string, scope?: SettingScope): Promise<SaveResult>;

  /** Forgets the saved value, so the environment or the default applies again. */
  reset(key: SettingKey, scope?: SettingScope): Promise<SettingsSnapshot>;

  /** Checks a value without saving it; with none, checks what is in effect now. */
  check(key: SettingKey, value?: string): Promise<SettingCheck>;

  /** A folder picker for the two local folders. Null when cancelled. */
  browse(key: SettingKey, current?: string): Promise<string | null>;

  /** Values to offer beside the field: the accounts signed in to gh, for the GitHub account. */
  choices(key: SettingKey): Promise<readonly string[]>;

  /** This window's version, such as 0.1.12: package.json's, with the build stamped by CI. */
  version(): Promise<string>;

  /** Whether a newer Fluxon is released. `fresh` asks GitHub; otherwise the last answer, asking only if there is none. */
  checkUpdate(fresh?: boolean): Promise<UpdateState>;

  /** Downloads the newest release, replaces this .exe with it and restarts. */
  applyUpdate(): Promise<void>;

  /** This window's project (src/main/windows.ts). */
  project(): Promise<WindowProject | null>;

  /** The projects opened before, newest first. */
  projects(): Promise<readonly RecentProject[]>;
  openProject(root: string, where: OpenWhere): Promise<OpenResult>;

  /** A folder picker, then opens what was picked. */
  chooseProject(where: OpenWhere): Promise<OpenResult>;

  /** Takes one off the recent list; its folder is untouched. */
  forgetProject(root: string): Promise<void>;

  /** A window with no project, which offers the recent list. */
  newWindow(): Promise<void>;

  /** Each recent project's branch and what's uncommitted, from local git state. */
  projectBranches(): Promise<Readonly<Record<string, ProjectBranch>>>;

  /** Fast-forwards a recent project's checkout (builds/pull.ts). */
  pullProject(root: string): Promise<ProjectPullResult>;

  /** Puts a recent project's checkout on its default branch, up to date (engine/checkout.ts). */
  switchToDefault(root: string): Promise<SwitchReport>;

  /** The project's keys and Keylo's state, from names alone (no value is read). */
  keys(): Promise<KeysView>;

  /**
   * Saves a key's missing parts to Keylo under `target`, and points fluxon.yaml at it
   * when it named no key. A part Keylo already has is refused, never replaced.
   */
  createKey(kind: KeyKindId, apps: readonly string[], target: string, parts: Readonly<Record<string, KeyPartInput>>): Promise<KeysView>;

  /** Moves a key kept in an env file or a file into Keylo, as `fluxon keys import` does. */
  importKey(kind: KeyKindId, apps: readonly string[]): Promise<KeysView>;

  /** A file picker for a key's file part. Null when cancelled. */
  chooseKeyFile(kind: KeyKindId, part: string): Promise<string | null>;
}

export const settingsBridge = ({ invoke }: Transport): SettingsApi => ({
  list: () => invoke(SettingsChannels.list) as Promise<SettingsSnapshot>,
  save: (key, value, scope) => invoke(SettingsChannels.save, key, value, scope ?? 'app') as Promise<SaveResult>,
  reset: (key, scope) => invoke(SettingsChannels.reset, key, scope ?? 'app') as Promise<SettingsSnapshot>,
  check: (key, value) => invoke(SettingsChannels.check, key, value) as Promise<SettingCheck>,
  browse: (key, current) => invoke(SettingsChannels.browse, key, current) as Promise<string | null>,
  choices: (key) => invoke(SettingsChannels.choices, key) as Promise<readonly string[]>,
  version: () => invoke(SettingsChannels.version) as Promise<string>,
  checkUpdate: (fresh) => invoke(SettingsChannels.checkUpdate, fresh === true) as Promise<UpdateState>,
  applyUpdate: () => invoke(SettingsChannels.applyUpdate) as Promise<void>,
  project: () => invoke(SettingsChannels.project) as Promise<WindowProject | null>,
  projects: () => invoke(SettingsChannels.projects) as Promise<readonly RecentProject[]>,
  openProject: (root, where) => invoke(SettingsChannels.openProject, root, where) as Promise<OpenResult>,
  chooseProject: (where) => invoke(SettingsChannels.chooseProject, where) as Promise<OpenResult>,
  forgetProject: (root) => invoke(SettingsChannels.forgetProject, root) as Promise<void>,
  projectBranches: () => invoke(SettingsChannels.projectBranches) as Promise<Readonly<Record<string, ProjectBranch>>>,
  pullProject: (root) => invoke(SettingsChannels.pullProject, root) as Promise<ProjectPullResult>,
  switchToDefault: (root) => invoke(SettingsChannels.switchToDefault, root) as Promise<SwitchReport>,
  newWindow: () => invoke(SettingsChannels.newWindow) as Promise<void>,
  keys: () => invoke(SettingsChannels.keys) as Promise<KeysView>,
  createKey: (kind, apps, target, parts) => invoke(SettingsChannels.createKey, kind, apps, target, parts) as Promise<KeysView>,
  importKey: (kind, apps) => invoke(SettingsChannels.importKey, kind, apps) as Promise<KeysView>,
  chooseKeyFile: (kind, part) => invoke(SettingsChannels.chooseKeyFile, kind, part) as Promise<string | null>,
});
