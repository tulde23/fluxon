/**
 * The project the current work is for: a window's, while it handles that window's
 * request, and everything that request starts (a build's process, its follow-up steps).
 *
 * Fluxon opens a window per project (2026-11-24). Rather than thread a project through
 * every engine call, the main process runs each window's request inside that window's
 * scope (src/main/windows.ts), and the settings the engine already reads, the checkout
 * here and on the Mac and the GitHub account, answer for it (`resolveSetting`, source
 * `project`). Node carries the scope through every await, timer and child-process
 * callback the request starts, so a build that outlives the request still knows its
 * project. The CLI runs each command in the scope of the project whose folder it runs in
 * (src/cliScope.ts, 2026-12-04). Outside any scope (a command outside every project, a
 * window with no project) settings answer as they always did.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { SettingKey } from '../shared/settings.ts';

export interface ProjectScope {
  /** The project's folder on this PC: its key everywhere. */
  readonly root: string;

  /** What this project sets for itself, over the machine-wide settings. */
  readonly values: Readonly<Partial<Record<SettingKey, string>>>;
}

const scope = new AsyncLocalStorage<ProjectScope>();

/** Runs `work` as `project`'s, or as nobody's when there is none. */
export function inProject<T>(project: ProjectScope | undefined, work: () => T): T {
  return project ? scope.run(project, work) : work();
}

export const currentProject = (): ProjectScope | undefined => scope.getStore();

/** Runs `work` as nobody's, from inside a project's: the app's own values, for Settings → App. */
export const outsideProject = <T>(work: () => T): T => scope.exit(work);
