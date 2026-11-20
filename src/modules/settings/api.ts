/**
 * The settings module's bridge and its data. Free of Node and React, like every api.ts.
 *
 * The window names a setting and offers a value; it never names a file or a command.
 * Main validates both before anything is saved or run (main.ts, service.ts).
 */
import type { Transport } from '../../shared/module.ts';
import type { SettingCheck, SettingKey, SettingState } from '../../shared/settings.ts';

export type { SettingCheck, SettingCheckStatus, SettingKey, SettingSource, SettingState } from '../../shared/settings.ts';

/** Every setting's effective value and source, and where they are saved. */
export interface SettingsSnapshot {
  readonly file: string;
  readonly settings: readonly SettingState[];
}

/** What a save did: `check.status` is `ok` when it was saved, and says why when not. */
export interface SaveResult {
  readonly check: SettingCheck;
  readonly snapshot: SettingsSnapshot;
}

/**
 * Whether a newer Orb Studio is on GitHub (see update.ts). `canApply` is false when this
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
} as const;

/**
 * What main says unasked: a setting was saved or reset from the window. The GitHub tab
 * listens, so choosing another account reloads it at once rather than at its next
 * refresh (2026-10-15). A change made with `orb dev settings` is another process and is
 * not announced; the tab reads the setting afresh on every call, so its next refresh
 * picks that up.
 */
export const SettingsEvents = {
  changed: 'settings:changed',
  update: 'settings:update',
} as const;

export interface SettingsApi {
  list(): Promise<SettingsSnapshot>;

  /**
   * Judges, then saves. A folder here must be the right folder; a Mac value need only be
   * safe, since the Mac may be off. What was refused is not saved.
   */
  save(key: SettingKey, value: string): Promise<SaveResult>;

  /** Forgets the saved value, so the environment or the default applies again. */
  reset(key: SettingKey): Promise<SettingsSnapshot>;

  /** Checks a value without saving it; with none, checks what is in effect now. */
  check(key: SettingKey, value?: string): Promise<SettingCheck>;

  /** A folder picker for the two local folders. Null when cancelled. */
  browse(key: SettingKey, current?: string): Promise<string | null>;

  /** Values to offer beside the field: the accounts signed in to gh, for the GitHub account. */
  choices(key: SettingKey): Promise<readonly string[]>;

  /** A setting was saved or reset from the window; the key says which. */
  onChanged(listener: (key: SettingKey) => void): () => void;

  /** This window's version, such as 0.1.12: package.json's, with the build stamped by CI. */
  version(): Promise<string>;

  /** Whether a newer Orb Studio is released. `fresh` asks GitHub; otherwise the last answer, asking only if there is none. */
  checkUpdate(fresh?: boolean): Promise<UpdateState>;

  /** Downloads the newest release, replaces this .exe with it and restarts. */
  applyUpdate(): Promise<void>;

  /** Main checked for an update on its own (at start, then every few hours). */
  onUpdate(listener: (state: UpdateState) => void): () => void;
}

export const settingsBridge = ({ invoke, on }: Transport): SettingsApi => ({
  list: () => invoke(SettingsChannels.list) as Promise<SettingsSnapshot>,
  save: (key, value) => invoke(SettingsChannels.save, key, value) as Promise<SaveResult>,
  reset: (key) => invoke(SettingsChannels.reset, key) as Promise<SettingsSnapshot>,
  check: (key, value) => invoke(SettingsChannels.check, key, value) as Promise<SettingCheck>,
  browse: (key, current) => invoke(SettingsChannels.browse, key, current) as Promise<string | null>,
  choices: (key) => invoke(SettingsChannels.choices, key) as Promise<readonly string[]>,
  onChanged: (listener) => on(SettingsEvents.changed, (payload) => listener(payload as SettingKey)),
  version: () => invoke(SettingsChannels.version) as Promise<string>,
  checkUpdate: (fresh) => invoke(SettingsChannels.checkUpdate, fresh === true) as Promise<UpdateState>,
  applyUpdate: () => invoke(SettingsChannels.applyUpdate) as Promise<void>,
  onUpdate: (listener) => on(SettingsEvents.update, (payload) => listener(payload as UpdateState)),
});
