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
  revealCapture: 'tests:reveal-capture',
  saveFrame: 'tests:save-frame',
  saveWalkthrough: 'tests:save-walkthrough',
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
  readonly steps?: readonly { readonly ms: number; readonly label: string; readonly status?: 'passed' | 'failed' | 'skipped' | 'warned' | 'other' }[];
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
  revealCapture(fileOrId: string): Promise<void>;

  /** A frame of a recording, as a PNG, into Downloads/Fluxon/screenshots; returns the file. */
  saveFrame(png: string, name: string, deviceName?: string): Promise<string>;

  /** A walkthrough made in the window, into Downloads/Fluxon/walkthroughs; returns the file. */
  saveWalkthrough(bytes: Uint8Array, extension: 'mp4' | 'webm' | 'html', name: string, deviceName?: string): Promise<string>;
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
  revealCapture: (fileOrId) => invoke(TestsChannels.revealCapture, fileOrId) as Promise<void>,
  saveFrame: (png, name, deviceName) => invoke(TestsChannels.saveFrame, png, name, deviceName) as Promise<string>,
  saveWalkthrough: (bytes, extension, name, deviceName) => invoke(TestsChannels.saveWalkthrough, bytes, extension, name, deviceName) as Promise<string>,
});
