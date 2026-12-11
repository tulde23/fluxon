/**
 * The Tests tab's bridge and data (2026-12-10). Free of Node and React, like every api.ts.
 *
 * Tests left the Devices tool rail for a tab of its own: an app's Maestro flows down one side,
 * the devices across, many run at once, and each run kept (its folder's `run.json`), so a
 * flow that fails only sometimes shows as flaky. A run is still a `fluxon` job (Builds'
 * `startProject`, kind `test`), one per device; this module is what reads them back.
 */
import type { Transport } from '../../shared/module.ts';
import type { FlowSummary, RunReport } from '../../project/maestro.ts';

export type { FlowSummary, RunReport };

export const TestsChannels = {
  suites: 'tests:suites',
  history: 'tests:history',
  report: 'tests:report',
  recording: 'tests:recording',
  reveal: 'tests:reveal',
  openFile: 'tests:open-file',
  saveShots: 'tests:save-shots',
  keep: 'tests:keep',
  shotUrl: 'tests:shot-url',
  captures: 'tests:captures',
  captureMedia: 'tests:capture-media',
  updateCapture: 'tests:update-capture',
  deleteCapture: 'tests:delete-capture',
  deleteCaptures: 'tests:delete-captures',
  deleteRuns: 'tests:delete-runs',
  revealCapture: 'tests:reveal-capture',
  saveFrame: 'tests:save-frame',
  saveWalkthrough: 'tests:save-walkthrough',
  copyImage: 'tests:copy-image',
  openCapture: 'tests:open-capture',
  capturesProject: 'tests:captures-project',
  newFlow: 'tests:new-flow',
  readFlow: 'tests:read-flow',
  saveFlow: 'tests:save-flow',
  compare: 'tests:compare',
} as const;

/** A capture as the library lists it (engine/captures.ts), with a URL the page can show it by. */
export interface CaptureItem {
  readonly id: string;
  readonly kind: 'video' | 'screenshot' | 'walkthrough' | 'folder';
  readonly source: 'hand' | 'test';
  readonly name: string;
  readonly at: string;
  readonly size: number;
  readonly deviceName?: string;
  readonly platform?: 'android' | 'ios';
  readonly kept?: boolean;
  readonly run?: string;
  readonly url?: string;
  readonly steps?: readonly { readonly ms: number; readonly label: string; readonly status?: 'passed' | 'failed' | 'skipped' | 'warned' | 'other'; readonly x?: number; readonly y?: number }[];

  /** A video's (a recording's, an MP4 or WebM walkthrough's) URL: `url` stays for pictures only, which an <img> can show. */
  readonly videoUrl?: string;

  /** A test run's recording: how its flows came out. */
  readonly result?: 'passed' | 'failed' | 'flaky';

  /** A file's kind, as its badge says it: `PNG`, `MP4`, `GIF`, `HTML`. */
  readonly format?: string;

  /** A Diagnostics capture's folder: how many files it holds. */
  readonly files?: number;
}

/** An app's flows: its key, its tests folder, each flow described, and where its screenshots are saved. */
export interface Suite {
  readonly app: string;
  readonly folder: string;
  readonly flows: readonly FlowSummary[];
  readonly screenshots?: string;

  /** Whether the app has an Android side and an iOS side: which devices can run it. */
  readonly android: boolean;
  readonly ios: boolean;

  /** A watch app (Wear, or an Android app whose version codes start a watch's range): runs on watches, not phones. */
  readonly watch: boolean;

  /** fluxon.yaml's `biometrics: match`: Face ID and Touch ID pass on a simulator while it runs. */
  readonly biometrics: boolean;
}

/** One flow's result in a run. */
export interface RunCase {
  readonly name: string;
  readonly ok: boolean;
  readonly message?: string;
  readonly seconds?: number;
  readonly flaky?: boolean;
}

/** A run as the history keeps it: one device, one app, some or all of its flows. */
export interface TestRun {
  /** Its folder's name, which every call about it uses: never a path. */
  readonly id: string;

  /** The job that ran it, while Fluxon still holds it (its log, Cancel). */
  readonly job: string;
  readonly app: string;
  readonly serial: string;
  readonly platform: 'android' | 'ios';
  readonly deviceName?: string;
  readonly flows?: readonly string[];
  readonly tags?: readonly string[];
  readonly commit?: string;
  readonly from: 'window' | 'cli';
  readonly status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly cases: readonly RunCase[];
  readonly recording: boolean;
  readonly kept?: boolean;

