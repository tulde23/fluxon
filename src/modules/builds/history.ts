/**
 * Builds' history (2026-12-10): every finished build, kept in `builds-history.json` beside the
 * settings file, so the list outlasts a restart (the jobs themselves are in memory, the last
 * `KeptJobs`). A test run isn't kept here: its folder's run.json is its history (Tests tab).
 *
 * Only what the job already showed: its recipe or fluxon.yaml run, project, machine, command
 * (never a password: `Job.command` holds none), times and result. Node built-ins only.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { settingsFile } from '../../engine/settings.ts';
import type { Job } from './api.ts';

/** The most kept, across every project: a few weeks of builds. */
export const HistoryKept = 300;

const historyFile = (): string => join(dirname(settingsFile()), 'builds-history.json');

function readAll(): Job[] {
  try {
    const found = JSON.parse(readFileSync(historyFile(), 'utf8')) as unknown;

    return Array.isArray(found) ? (found as Job[]).filter((job) => typeof job?.id === 'string' && typeof job.startedAt === 'string') : [];
  } catch {
    return [];
  }
}

/** Keeps a finished build; a running one, or a test run, is left alone. Never throws. */
export function recordBuild(job: Job): void {
  if (job.status === 'running' || job.run?.kind === 'test') {
    return;
  }

  try {
    const file = historyFile();
    const temp = `${file}.${process.pid}.tmp`;
    const kept = [job, ...readAll().filter((other) => other.id !== job.id)].slice(0, HistoryKept);

    writeFileSync(temp, JSON.stringify(kept));
    renameSync(temp, file);
  } catch {
    // The history is a convenience: a build never fails over it.
  }
}

/** A project's builds, newest first, and any that named no project. */
export function buildHistory(project: string | undefined): Job[] {
  return readAll()
    .filter((job) => !job.project || job.project === project)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
