/**
 * What a module is, for each of the four places one runs.
 *
 * A module is one folder under `src/modules/<id>/` holding everything it owns: its IPC
 * channels and bridge (`api.ts`), the work (`service.ts`), its handlers in the main
 * process (`main.ts`), its screen (`view.tsx`), its terminal commands (`cli.ts`), and
 * its text (`locales/en-US/<id>.json`).
 *
 * Main, preload, renderer and CLI are separate bundles, so each keeps its own list of
 * modules. Every one of those lists is a record keyed by `ModuleId`, so adding an id
 * here without registering it everywhere is a type error rather than a sidebar entry
 * that does nothing.
 */
import type { IpcMain } from 'electron';

/** Every module, in sidebar order. */
export const ModuleIds = ['devices', 'builds', 'doctor'] as const;

export type ModuleId = (typeof ModuleIds)[number];

/** The sidebar's headings. A module names one; empty groups are not drawn. */
export const GroupIds = ['devices', 'build', 'setup'] as const;

export type GroupId = (typeof GroupIds)[number];

/**
 * How a bridge reaches the main process. Only the preload holds a real one.
 *
 * `on` is for what main sends unasked (log lines, route progress), and like `invoke`
 * it is only ever called by a module's bridge with one of that module's own channels:
 * the window receives named subscriptions, never this.
 */
export interface Transport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
}

/** Sends an event to the window, on a channel from the module's `api.ts`. */
export type Emit = (channel: string, payload: unknown) => void;

export interface MainModule {
  /** Registers this module's IPC handlers, each on a channel from its `api.ts`. */
  register(ipc: Pick<IpcMain, 'handle'>, emit: Emit): void;
}

export interface CliCommand {
  readonly name: string;

  /** Syntax, not prose: `boot <id>`. The sentence around it is in cli.json. */
  readonly usage: string;
  run(args: readonly string[], json: boolean): Promise<number>;
}