  /** The runs started together, one per device (the Run view); absent for a run alone. */
  readonly batch?: string;

  /** The run asked for a screenshot of every step: the player cuts them from its recording. */
  readonly stepShots?: boolean;
}

/** A commit between the last pass and a failure, as `git log --oneline` gives it. */
export interface CommitLine {
  readonly hash: string;
  readonly subject: string;
}

/** A run's recording: its parts as the page plays them, and when each started on the clock its steps use. */
export interface RunRecording {
  readonly platform: 'android' | 'ios';
  readonly parts: readonly { readonly url: string; readonly startedAt: number }[];
}

/**
 * Whether a flow is flaky over a run history: it both passed and failed on one commit and
 * device, or passed only on a retry. One failing every time since a commit is failing, not flaky.
 */
export function flakiness(runs: readonly TestRun[], flow: string): 'flaky' | 'failing' | 'passing' | 'unknown' {
  const results = runs.flatMap((run) => run.cases.filter((found) => found.name === flow).map((found) => ({ run, found })));

  if (results.length === 0) {
    return 'unknown';
  }

  if (results.some(({ found }) => found.flaky)) {
    return 'flaky';
  }

  const byPlace = new Map<string, Set<boolean>>();

  for (const { run, found } of results) {
    const key = `${run.commit ?? '?'}|${run.serial}`;
    const seen = byPlace.get(key) ?? new Set<boolean>();

    seen.add(found.ok);
    byPlace.set(key, seen);
  }

  if ([...byPlace.values()].some((seen) => seen.size > 1)) {
    return 'flaky';
  }

  // Newest first: the latest result says whether it's failing now.
  return results[0]!.found.ok ? 'passing' : 'failing';
}

/** What a delete removed, and what it couldn't (by name or id). */
export interface Deleted {
  readonly deleted: number;
  readonly failed: readonly string[];
}

export interface TestsApi {
  /** The project's apps with tests, and their flows. */
  suites(): Promise<readonly Suite[]>;

  /** The project's runs, newest first, from their folders: they outlast a restart, and include the CLI's. */
  history(): Promise<readonly TestRun[]>;

  /** A run's report, laid out (maestro.ts `readRunReport`): null when Maestro wrote none. */
  report(runId: string): Promise<RunReport | null>;

  /** A run's recording, or null when it kept none. */
  recording(runId: string): Promise<RunRecording | null>;

  /** Opens the run's folder. */
  reveal(runId: string): Promise<void>;

  /** Opens a file of a run's (a log, a screenshot) in its own app; only inside that run's folder. */
  openFile(runId: string, path: string): Promise<void>;

  /** Copies the run's flows' screenshots into the app's `screenshots:` folder, or one chosen. */
  saveShots(runId: string, choose: boolean): Promise<{ readonly folder: string; readonly count: number } | null>;

  /** A screenshot of a run's, as a URL the page can show: only one inside that run's folder. */
  shotUrl(runId: string, path: string): Promise<string>;

  /** Keeps (or stops keeping) a run's recording past the days it would otherwise stay. */
  keep(runId: string, kept: boolean): Promise<void>;

  /** The captures library: this project's, newest first. Tests and Devices both show it. */
  captures(): Promise<readonly CaptureItem[]>;

  /** A capture's recording as the player plays it. */
  captureMedia(id: string): Promise<RunRecording | null>;
  updateCapture(id: string, change: { readonly name?: string; readonly kept?: boolean }): Promise<void>;

  /** Deletes a capture's file: only one Fluxon made, in its own folders. */
  deleteCapture(id: string): Promise<void>;

  /** Several captures at once; what couldn't go comes back by id. */
  deleteCaptures(ids: readonly string[]): Promise<Deleted>;

  /** Runs, each its whole folder (report, screenshots, recording); never one still running. */
  deleteRuns(names: readonly string[]): Promise<Deleted>;
  revealCapture(fileOrId: string): Promise<void>;

