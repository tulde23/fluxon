/**
 * The settings module's bridge and its data. Free of Node and React, like every api.ts.
 *
 * The window names a setting and offers a value; it never names a file or a command.
 * Main validates both before anything is saved or run (main.ts, service.ts).
 */
import type { MacSample } from '../../engine/macStats.ts';
import type { BranchList, CheckoutState, SwitchReport } from '../../engine/checkout.ts';
import type { CreateEvent, CreateResult } from '../../project/createWords.ts';
import type { DetectedApp, DetectedDevices } from '../../project/detect.ts';
import type { RequestProblem } from '../../project/scaffold.ts';
import type { Project } from '../../project/project.ts';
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

/**
 * Where Update and restart has got to, from pressing it until Fluxon quits (update.ts), so
 * the window never sits silent: finding the release, downloading it (bytes so far, and the
 * file's size once GitHub has said), then closing to install.
 */
export interface UpdateProgress {
  readonly stage: 'finding' | 'downloading' | 'restarting';
  readonly version?: string;
  readonly received?: number;
  readonly total?: number;
}

/** Fluxon is on Keylo's Apps page, as `app`, but wasn't started through Keylo (update.ts `keyloStart`). */
export interface KeyloStart {
  readonly app: string;
}

export const SettingsChannels = {
  list: 'settings:list',
  save: 'settings:save',
  reset: 'settings:reset',
  check: 'settings:check',
  browse: 'settings:browse',
  choices: 'settings:choices',
  version: 'settings:version',
  system: 'settings:system',
  macSystem: 'settings:mac-system',
  checkUpdate: 'settings:checkUpdate',
  applyUpdate: 'settings:applyUpdate',
  keyloStart: 'settings:keylo-start',
  keyloRestart: 'settings:keylo-restart',
  project: 'settings:project',
  projects: 'settings:projects',
  openProject: 'settings:open-project',
  chooseProject: 'settings:choose-project',
  forgetProject: 'settings:forget-project',
  pinProject: 'settings:pin-project',
  projectBranches: 'settings:project-branches',
  pullProject: 'settings:pull-project',
  switchToDefault: 'settings:switch-to-default',
  projectBranchList: 'settings:project-branch-list',
  switchBranch: 'settings:switch-branch',
  newTab: 'settings:new-tab',
  tabs: 'settings:tabs',
  selectTab: 'settings:select-tab',
  closeTab: 'settings:close-tab',
  moveTab: 'settings:move-tab',
  tabMenu: 'settings:tab-menu',
  setupDetect: 'settings:setup-detect',
  setupMac: 'settings:setup-mac',
  setupKeys: 'settings:setup-keys',
  setupPreview: 'settings:setup-preview',
  setupWrite: 'settings:setup-write',
  projectFile: 'settings:project-file',
  checkProjectText: 'settings:check-project-text',
  saveProjectFile: 'settings:save-project-file',
  openProjectFile: 'settings:open-project-file',
  revealProjectFile: 'settings:reveal-project-file',
  keys: 'settings:keys',
  createKey: 'settings:create-key',
  importKey: 'settings:import-key',
  testKey: 'settings:test-key',
  chooseKeyFile: 'settings:choose-key-file',
  newProjectStart: 'settings:new-project-start',
  chooseNewParent: 'settings:choose-new-parent',
  checkNewProject: 'settings:check-new-project',
  createNewProject: 'settings:create-new-project',
} as const;

/** Streams for one view, never application events: a new project's steps and output. */
export const SettingsEvents = {
  newProjectProgress: 'settings:new-project-progress',
} as const;

/** What the New project page starts from (src/main/newProject.ts). */
export interface NewProjectStart {
  /** The folder new projects are made in unless another is chosen: where the newest one is. */
  readonly parent: string;

  /** gh's github.com accounts with a working token; null when gh isn't installed. */
  readonly accounts: readonly { readonly login: string; readonly active: boolean }[] | null;
}

