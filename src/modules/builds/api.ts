/**
 * The builds module's bridge. Free of Node and React, like every api.ts.
 */
import type { Transport } from '../../shared/module.ts';
import type { MachineId } from '../../shared/types.ts';
import type { FailureReason } from './failure.ts';
import type { PullReport } from './pull.ts';
import type { BuiltBundle, RecipeId, RecipeOptions } from './recipes.ts';

export type { PullOutcome, PullReport } from './pull.ts';

/**
 * What `start` throws for a signing recipe started without a password when Keylo
 * doesn't have it either: the window then asks, as it always did.
 */
export const PasswordNeeded = 'FLUXON_PASSWORD_NEEDED';

export const BuildsChannels = {
  code: 'builds:code',
  gradleDaemons: 'builds:gradle-daemons',
  stopGradle: 'builds:stop-gradle',
  matchMac: 'builds:match-mac',
  pull: 'builds:pull',
  discardAndPull: 'builds:discard-and-pull',
  start: 'builds:start',
  uploadAgain: 'builds:upload-again',
  cancel: 'builds:cancel',
  dismiss: 'builds:dismiss',
  jobs: 'builds:jobs',
  artifacts: 'builds:artifacts',
  suggestTag: 'builds:suggest-tag',
  setVersion: 'builds:set-version',
  projectRecipes: 'builds:project-recipes',
  startProject: 'builds:start-project',
  history: 'builds:history',
  historyLog: 'builds:history-log',
  clearHistory: 'builds:clear-history',
  outputs: 'builds:outputs',
  revealOutput: 'builds:reveal-output',
  deleteOutputs: 'builds:delete-outputs',
} as const;

/** Build output, a stream. A job's changes are the `job.changed` application event. */
export const BuildsEvents = {
  output: 'builds:output',
} as const;

/** Which code a machine would build. */

export interface CodeState {
  readonly machine: MachineId;
  readonly reachable: boolean;
  readonly error?: string;
  readonly branch?: string;
  /**
   * The full commit id, never git's shortened one: `--short` is as long as that
   * repository needs to stay unambiguous, so the same commit came back as `2d5eab3` on
   * this PC and `2d5eab31` on the Mac, and the window said they differed. Compared in
   * full; shortened only for display, by `shortCommit`.
   */
  readonly commit?: string;
  readonly subject?: string;

  /** Files changed and not committed. */
  readonly dirty?: number;

  /** This PC only: commits not yet on the remote, or null when there is no upstream. */
  readonly unpushed?: number | null;

  /** `expo.version` in that checkout: what App Store Connect and Play would be sent. */
  readonly version?: string;
}

/** What raising the version did: whether main and both machines are on it, and what happened. */
export interface VersionChange {
  readonly ok: boolean;
  readonly lines: readonly string[];

  /** Main takes changes only by pull request: the one opened for the version (2026-12-15). */
  readonly pullRequest?: { readonly url: string; readonly autoMerge: boolean };
}

export type JobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

/**
 * What a job built from `fluxon.yaml` runs (2026-11-24): an app's Android variant through
 * Fluxon's own build (src/project/androidBuild.ts), or one of the project's `recipes`.
 */
/** What an Android build is asked to do beyond Gradle (androidBuild.ts `AndroidOptions`). */
export interface AndroidRunOptions {
  readonly prebuild?: boolean;
  readonly bump?: boolean;
  readonly upload?: boolean;
  readonly push?: boolean;
}

export const AndroidRunOptionIds = ['prebuild', 'bump', 'upload', 'push'] as const;

/**
 * Where an Android build runs (2026-12-02, macAndroid.ts): this PC, the Mac, or the Mac
 * when this PC is busy (Auto). iOS always builds on the Mac.
 */
export const BuildOnIds = ['local', 'mac', 'auto'] as const;
export type BuildOn = (typeof BuildOnIds)[number];

/** What an iOS build is asked to do beyond Xcode (iosBuild.ts `IosOptions`, 2026-11-30). */
export interface IosRunOptions {
  readonly prebuild?: boolean;
  readonly bump?: boolean;
  readonly upload?: boolean;
  readonly push?: boolean;
}

export const IosRunOptionIds = ['prebuild', 'bump', 'upload', 'push'] as const;

export type IosRunVariant = 'simulator' | 'simulator-release' | 'testflight';

