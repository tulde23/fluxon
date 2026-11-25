/**
 * Fluxon's application events: things that happened, which any part of the app may
 * care about, published once and heard by every window (2026-11-24).
 *
 * The idea is Keylo's (`keylo://data-changed`, `keylo://locked`…): whoever changes
 * something publishes a named event, and a component that shows it subscribes by name
 * (`useAppEvent`), without knowing who made the change: this window, another window, a
 * terminal running `fluxon`, or a build that finished on its own.
 *
 * Two kinds of traffic, kept apart on purpose:
 * - **Events** (here): a closed catalog of facts, each small, typed, and fine for every
 *   window to receive. New ones are added to `AppEvents` and `AppEventNames` together.
 * - **Streams** (a module's own channels): build output, log lines, Metro output, trip
 *   progress. Data for one view, often hundreds of lines a second; never an event.
 */
import type { Job } from '../modules/builds/api.ts';
import type { UpdateState } from '../modules/settings/api.ts';
import type { SettingKey } from './settings.ts';

export interface AppEvents {
  /**
   * Settings were saved or reset. `outside` when it happened outside every window, such
   * as `fluxon settings set` in a terminal, noticed by watching the settings file.
   */
  'settings.changed': { readonly keys: readonly SettingKey[]; readonly outside: boolean };

  /** A build started, changed or ended: the job as it is now. */
  'job.changed': Job;

  /** The devices changed: one booted, shut down, appeared or went away. */
  'devices.changed': { readonly running: number; readonly total: number };

  /** Fluxon looked for a newer release of itself, and what it found. */
  'update.checked': UpdateState;

  /** A window opened, closed or changed project: every project with a window now. */
  'windows.changed': { readonly open: readonly OpenProject[] };

  /** A project's checkout moved: a pull, or a switch of branch, from the project switcher. */
  'checkout.changed': { readonly root: string };
}

/** A project with a window open on it. */
export interface OpenProject {
  readonly root: string;
  readonly name: string;
}

export type AppEventName = keyof AppEvents;

/** Every name, for checking what crosses the bridge. Kept in step with `AppEvents`. */
export const AppEventNames = ['settings.changed', 'job.changed', 'devices.changed', 'update.checked', 'windows.changed', 'checkout.changed'] as const satisfies readonly AppEventName[];

export interface AppEvent<K extends AppEventName = AppEventName> {
  readonly name: K;
  readonly payload: AppEvents[K];

  /** When it was published, as an ISO time. */
  readonly at: string;
}

/** The one channel every event reaches a window on. Not a module's, so not `<module>:`. */
export const AppEventChannel = 'app:event';

export const isAppEventName = (value: unknown): value is AppEventName => typeof value === 'string' && (AppEventNames as readonly string[]).includes(value);
