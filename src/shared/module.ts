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
export const ModuleIds = ['devices', 'doctor'] as const;

export type ModuleId = (typeof ModuleIds)[number];

/** The sidebar's headings. A module names one; empty groups are not drawn. */
export const GroupIds = ['devices', 'setup'] as const;

export type GroupId = (typeof GroupIds)[number];

/** How a bridge reaches the main process. Only the preload holds a real one. */
export type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

export interface MainModule {
  /** Registers this module's IPC handlers, each on a channel from its `api.ts`. */
  register(ipc: Pick<IpcMain, 'handle'>): void;
}

export interface CliCommand {
  readonly name: string;

  /** Syntax, not prose: `boot <id>`. The sentence around it is in cli.json. */
  readonly usage: string;
  run(args: readonly string[], json: boolean): Promise<number>;
}