export type ProjectRun =
  | { readonly kind: 'android'; readonly app: string; readonly variant: 'debug' | 'release' | 'bundle'; readonly options?: AndroidRunOptions; readonly on?: BuildOn }
  | { readonly kind: 'ios'; readonly app: string; readonly variant: IosRunVariant; readonly options?: IosRunOptions }
  | { readonly kind: 'recipe'; readonly name: string }
  | {
      readonly kind: 'test';
      readonly app?: string;
      readonly device: string;
      readonly flow?: string;
      readonly platform?: 'ios';

      /** Several flows by file, or only those with these tags (2026-12-10); the whole folder when neither. */
      readonly flows?: readonly string[];
      readonly tags?: readonly string[];

      /** Run a failed flow once more; one that passes then is flaky (maestro.ts `withRetry`). */
      readonly retry?: boolean;

      /** Clear the app's data before the run (Android: `pm clear`). */
      readonly clearState?: boolean;

      /** Record the device's screen while it runs: keep the video only when a flow failed, or always. */
      readonly record?: 'failed' | 'all';

      /** The device's name as the window knows it, for the run's history. */
      readonly name?: string;

      /** The runs started together, one per device (the Tests tab's Run view); a run alone has none. */
      readonly batch?: string;

      /** A screenshot of every step, cut from the recording by the player: needs `record: 'all'`. */
      readonly stepShots?: boolean;

      /** Face ID and Touch ID pass on a simulator for this run, over the app's `biometrics:`. */
      readonly biometrics?: boolean;
    };

/** A test run's results (project/maestro.ts): each flow's, and where its report and screenshots are. */
export interface TestResults {
  readonly folder: string;
  readonly cases: readonly { readonly name: string; readonly ok: boolean; readonly message?: string; readonly seconds?: number; readonly flaky?: boolean }[];

  /** Whether the run kept a recording of the device's screen (its folder's `recording/`). */
  readonly recording?: boolean;
}

/** A job's recipe: one of `orb`'s (recipes.ts), or `fluxon` for one run from `fluxon.yaml`. */
export type JobRecipe = RecipeId | 'fluxon';

/** Whether a job is one of `orb`'s recipes, which recipes.ts describes. */
export const isOrbRecipe = (recipe: JobRecipe): recipe is RecipeId => recipe !== 'fluxon';

/** The Builds tab's list for this window's project, from its `fluxon.yaml`. */
export interface ProjectRecipes {
  /** Its `fluxon.yaml`, or null when it has none; `problems` counts its errors. */
  readonly file: string | null;
  readonly problems: number;
  readonly apps: readonly {
    readonly key: string;
    readonly framework: string;
    readonly android?: {
      readonly id: string;
      readonly signer: 'keylo' | 'local' | 'project';
      readonly key?: string;

      /** The Play track an upload goes to, when fluxon.yaml names a Play key. */
      readonly track?: string;

      /** Whether the version code comes from the store (`versions.numbers: store`). */
      readonly storeNumbers: boolean;
    };
    readonly ios?: {
      readonly id: string;
      readonly scheme: string;

      /** Where its App Store Connect key is: a Keylo name, parts named one by one, or none. */
      readonly key: 'keylo' | 'parts' | 'none';
      readonly keyName?: string;

      /** Whether the build number comes from App Store Connect (`versions.numbers: store`). */
      readonly storeNumbers: boolean;
    };
  }[];
  readonly recipes: readonly { readonly name: string; readonly run: string; readonly platform: 'android' | 'ios' }[];

  /** Whether the project still has Orbit's `orb`, whose recipes the tab also offers. */
  readonly orb: boolean;

  /** Whether the project has a checkout on the Mac, so its Android builds can run there. */
  readonly mac: boolean;
}

export interface Job {
  readonly id: string;
  readonly recipe: JobRecipe;

  /** For a `fluxon` job, what it runs. */
  readonly run?: ProjectRun;

  /** The project's folder it builds; every window hears every job and shows its own project's. */
  readonly project?: string;
  readonly machine: MachineId;

  /** The command as run, for the header and for copying: never holds a password. */
  readonly command: string;
  readonly status: JobStatus;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly exitCode?: number;

  /**
   * A Play bundle job that built its bundle and then failed, with the bundle still in
   * `dist/`: what Upload again sends. Only then; a job that failed before the bundle
   * existed, or whose upload went through and a later step failed, has none.
   */
  readonly bundle?: BuiltBundle;

