/**
 * The Tests tab's reading of the disk (2026-12-10): the project's suites, and its runs, each
 * from its own folder under Fluxon's `tests/`, where Builds' job runner left its report, its
 * `run.json` and any recording. Runs started from a terminal (`fluxon test`) are there too.
 *
 * A run is named by its folder's name and nothing else: every call checks the name and finds
 * the folder itself, so the window can never point at another path.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { mediaUrl, runFolders, testsRoot, updateCapture } from '../../engine/captures.ts';
import { repoRoot } from '../../engine/repo.ts';
import { RecordingFile, type Recording } from '../../engine/runRecorder.ts';
import { readRunReport, type RunReport } from '../../project/maestro.ts';
import { projectApps } from '../devices/projectApps.ts';
import type { RunRecording, Suite, TestRun } from './api.ts';

/** A run folder's name, as `testsFolder` makes it: a time and an app key. */
const RunName = /^[0-9TZ-]{10,40}-[a-z][a-z0-9-]{0,39}$/;

/** How many runs the history shows: plenty for two weeks of work, few enough to read at once. */
export const HistoryLimit = 300;

/** The tab's project's suites: each app with `tests:`, its flows, and which platforms it has. */
export function suites(): Suite[] {
  const { apps, tests } = projectApps();

  return tests.map((suite) => {
    const app = apps.find((candidate) => candidate.key === suite.app);

    return { ...suite, android: app?.android !== undefined, ios: app?.ios !== undefined };
  });
}

/** The project's runs, newest first; with no project, none. */
export function history(project: string | undefined = currentRoot()): TestRun[] {
  if (!project) {
    return [];
  }

  return runFolders()
    .filter((run) => run.record.project === project && RunName.test(run.name))
    .slice(0, HistoryLimit)
    .map(({ name, record }): TestRun => {
      const raw = record as TestRun & { readonly id?: string };

      return {
        id: name,
        job: raw.id ?? name,
        app: raw.app ?? '?',
        serial: raw.serial ?? '?',
        platform: raw.platform === 'ios' ? 'ios' : 'android',
        ...(raw.deviceName ? { deviceName: raw.deviceName } : {}),
        ...(raw.flows ? { flows: raw.flows } : {}),
        ...(raw.tags ? { tags: raw.tags } : {}),
        ...(raw.commit ? { commit: raw.commit } : {}),
        from: raw.from === 'cli' ? 'cli' : 'window',
        status: raw.status ?? 'failed',
        startedAt: raw.startedAt ?? '',
        ...(raw.endedAt ? { endedAt: raw.endedAt } : {}),
        cases: Array.isArray(raw.cases) ? raw.cases : [],
        recording: raw.recording === true && existsSync(join(testsRoot(), name, 'recording')),
        ...(raw.kept ? { kept: true } : {}),
      };
    });
}

function currentRoot(): string | undefined {
  try {
    return repoRoot();
  } catch {
    return undefined;
  }
}

/** A run's folder, from its name: undefined for anything that isn't one of the project's runs. */
export function runFolder(runId: unknown): string | undefined {
  if (typeof runId !== 'string' || !RunName.test(runId)) {
    return undefined;
  }

  const folder = join(testsRoot(), runId);

  return existsSync(join(folder, 'run.json')) ? folder : undefined;
}

export function report(runId: unknown): RunReport | null {
  const folder = runFolder(runId);

  return folder ? (readRunReport(folder) ?? null) : null;
}

/** A run's recording, its parts as the page plays them; null when it kept none. */
export function recording(runId: unknown): RunRecording | null {
  const folder = runFolder(runId);

  if (!folder) {
    return null;
  }

  try {
    const found = JSON.parse(readFileSync(join(folder, 'recording', RecordingFile), 'utf8')) as Recording;
    const parts = found.parts.filter((part) => /^part-\d+\.mp4$/.test(part.file) && existsSync(join(folder, 'recording', part.file)));

    return parts.length > 0 ? { platform: found.platform, parts: parts.map((part) => ({ url: mediaUrl(join(folder, 'recording', part.file)), startedAt: part.startedAt })) } : null;
  } catch {
    return null;
  }
}

export function keep(runId: unknown, kept: boolean): void {
  if (runFolder(runId)) {
    updateCapture(`run:${runId as string}`, { kept });
  }
}