/** What Test found for a key (keysService.ts `testKey`): each step in words, never a value. */
export interface KeyTestView {
  readonly ok: boolean;
  readonly lines: readonly { readonly ok: boolean; readonly text: string }[];
}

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
  readonly state: 'notSet' | 'missing' | 'inKeylo' | 'elsewhere';
  readonly where: string;
  readonly missing: readonly string[];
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

/** This tab's project, or null for a tab that has none yet. */
export interface WindowProject {
  readonly root: string;
  readonly name: string;

  /** A folder with no fluxon.yaml yet: the tab shows the setup steps instead of the modules. */
  readonly setup?: boolean;

  /** Its picture as a small data URL, as on its tab (windows.ts `projectIcon`); none when it has none. */
  readonly icon?: string;
}

/** One tab in a window's strip (src/main/windows.ts). */
export interface TabView {
  readonly id: number;

  /** The project's folder; none for a New tab. */
  readonly root?: string;
  readonly name: string;
  readonly setup: boolean;

  /** The project's picture as a small data URL (fluxon.yaml's `icon:`, else the app's own); none when it has none. */
  readonly icon?: string;
}

/** A window's tabs, in order, and which one is showing. */
export interface TabsView {
  readonly window: number;
  readonly tabs: readonly TabView[];
  readonly active: number;

  /** Room the strip leaves for the system's window buttons, in px: the Mac's at the left, Windows' at the right. */
  readonly insetLeft: number;
  readonly insetRight: number;
}

/** A Keylo key the setup steps can name, by what it is for (src/main/setup.ts). */
export interface SetupKeys {
  readonly keylo: boolean;
  readonly signing: readonly string[];
  readonly play: readonly string[];
  readonly appStore: readonly string[];
}

/** What the setup steps found in a folder: its apps, as `fluxon init` reads them. */
export interface SetupFound {
  readonly folder: string;
  readonly name: string;
  readonly apps: readonly DetectedApp[];

  /** Where the project's checkout is on the Mac, when Fluxon knows; and the Mac's host. */
  readonly macRepo?: string;
  readonly macHost: string;

  /** The Wear capabilities the apps' wear.xml declare, for the Devices step. */
  readonly wear: { readonly phone?: string; readonly watch?: string };
}

/** What asking the Mac came to: the apps with what it saw added, or why not. */
export type SetupMac =
  | { readonly ok: true; readonly apps: readonly DetectedApp[]; readonly checkout: boolean; readonly teams: readonly string[]; readonly appStoreKeys: number }
  | { readonly ok: false; readonly reason: string };

/** What the person settled on, from which the file is written. */
export interface SetupPlan {
  readonly name: string;
  readonly apps: readonly DetectedApp[];

  /** Where the version is kept, in `versions.marketing`'s form; none leaves it commented. */
  readonly marketing?: string;
  readonly numbers: 'store' | 'file';

  /** fluxon.yaml's `devices:` block: the project's links, notifications, things to type, Wear capabilities. */
  readonly devices?: DetectedDevices;
}

/** One thing `fluxon project` says of a fluxon.yaml, at its line and column. */
export interface ProjectFileProblem {
  readonly severity: 'error' | 'warning';
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly values: Readonly<Record<string, string | number>>;
}

/** Text checked as fluxon.yaml: its problems, and what was read from it when it has no error. */
export interface ProjectFileCheck {
  readonly problems: readonly ProjectFileProblem[];
  readonly project?: Project;
}

/** The tab's fluxon.yaml as it is on disk, checked; `stamp` names this text, for a save over it. */
export interface ProjectFileView extends ProjectFileCheck {
  readonly file: string;
  readonly exists: boolean;
  readonly text: string;
  readonly stamp: string;
}

/** The file the plan writes, and what `fluxon project` would say of it. */
export interface SetupPreview {
  readonly text: string;
  readonly problems: readonly { readonly severity: 'error' | 'warning'; readonly line: number; readonly code: string; readonly values: Readonly<Record<string, string | number>> }[];
}

/** A project on the recent list, and whether a tab has it open. */
export interface RecentProject {
  readonly root: string;
  readonly name: string;
  readonly lastOpened: string;

  /** Whether the folder is still there and still a project. */
  readonly available: boolean;
  readonly hasProjectFile: boolean;
  readonly open: boolean;