  /** A test run's results, once its report is read; absent while it runs, or when Maestro wrote none. */
  readonly tests?: TestResults;
}

/**
 * What a finished build's log said, kept with it in the history (history.ts `summarize`,
 * 2026-12-10), so the History table can say more than the exit code: which version and code
 * it built, whether Auto sent it to the Mac, whether it went to a store and its number to
 * main, and why an upload was refused. Read from Fluxon's own lines; anything not said is absent.
 */
export interface BuildSummary {
  /** Where it was started: this window, or `fluxon build` in a terminal. */
  readonly from?: 'window' | 'cli';

  /** The app version in the checkout when it finished (`versions.marketing`). */
  readonly version?: string;

  /** The version code (Android) or build number (iOS) it set or kept. */
  readonly number?: string;

  /** Started as Auto, so the machine was chosen for it. */
  readonly auto?: boolean;

  /** The store track it reached: a Play track, or `testflight`. */
  readonly uploaded?: string;

  /** Its number was pushed to main (or main already had it). */
  readonly pushed?: boolean;

  /** Why an upload didn't go: Play's or App Store Connect's own words. */
  readonly refused?: string;

  /** Why a failed build failed, read from its log when it ended (failure.ts): kept after the log is pruned. */
  readonly reason?: FailureReason;

  /** Its steps, as Fluxon announced them, in order. */
  readonly steps?: readonly string[];

  /** Whether its log was kept on disk (the newest builds' are). */
  readonly log?: boolean;
}

/** The builds whose whole log is kept on disk, newest first (history.ts): a log can be 20,000 lines. */
export const LogsKept = 40;

/** A build as the history keeps it: the job, and what its log said. */
export type HistoryBuild = Job & { readonly summary?: BuildSummary };

/** How old a build must be for Clear history to take it (2026-12-11): the History page's menu. */
export const ClearAges = ['day', 'week', 'twoWeeks', 'month', 'all'] as const;
export type ClearAge = (typeof ClearAges)[number];

const Day = 24 * 3600 * 1000;
const ClearAgeMs: Record<ClearAge, number> = { day: Day, week: 7 * Day, twoWeeks: 14 * Day, month: 30 * Day, all: 0 };

export const isClearAge = (value: unknown): value is ClearAge => typeof value === 'string' && (ClearAges as readonly string[]).includes(value);

/**
 * The builds Clear history takes: the ones the project's History shows (its own, and those
 * naming no project), started more than `age` before `now`. The page counts with this and main
 * deletes with it, so the count asked about is the count removed.
 */
export function buildsToClear<T extends Pick<Job, 'project' | 'startedAt'>>(builds: readonly T[], project: string | undefined, age: ClearAge, now: number): T[] {
  return olderThan(
    builds.filter((job) => !job.project || job.project === project),
    age,
    now,
  );
}

/** The builds started more than `age` before `now` (all of them for `all`). */
export function olderThan<T extends Pick<Job, 'startedAt'>>(builds: readonly T[], age: ClearAge, now: number): T[] {
  return builds.filter((job) => isOlder(job.startedAt, age, now));
}

/** Whether a time (ISO) is more than `age` before `now`; always for `all`. */
export const isOlder = (iso: string, age: ClearAge, now: number): boolean => age === 'all' || Date.parse(iso) < now - ClearAgeMs[age];

/** What Delete or Clear outputs came to: how many files were deleted, and the names of any that weren't. */
export interface DeletedOutputs {
  readonly deleted: number;
  readonly failed: readonly string[];
}

/**
 * A file a build made, as the History view's Outputs list shows it: an APK or a simulator
 * build Devices would offer (and to which running devices), or a Play bundle in `dist/`.
 */
export interface BuildOutput {
  /** Its path on the machine that holds it: what Install and Show in folder name. */
  readonly id: string;
  readonly file: string;
  readonly machine: MachineId;
  readonly platform: 'android' | 'ios';
  readonly kind: 'apk' | 'aab' | 'app';
  readonly formFactor?: string;
  readonly modified: string;
  readonly needsMetro?: boolean;
}

/** A Gradle or Kotlin daemon on this PC. Threads and start time are Windows only. */
export interface GradleDaemon {
  readonly pid: number;
  readonly kind: 'gradle' | 'kotlin';
  readonly version: string | null;
  readonly threads: number | null;
  readonly memoryMb: number;
  readonly startedAt: string | null;

