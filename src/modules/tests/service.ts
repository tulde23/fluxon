/**
 * The Tests tab's reading of the disk (2026-12-10): the project's suites, and its runs, each
 * from its own folder under Fluxon's `tests/`, where Builds' job runner left its report, its
 * `run.json` and any recording. Runs started from a terminal (`fluxon test`) are there too.
 *
 * A run is named by its folder's name and nothing else: every call checks the name and finds
 * the folder itself, so the window can never point at another path.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { publish } from '../../engine/events.ts';
import { isInside, mediaUrl, runFolders, testsRoot, updateCapture } from '../../engine/captures.ts';
import { run } from '../../engine/exec.ts';
import { repoRoot } from '../../engine/repo.ts';
import { RecordingFile, type Recording } from '../../engine/runRecorder.ts';
import { readRunReport, type RunReport } from '../../project/maestro.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';
import { projectApps } from '../devices/projectApps.ts';
import type { RunRecording, Suite, TestRun } from './api.ts';

/** A run folder's name, as `testsFolder` makes it: a time and an app key. */
const RunName = /^[0-9TZ-]{10,40}-[a-z][a-z0-9-]{0,39}$/;

/** How many runs the history shows: plenty for two weeks of work, few enough to read at once. */
export const HistoryLimit = 300;

/** The tab's project's suites: each app with `tests:`, its flows, and which platforms it has. */
export function suites(): Suite[] {
  const { apps, tests, dir } = projectApps();
  const declared = dir ? readProject(join(dir, ProjectFileName)).project?.apps : undefined;

  return tests.map((suite) => {
    const app = apps.find((candidate) => candidate.key === suite.app);

    return {
      ...suite,
      android: app?.android !== undefined,
      ios: app?.ios !== undefined,
      watch: app?.watch === true,
      biometrics: declared?.find((candidate) => candidate.key === suite.app)?.biometrics === 'match',
    };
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
        ...(typeof raw.batch === 'string' && raw.batch ? { batch: raw.batch } : {}),
        ...(raw.stepShots === true ? { stepShots: true } : {}),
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

/**
 * Deletes runs (2026-12-11): each one's whole folder, its report, screenshots and recording with
 * it, and its retry's folder. Only this project's runs, found by name among the tests folder's,
 * never one still running; a run that can't go is named, never thrown.
 */
export function deleteRuns(names: readonly string[], project: string | undefined = currentRoot()): { deleted: number; failed: string[] } {
  const failed: string[] = [];
  let deleted = 0;
  const ours = new Map(runFolders().filter((run) => project !== undefined && run.record.project === project && RunName.test(run.name)).map((run) => [run.name, run]));

  for (const name of names) {
    const run = ours.get(name);

    if (!run || (run.record as { readonly status?: string }).status === 'running' || !isInside(testsRoot(), run.folder) || run.folder === testsRoot()) {
      failed.push(name);
      continue;
    }

    try {
      rmSync(run.folder, { recursive: true, force: true });

      const retry = `${run.folder}-retry`;

      if (existsSync(retry) && isInside(testsRoot(), retry)) {
        rmSync(retry, { recursive: true, force: true });
      }

      deleted += 1;
    } catch {
      failed.push(name);
    }
  }

  return { deleted, failed };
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

/** A new flow's file name, from the name it was given: letters, digits and dashes only. */
export function flowFileName(name: string): string | undefined {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  return slug ? `${slug}.yaml` : undefined;
}

/** A new flow's text: its top comment (Fluxon shows its first paragraph), the app's id, and one step. */
export function flowTemplate(name: string, appId: string): string {
  // No quote or backslash: the tab reads the name line as it stands, without unescaping it.
  const shown = name.replace(/[\r\n]+/g, ' ').replace(/["\\]/g, '').trim();

  return [
    '# Say here, in a sentence or two, what this flow checks: the Tests tab shows this paragraph beside it.',
    `appId: ${appId}`,
    `name: ${JSON.stringify(shown)}`,
    '# tags: [smoke]',
    '---',
    '- launchApp',
    '',
  ].join('\n');
}

/** The largest flow the viewer reads or writes: a Maestro flow is a page of YAML, not megabytes. */
const FlowBytes = 512 * 1024;

/**
 * Where one of the project's flows is (2026-12-11, for the viewer): an app's tests folder and a
 * file listed in it, as Devices' openFlow checks. Nothing else in the project can be read or
 * written through the viewer.
 */
function flowPath(appKey: unknown, file: unknown): string {
  const { tests, dir } = projectApps();
  const suite = tests.find((candidate) => candidate.app === appKey);

  if (!dir || !suite || typeof file !== 'string' || !suite.flows.some((flow) => flow.file === file)) {
    throw new Error("Not one of the project's flows");
  }

  return join(dir, suite.folder, file);
}

export function readFlow(appKey: unknown, file: unknown): string {
  const path = flowPath(appKey, file);

  if (statSync(path).size > FlowBytes) {
    throw new Error('That flow is too large to show here');
  }

  return readFileSync(path, 'utf8');
}

export function saveFlow(appKey: unknown, file: unknown, text: unknown): void {
  const path = flowPath(appKey, file);

  if (typeof text !== 'string' || Buffer.byteLength(text) > FlowBytes) {
    throw new Error('Expected the flow as text');
  }

  writeFileSync(path, text);

  // The checkout changed too: the code bar and the tab's branch see an uncommitted file.
  const root = currentRoot() ?? '';

  publish('flows.changed', { root });
  publish('checkout.changed', { root });
}

/**
 * Writes a new flow into an app's tests folder, never over a file that's there (`wx`);
 * returns its path. Only an app with tests, and a name that makes a file name.
 */
export function newFlow(appKey: unknown, name: unknown): string {
  const { apps, tests, dir } = projectApps();
  const suite = typeof appKey === 'string' ? tests.find((each) => each.app === appKey) : undefined;
  const app = apps.find((each) => each.key === suite?.app);
  const file = typeof name === 'string' && name.length <= 80 ? flowFileName(name) : undefined;

  if (!suite || !app || !dir || !file) {
    throw new Error('Not a flow name for an app with tests');
  }

  const appId = app.android?.id ?? app.ios?.id ?? 'com.example.app';
  const folder = join(dir, suite.folder);
  const path = join(folder, file);

  mkdirSync(folder, { recursive: true });

  try {
    writeFileSync(path, flowTemplate(name as string, appId), { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`${suite.folder}/${file} is there already`);
    }

    throw error;
  }

  publish('flows.changed', { root: currentRoot() ?? '' });

  return path;
}

/** A commit as a page may name one: hex only, so it can't be an option or a range. */
export const CommitPattern = /^[0-9a-f]{4,40}$/;

/** The commits after `from` up to `to`, newest first, as `git log --oneline` gives them; at most 50. */
export async function compare(from: unknown, to: unknown): Promise<{ hash: string; subject: string }[]> {
  if (typeof from !== 'string' || typeof to !== 'string' || !CommitPattern.test(from) || !CommitPattern.test(to)) {
    throw new Error('Not a commit');
  }

  const root = currentRoot();

  if (!root) {
    throw new Error('No project');
  }

  const found = await run('git', ['-C', root, 'log', '--oneline', '--no-decorate', '-n', '50', `${from}..${to}`], { timeoutMs: 15_000 });

  if (found.code !== 0) {
    throw new Error(found.stderr.trim() || `git log ${from}..${to} failed`);
  }

  return found.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => /^([0-9a-f]+) (.*)$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ hash: match[1]!, subject: match[2]! }));
}