  /** Pinned on the New tab page, apart from Recent. */
  readonly pinned: boolean;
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

/** Where a project opens: a tab of its own, or this one. */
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

  /** This PC's CPU and memory now, and Fluxon's own share (2026-12-11, the status bar's monitor). */
  system(): Promise<SystemSample>;

  /** The Mac's CPU, memory and busiest processes, over ssh; null when it doesn't answer (2026-12-15). */
  macSystem(): Promise<MacSample | null>;

  /** Whether a newer Fluxon is released. `fresh` asks GitHub; otherwise the last answer, asking only if there is none. */
  checkUpdate(fresh?: boolean): Promise<UpdateState>;

  /** Downloads the newest release, replaces this .exe with it and restarts. */
  applyUpdate(): Promise<void>;

  /** Set when Fluxon could have been started through Keylo and wasn't; null otherwise. */
  keyloStart(): Promise<KeyloStart | null>;

  /** Closes Fluxon and starts it again through Keylo, with the same projects open. */
  keyloRestart(): Promise<void>;

  /** This window's project (src/main/windows.ts). */
  project(): Promise<WindowProject | null>;

  /** The projects opened before, newest first. */
  projects(): Promise<readonly RecentProject[]>;
  openProject(root: string, where: OpenWhere): Promise<OpenResult>;

  /** A folder picker, then opens what was picked. */
  chooseProject(where: OpenWhere): Promise<OpenResult>;

  /** Takes one off the recent list; its folder is untouched. */
  forgetProject(root: string): Promise<void>;

  /** Pins a project on the list, or unpins it (engine/projects.ts `setPinned`). */
  pinProject(root: string, pinned: boolean): Promise<void>;

  /** A New tab, which offers the recent list. */
  newTab(): Promise<void>;

  /** The New project page (2026-12-02): where to make it, and gh's accounts. */
  newProjectStart(): Promise<NewProjectStart>;

  /** A folder picker for where to make it; null when cancelled. */
  chooseNewParent(current: string): Promise<string | null>;

  /** The page's fields as they stand, checked as making it would check them. */
  checkNewProject(request: unknown): Promise<readonly RequestProblem[]>;

  /** Makes it, its steps and output arriving on onNewProjectProgress meanwhile. */
  createNewProject(request: unknown): Promise<CreateResult>;
  onNewProjectProgress(listener: (event: CreateEvent) => void): () => void;

  /** This window's tabs, for its strip. */
  tabs(): Promise<TabsView>;
  selectTab(id: number): Promise<void>;

  /** Closes a tab; one with a build running asks first, and the build goes on either way. */
  closeTab(id: number): Promise<void>;

  /** Moves a tab to another place in the strip. */
  moveTab(id: number, to: number): Promise<void>;

  /** A tab's menu, at the pointer: Pull, Switch to the default branch, Show the folder, Close, Close others. */
  tabMenu(id: number): Promise<void>;

  /** The apps in this tab's folder, read as `fluxon init` reads them. */
  setupDetect(): Promise<SetupFound>;

  /** Asks the Mac about the iOS apps; `macRepo` is the project's checkout there, saved for it. */
  setupMac(apps: readonly DetectedApp[], macRepo?: string): Promise<SetupMac>;

  /** The keys in Keylo the file could name, by what each is for. Names only. */
  setupKeys(): Promise<SetupKeys>;

  /** The file a plan writes, and its problems. Nothing is written. */
  setupPreview(plan: SetupPlan): Promise<SetupPreview>;

  /** Writes fluxon.yaml (never over one), then opens the project in this tab. */
  setupWrite(plan: SetupPlan): Promise<SetupPreview>;

  /** This tab's fluxon.yaml as it is on disk, checked. */
  projectFile(): Promise<ProjectFileView>;

  /** Checks text as fluxon.yaml without saving it. */
  checkProjectText(text: string): Promise<ProjectFileCheck>;

  /** Saves the text over the file read as `stamp`, when it has no error; refused otherwise. */
  saveProjectFile(text: string, stamp: string): Promise<ProjectFileView>;