  /** Its CPU since the reading before, as a share of the whole PC (0–100); null on its first reading. */
  readonly cpuPercent: number | null;

  /** The last minute or so of `cpuPercent`, oldest first (daemonStats.ts). */
  readonly history: readonly number[];

  /** Working now: above a little CPU within the last 20 seconds. */
  readonly busy: boolean;

  /** Idle this long, in seconds; null while busy. With `idleAtLeast`, Fluxon never saw it work. */
  readonly idleSeconds: number | null;
  readonly idleAtLeast: boolean;

  /** A build on this PC may be using it, so it can't be stopped now. */
  readonly locked: boolean;
}

export interface JobWithLines extends Job {
  readonly lines: readonly string[];
}

export interface OutputBatch {
  readonly jobId: string;
  readonly lines: readonly string[];
}

/**
 * The Android builds on this PC, and what the last release published.
 *
 * `apks` is every APK on disk, newest first, from the same scan the install picker
 * uses: `orb build phone` writes only Gradle's output and never `dist/`, so a card
 * reading only the release manifest went on showing yesterday's release after today's
 * build (2026-09-29). `release` is that manifest, when there is one.
 */
export interface Artifacts {
  readonly apks: readonly { file: string; modified: string; bytes: number; formFactor: 'phone' | 'watch' }[];
  readonly release: {
    readonly version?: string;
    readonly commit?: string;
    readonly branch?: string;
    readonly dirty?: boolean;
    readonly builtAt?: string;
  } | null;
}

/** The newest published release, and the tag after it. */
export interface TagSuggestion {
  readonly repo: string;
  readonly latest?: string;
  readonly next?: string;
}

export interface BuildsApi {
  code(): Promise<readonly CodeState[]>;

  /** Puts the Mac on this PC's branch, fast-forward only; refused if the Mac is dirty. */
  matchMac(): Promise<CodeState>;

  /**
   * Fetches and fast-forwards both machines, each on its own branch. Never merges or
   * rebases: a diverged branch is reported with the files a merge would conflict in, and
   * uncommitted changes in the way are named (pull.ts).
   */
  pull(): Promise<readonly PullReport[]>;

  /** Discards the uncommitted changes in exactly these files on one machine, then fast-forwards it. */
  discardAndPull(machine: MachineId, files: readonly string[]): Promise<PullReport>;

  /**
   * Starts a recipe. `password` is only for a recipe that signs on the Mac: it is
   * written to the ssh session's stdin to unlock the keychain there, and kept nowhere.
   */
  start(recipe: RecipeId, options: RecipeOptions, password?: string): Promise<Job>;

  /**
   * Sends the bundle a failed job built to Play, as a new job, without building again.
   * Only the job is named: the file is the one main remembered from that job's output,
   * so the window cannot choose what gets uploaded.
   */
  uploadAgain(jobId: string): Promise<Job>;
  cancel(jobId: string): Promise<void>;

  /** Forgets a finished job, so its closed tab does not come back on a reload. */
  dismiss(jobId: string): Promise<void>;

  jobs(): Promise<readonly JobWithLines[]>;

  /** This project's finished builds, newest first, kept across restarts (history.ts). */
  history(): Promise<readonly HistoryBuild[]>;

  /** A finished build's log as the console kept it, or null when it wasn't kept. */
  historyLog(jobId: string): Promise<readonly string[] | null>;

  /** Removes this project's builds older than `age` from the history, with their logs; how many went. */
  clearHistory(age: ClearAge): Promise<number>;

  /** The Play bundles builds left in `dist/` (APKs and simulator builds come from Devices' list). */
  outputs(): Promise<readonly BuildOutput[]>;

  /** Opens the folder holding a build's output on this PC: only a file a build made. */
  revealOutput(file: string): Promise<void>;

  /**
   * Deletes build outputs on this PC (2026-12-11): each must be one Outputs lists, and none
   * while a build runs. Delete on one, or Clear outputs by age.
   */
  deleteOutputs(files: readonly string[]): Promise<DeletedOutputs>;
  /** Gradle and Kotlin daemons running on this PC, or null when they could not be listed. */
  gradleDaemons(): Promise<readonly GradleDaemon[] | null>;
  /** Stops the chosen ones; refused while a build on this PC is running. The number stopped. */
  stopGradle(pids: readonly number[]): Promise<number>;
  artifacts(): Promise<Artifacts | null>;
  suggestTag(): Promise<TagSuggestion>;