  /** A frame of a recording, as a PNG, into Downloads/Fluxon/screenshots; returns the file. */
  saveFrame(png: string, name: string, deviceName?: string): Promise<string>;

  /** A walkthrough made in the window, into Downloads/Fluxon/walkthroughs; returns the file. */
  saveWalkthrough(bytes: Uint8Array, extension: 'mp4' | 'webm' | 'html' | 'gif', name: string, deviceName?: string): Promise<string>;

  /** Puts a picture on the clipboard: a PNG data URL the page drew, or a screenshot capture by its id. */
  copyImage(pngOrId: string): Promise<void>;

  /** Opens a capture in its own app (a picture viewer, a browser for a step-by-step page, the folder of a Diagnostics capture). */
  openCapture(id: string): Promise<void>;

  /** The tab's project's name, as the library heads its list; null outside a project. */
  capturesProject(): Promise<string | null>;

  /** Writes a new flow from a template into the app's tests folder, never over a file, and opens it; returns its file name. */
  newFlow(app: string, name: string): Promise<string>;

  /** A flow's text, for the viewer: only one of the project's flows (an app's tests folder, listed there). */
  readFlow(app: string, file: string): Promise<string>;

  /** Writes a flow the viewer edited, the same flows only. */
  saveFlow(app: string, file: string, text: string): Promise<void>;

  /** The commits after `from` up to `to` in this checkout, newest first: what changed since a flow last passed. */
  compare(from: string, to: string): Promise<readonly CommitLine[]>;
}

export const testsBridge = ({ invoke }: Transport): TestsApi => ({
  suites: () => invoke(TestsChannels.suites) as Promise<readonly Suite[]>,
  history: () => invoke(TestsChannels.history) as Promise<readonly TestRun[]>,
  report: (runId) => invoke(TestsChannels.report, runId) as Promise<RunReport | null>,
  recording: (runId) => invoke(TestsChannels.recording, runId) as Promise<RunRecording | null>,
  reveal: (runId) => invoke(TestsChannels.reveal, runId) as Promise<void>,
  openFile: (runId, path) => invoke(TestsChannels.openFile, runId, path) as Promise<void>,
  saveShots: (runId, choose) => invoke(TestsChannels.saveShots, runId, choose) as Promise<{ folder: string; count: number } | null>,
  shotUrl: (runId, path) => invoke(TestsChannels.shotUrl, runId, path) as Promise<string>,
  keep: (runId, kept) => invoke(TestsChannels.keep, runId, kept) as Promise<void>,
  captures: () => invoke(TestsChannels.captures) as Promise<readonly CaptureItem[]>,
  captureMedia: (id) => invoke(TestsChannels.captureMedia, id) as Promise<RunRecording | null>,
  updateCapture: (id, change) => invoke(TestsChannels.updateCapture, id, change) as Promise<void>,
  deleteCapture: (id) => invoke(TestsChannels.deleteCapture, id) as Promise<void>,
  deleteCaptures: (ids) => invoke(TestsChannels.deleteCaptures, ids) as Promise<Deleted>,
  deleteRuns: (names) => invoke(TestsChannels.deleteRuns, names) as Promise<Deleted>,
  revealCapture: (fileOrId) => invoke(TestsChannels.revealCapture, fileOrId) as Promise<void>,
  saveFrame: (png, name, deviceName) => invoke(TestsChannels.saveFrame, png, name, deviceName) as Promise<string>,
  saveWalkthrough: (bytes, extension, name, deviceName) => invoke(TestsChannels.saveWalkthrough, bytes, extension, name, deviceName) as Promise<string>,
  copyImage: (pngOrId) => invoke(TestsChannels.copyImage, pngOrId) as Promise<void>,
  openCapture: (id) => invoke(TestsChannels.openCapture, id) as Promise<void>,
  capturesProject: () => invoke(TestsChannels.capturesProject) as Promise<string | null>,
  newFlow: (app, name) => invoke(TestsChannels.newFlow, app, name) as Promise<string>,
  readFlow: (app, file) => invoke(TestsChannels.readFlow, app, file) as Promise<string>,
  saveFlow: (app, file, text) => invoke(TestsChannels.saveFlow, app, file, text) as Promise<void>,
  compare: (from, to) => invoke(TestsChannels.compare, from, to) as Promise<readonly CommitLine[]>,
});