  /** Opens fluxon.yaml in the editor the system opens .yaml files with. */
  openProjectFile(): Promise<void>;

  /** Shows fluxon.yaml in its folder. */
  revealProjectFile(): Promise<void>;

  /** Each recent project's branch and what's uncommitted, from local git state. */
  projectBranches(): Promise<Readonly<Record<string, ProjectBranch>>>;

  /** Fast-forwards a recent project's checkout (builds/pull.ts). */
  pullProject(root: string): Promise<ProjectPullResult>;

  /** Puts a recent project's checkout on its default branch, up to date (engine/checkout.ts). */
  switchToDefault(root: string): Promise<SwitchReport>;

  /** The branches a recent project's checkout can switch to, after a fetch (engine/checkout.ts). */
  projectBranchList(root: string): Promise<BranchList>;

  /** Puts a recent project's checkout on one of those branches, up to date. */
  switchBranch(root: string, branch: string): Promise<SwitchReport>;

  /** The project's keys and Keylo's state, from names alone (no value is read). */
  keys(): Promise<KeysView>;

  /**
   * Saves a key's missing parts to Keylo under `target`, and points fluxon.yaml at it
   * when it named no key. A part Keylo already has is refused, never replaced.
   */
  createKey(kind: KeyKindId, apps: readonly string[], target: string, parts: Readonly<Record<string, KeyPartInput>>): Promise<KeysView>;

  /** Moves a key kept in an env file or a file into Keylo, as `fluxon keys import` does. */
  importKey(kind: KeyKindId, apps: readonly string[]): Promise<KeysView>;

  /** Uses a key Keylo has the way a build would: opens the keystore, asks Google or Apple, unlocks the Mac's keychain. */
  testKey(kind: KeyKindId, apps: readonly string[]): Promise<KeyTestView>;

  /** A file picker for a key's file part. Null when cancelled. */
  chooseKeyFile(kind: KeyKindId, part: string): Promise<string | null>;
}