  /** Pushes a higher `expo.version` to main, then moves this PC and the Mac onto it. */
  setVersion(version: string): Promise<VersionChange>;

  /** This project's recipes from its `fluxon.yaml`. */
  projectRecipes(): Promise<ProjectRecipes>;

  /** Starts one of them as a job. A signing iOS build takes the Mac's password (PasswordDialog), or Keylo's. */
  startProject(run: ProjectRun, password?: string): Promise<Job>;
  onOutput(listener: (batch: OutputBatch) => void): () => void;
}

const C = BuildsChannels;

export const buildsBridge = ({ invoke, on }: Transport): BuildsApi => ({
  code: () => invoke(C.code) as Promise<readonly CodeState[]>,
  matchMac: () => invoke(C.matchMac) as Promise<CodeState>,
  pull: () => invoke(C.pull) as Promise<readonly PullReport[]>,
  discardAndPull: (machine, files) => invoke(C.discardAndPull, machine, files) as Promise<PullReport>,
  start: (recipe, options, password) => invoke(C.start, recipe, options, password) as Promise<Job>,
  uploadAgain: (jobId) => invoke(C.uploadAgain, jobId) as Promise<Job>,
  cancel: (jobId) => invoke(C.cancel, jobId) as Promise<void>,
  dismiss: (jobId) => invoke(C.dismiss, jobId) as Promise<void>,
  jobs: () => invoke(C.jobs) as Promise<readonly JobWithLines[]>,
  history: () => invoke(C.history) as Promise<readonly HistoryBuild[]>,
  historyLog: (jobId) => invoke(C.historyLog, jobId) as Promise<readonly string[] | null>,
  clearHistory: (age) => invoke(C.clearHistory, age) as Promise<number>,
  outputs: () => invoke(C.outputs) as Promise<readonly BuildOutput[]>,
  revealOutput: (file) => invoke(C.revealOutput, file) as Promise<void>,
  deleteOutputs: (files) => invoke(C.deleteOutputs, files) as Promise<DeletedOutputs>,
  gradleDaemons: () => invoke(C.gradleDaemons) as Promise<readonly GradleDaemon[] | null>,
  stopGradle: (pids) => invoke(C.stopGradle, pids) as Promise<number>,
  artifacts: () => invoke(C.artifacts) as Promise<Artifacts | null>,
  suggestTag: () => invoke(C.suggestTag) as Promise<TagSuggestion>,
  setVersion: (version) => invoke(C.setVersion, version) as Promise<VersionChange>,
  projectRecipes: () => invoke(C.projectRecipes) as Promise<ProjectRecipes>,
  startProject: (run, password) => invoke(C.startProject, run, password) as Promise<Job>,
  onOutput: (listener) => on(BuildsEvents.output, (payload) => listener(payload as OutputBatch)),
});

/**
 * One of Fluxon's step lines: `fluxon: gradle`, `fluxon: hook beforeBuild` in a job, or
 * `── gradle` as `fluxon build` prints it in a terminal; never a sentence.
 */
const StepLine = /^(?:fluxon:|──) ([\w@./+()-]+(?: [\w@./+()$-]+){0,6})$/;

/**
 * Fluxon's narration in the same shape as a step (2026-12-11): the Mac's script says both with
 * `fluxon: `, but a step is an instruction (`archive`, `export`) and narration says what
 * happened (`built /Users/…/App.ipa`, `archived 1.2 (40)`, `the upload failed`).
 */
const Narration = /^(?:built|archived|uploaded|pushed|moved|moving|deleted|deleting|copying|recording|building|the|this|no|main|up|a|an|another|could|couldn't)\b/i;

/** The step a log line announces, or undefined: what a lane and the History table call "step". */
export function stepName(line: string): string | undefined {
  const found = StepLine.exec(line.trim());

  return found && !found[1]!.endsWith('.') && !Narration.test(found[1]!) ? found[1] : undefined;
}

/** A commit id as people read it: the first seven characters, the same on every machine. */
export const shortCommit = (commit: string | undefined): string => (commit ? commit.slice(0, 7) : '?');
