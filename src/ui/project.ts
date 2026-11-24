/**
 * The project this window holds (src/main/windows.ts), asked for once: a window changes
 * project only by reloading, which asks again.
 */
import type { WindowProject } from '../modules/settings/api.ts';

let asked: Promise<WindowProject | null> | undefined;

export const windowProject = (): Promise<WindowProject | null> => (asked ??= window.fluxon.settings.project());

/**
 * Whether a job is this window's to show. Every window hears every job (the queue is
 * shared); one with no project, from before projects, belongs to all of them.
 */
export const isOwnJob = (job: { readonly project?: string }, root: string | undefined): boolean =>
  !job.project || !root || job.project.toLowerCase() === root.toLowerCase();
