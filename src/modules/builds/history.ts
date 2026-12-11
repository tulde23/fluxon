/**
 * Builds' history (2026-12-10): every finished build, kept in `builds-history.json` beside the
 * settings file, so the list outlasts a restart (the jobs themselves are in memory, the last
 * `KeptJobs`). A test run isn't kept here: its folder's run.json is its history (Tests tab).
 *
 * Only what the job already showed: its recipe or fluxon.yaml run, project, machine, command
 * (never a password: `Job.command` holds none), times and result, and a `summary` read from
 * its own log lines (`summarize`): version, code, store, push, why an upload was refused. The
 * newest builds' logs are kept too, one file each in `builds-logs/`, so History opens a log
 * after a restart. A build from `fluxon build` in a terminal is kept the same way, marked as
 * such. Node built-ins only: the CLI records here as well.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { settingsFile } from '../../engine/settings.ts';
import { failureReason } from './failure.ts';
import { buildsToClear, type BuildSummary, type ClearAge, type HistoryBuild, type Job, LogsKept, stepName } from './api.ts';

/** The most kept, across every project: a few weeks of builds. */
export const HistoryKept = 300;


const historyFile = (): string => join(dirname(settingsFile()), 'builds-history.json');
const logsFolder = (): string => join(dirname(settingsFile()), 'builds-logs');

/** A job id as a file name: ids are UUIDs, and anything else names no file. */
const SafeId = /^[\w-]{1,80}$/;

function readAll(): HistoryBuild[] {
  try {
    const found = JSON.parse(readFileSync(historyFile(), 'utf8')) as unknown;

    return Array.isArray(found) ? (found as HistoryBuild[]).filter((job) => typeof job?.id === 'string' && typeof job.startedAt === 'string') : [];
  } catch {
    return [];
  }
}

/** The steps a log announced, in order (api.ts `stepName`). */
export function stepsOf(lines: readonly string[]): string[] {
  return lines.flatMap((line) => stepName(line) ?? []);
}

/**
 * What a build's log says about it, from the lines Fluxon's own steps print (play-release.cjs,
 * push-build-number.cjs, the iOS script). Pure; anything a log doesn't say is left out.
 */
export function summarize(lines: readonly string[]): BuildSummary {
  let number: string | undefined;
  let version: string | undefined;
  let uploaded: string | undefined;
  let pushed: boolean | undefined;
  let refused: string | undefined;

  for (const raw of lines) {
    const line = raw.trim();
    let found: RegExpExecArray | null;

    if ((found = /version code (\d+) -> (\d+)/.exec(line)) || (found = /build number (\d+) -> (\d+)/.exec(line))) {
      number = found[2];
    } else if ((found = /version code (\d+) stands/.exec(line))) {
      number = found[1];
    }

    if ((found = /released version code (\d+) to ([\w-]+)/.exec(line)) || (found = /version code (\d+) is (?:on|a draft on) ([\w-]+)/.exec(line))) {
      number = found[1];
      uploaded = found[2];
    }

    if ((found = /^fluxon: uploaded ([\d.]+) \((\d+)\)/.exec(line))) {
      version = found[1];
      number = found[2];
      uploaded = 'testflight';
    }

    if (/^pushed build \d+ to main|main already has build \d+|^fluxon: pushed build/.test(line)) {
      pushed = true;
    }

    if ((found = /(?:Play refused|couldn't reach Play): (.+)$/.exec(line)) || (found = /fluxon: (the upload failed)/.exec(line))) {
      refused = found[1]!.slice(0, 200);
    }
  }

  const steps = stepsOf(lines);

  return {
    ...(version ? { version } : {}),
    ...(number ? { number } : {}),
    ...(uploaded ? { uploaded } : {}),
    ...(pushed ? { pushed } : {}),
    ...(refused && !uploaded ? { refused } : {}),
    ...(steps.length > 0 ? { steps } : {}),
  };
}

/**
 * Keeps a finished build, with what its log said and the log itself; a running one, or a test
 * run, is left alone. `extra` is what only the recorder knows (where it was started, the
 * checkout's version). Never throws.
 */
export function recordBuild(job: Job, lines: readonly string[] = [], extra: BuildSummary = {}): void {
  if (job.status === 'running' || job.run?.kind === 'test') {
    return;
  }

  try {
    const file = historyFile();
    const temp = `${file}.${process.pid}.tmp`;
    const said = summarize(lines);
    const auto = job.run?.kind === 'android' && job.run.on === 'auto';
    const keepLog = lines.length > 0 && SafeId.test(job.id);
    const reason = job.status === 'failed' ? failureReason(lines) : undefined;
    const summary: BuildSummary = { from: 'window', ...extra, ...said, ...(auto ? { auto } : {}), ...(keepLog ? { log: true } : {}), ...(reason ? { reason } : {}) };
    const entry: HistoryBuild = { ...job, summary };
    const kept = [entry, ...readAll().filter((other) => other.id !== job.id)].slice(0, HistoryKept);

    if (keepLog) {
      mkdirSync(logsFolder(), { recursive: true });
      writeFileSync(join(logsFolder(), `${job.id}.log`), lines.join('\n'));
      pruneLogs(kept);
    }

    writeFileSync(temp, JSON.stringify(kept));
    renameSync(temp, file);
  } catch {
    // The history is a convenience: a build never fails over it.
  }
}

/** Deletes the logs of all but the newest `LogsKept` builds. */
function pruneLogs(kept: readonly HistoryBuild[]): void {
  const keep = new Set(kept.filter((job) => job.summary?.log).slice(0, LogsKept).map((job) => `${job.id}.log`));

  for (const name of readdirSync(logsFolder())) {
    if (name.endsWith('.log') && !keep.has(name)) {
      rmSync(join(logsFolder(), name), { force: true });
    }
  }
}

/** A project's builds, newest first, and any that named no project. A pruned log is no longer offered. */
export function buildHistory(project: string | undefined): HistoryBuild[] {
  return readAll()
    .filter((job) => !job.project || job.project === project)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((job) => (job.summary?.log && !existsSync(join(logsFolder(), `${job.id}.log`)) ? { ...job, summary: { ...job.summary, log: false } } : job));
}

/**
 * Clear history (2026-12-11): removes a project's builds older than `age` (`buildsToClear`,
 * the rule the page counted with) and their logs. Other projects' builds stay. Written the
 * way recordBuild writes, through a temporary file; returns how many went.
 */
export function clearHistory(project: string | undefined, age: ClearAge, now = Date.now()): number {
  const all = readAll();
  const going = new Set(buildsToClear(all, project, age, now).map((job) => job.id));

  if (going.size === 0) {
    return 0;
  }

  const file = historyFile();
  const temp = `${file}.${process.pid}.tmp`;

  writeFileSync(temp, JSON.stringify(all.filter((job) => !going.has(job.id))));
  renameSync(temp, file);

  for (const id of going) {
    if (SafeId.test(id)) {
      rmSync(join(logsFolder(), `${id}.log`), { force: true });
    }
  }

  return going.size;
}

/** A kept build's log, only for a build in the history: null when none was kept. */
export function historyLog(jobId: string): string[] | null {
  if (!SafeId.test(jobId) || !readAll().some((job) => job.id === jobId)) {
    return null;
  }

  try {
    return readFileSync(join(logsFolder(), `${jobId}.log`), 'utf8').split('\n');
  } catch {
    return null;
  }
}