export const settingsBridge = ({ invoke, on }: Transport): SettingsApi => ({
  list: () => invoke(SettingsChannels.list) as Promise<SettingsSnapshot>,
  save: (key, value, scope) => invoke(SettingsChannels.save, key, value, scope ?? 'app') as Promise<SaveResult>,
  reset: (key, scope) => invoke(SettingsChannels.reset, key, scope ?? 'app') as Promise<SettingsSnapshot>,
  check: (key, value) => invoke(SettingsChannels.check, key, value) as Promise<SettingCheck>,
  browse: (key, current) => invoke(SettingsChannels.browse, key, current) as Promise<string | null>,
  choices: (key) => invoke(SettingsChannels.choices, key) as Promise<readonly string[]>,
  version: () => invoke(SettingsChannels.version) as Promise<string>,
  system: () => invoke(SettingsChannels.system) as Promise<SystemSample>,
  macSystem: () => invoke(SettingsChannels.macSystem) as Promise<MacSample | null>,
  checkUpdate: (fresh) => invoke(SettingsChannels.checkUpdate, fresh === true) as Promise<UpdateState>,
  applyUpdate: () => invoke(SettingsChannels.applyUpdate) as Promise<void>,
  keyloStart: () => invoke(SettingsChannels.keyloStart) as Promise<KeyloStart | null>,
  keyloRestart: () => invoke(SettingsChannels.keyloRestart) as Promise<void>,
  project: () => invoke(SettingsChannels.project) as Promise<WindowProject | null>,
  projects: () => invoke(SettingsChannels.projects) as Promise<readonly RecentProject[]>,
  openProject: (root, where) => invoke(SettingsChannels.openProject, root, where) as Promise<OpenResult>,
  chooseProject: (where) => invoke(SettingsChannels.chooseProject, where) as Promise<OpenResult>,
  forgetProject: (root) => invoke(SettingsChannels.forgetProject, root) as Promise<void>,
  pinProject: (root, pinned) => invoke(SettingsChannels.pinProject, root, pinned) as Promise<void>,
  projectBranches: () => invoke(SettingsChannels.projectBranches) as Promise<Readonly<Record<string, ProjectBranch>>>,
  pullProject: (root) => invoke(SettingsChannels.pullProject, root) as Promise<ProjectPullResult>,
  switchToDefault: (root) => invoke(SettingsChannels.switchToDefault, root) as Promise<SwitchReport>,
  projectBranchList: (root) => invoke(SettingsChannels.projectBranchList, root) as Promise<BranchList>,
  switchBranch: (root, branch) => invoke(SettingsChannels.switchBranch, root, branch) as Promise<SwitchReport>,
  newTab: () => invoke(SettingsChannels.newTab) as Promise<void>,
  newProjectStart: () => invoke(SettingsChannels.newProjectStart) as Promise<NewProjectStart>,
  chooseNewParent: (current) => invoke(SettingsChannels.chooseNewParent, current) as Promise<string | null>,
  checkNewProject: (request) => invoke(SettingsChannels.checkNewProject, request) as Promise<readonly RequestProblem[]>,
  createNewProject: (request) => invoke(SettingsChannels.createNewProject, request) as Promise<CreateResult>,
  onNewProjectProgress: (listener) => on(SettingsEvents.newProjectProgress, (payload) => listener(payload as CreateEvent)),
  tabs: () => invoke(SettingsChannels.tabs) as Promise<TabsView>,
  selectTab: (id) => invoke(SettingsChannels.selectTab, id) as Promise<void>,
  closeTab: (id) => invoke(SettingsChannels.closeTab, id) as Promise<void>,
  moveTab: (id, to) => invoke(SettingsChannels.moveTab, id, to) as Promise<void>,
  tabMenu: (id) => invoke(SettingsChannels.tabMenu, id) as Promise<void>,
  setupDetect: () => invoke(SettingsChannels.setupDetect) as Promise<SetupFound>,
  setupMac: (apps, macRepo) => invoke(SettingsChannels.setupMac, apps, macRepo) as Promise<SetupMac>,
  setupKeys: () => invoke(SettingsChannels.setupKeys) as Promise<SetupKeys>,
  setupPreview: (plan) => invoke(SettingsChannels.setupPreview, plan) as Promise<SetupPreview>,
  setupWrite: (plan) => invoke(SettingsChannels.setupWrite, plan) as Promise<SetupPreview>,
  projectFile: () => invoke(SettingsChannels.projectFile) as Promise<ProjectFileView>,
  checkProjectText: (text) => invoke(SettingsChannels.checkProjectText, text) as Promise<ProjectFileCheck>,
  saveProjectFile: (text, stamp) => invoke(SettingsChannels.saveProjectFile, text, stamp) as Promise<ProjectFileView>,
  openProjectFile: () => invoke(SettingsChannels.openProjectFile) as Promise<void>,
  revealProjectFile: () => invoke(SettingsChannels.revealProjectFile) as Promise<void>,
  keys: () => invoke(SettingsChannels.keys) as Promise<KeysView>,
  createKey: (kind, apps, target, parts) => invoke(SettingsChannels.createKey, kind, apps, target, parts) as Promise<KeysView>,
  importKey: (kind, apps) => invoke(SettingsChannels.importKey, kind, apps) as Promise<KeysView>,
  testKey: (kind, apps) => invoke(SettingsChannels.testKey, kind, apps) as Promise<KeyTestView>,
  chooseKeyFile: (kind, part) => invoke(SettingsChannels.chooseKeyFile, kind, part) as Promise<string | null>,
});

/** One reading of this PC (settings/system.ts): shares are 0 to 1. */
export interface SystemSample {
  /** Milliseconds since the epoch. */
  readonly at: number;

  /** Busy share of all cores since the reading before. */
  readonly cpu: number;
  readonly cores: readonly number[];
  readonly memoryUsed: number;
  readonly memoryTotal: number;

  /** Fluxon's own processes (window, tabs, main): CPU as a share of the whole PC, memory in bytes. */
  readonly fluxonCpu: number;
  readonly fluxonMemory: number;
}

export type { MacProcess, MacSample } from '../../engine/macStats.ts';
