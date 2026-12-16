/**
 * Running `orb` builds on either machine, and knowing which code each would build.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, freemem, homedir, tmpdir, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { macCheckout, MacPath, macHost, NoMacCheckout, onFinished, onLines, requireMacCheckout, run, runShellOnMac, shellQuote, SshOptions, text } from '../../engine/exec.ts';
import { refreshWindowsEnv } from '../../engine/windowsEnv.ts';
import { type AndroidPlan, type BuildStep, builtOutputs, type PlanProblem, planAndroidBuild, putBackVersion } from '../../project/androidBuild.ts';
import { type IosPlan, type IosPlanProblem, type IosSecrets, iosCommand, iosScript, planIosBuild, prepareIos } from '../../project/iosBuild.ts';
import { type BusyReason, busyReason, cpuBusy, macAndroidScript, MacAndroidTools, macOutput, missesEmulator, OutputMarker, AbiMarker, type PcLoad, SigningFiles } from '../../project/macAndroid.ts';
import { findKeylo } from '../../project/keylo.ts';
import { describeFlows, maestroCommand, planTests, readJunit, type RecordWhen, type TestCase, testLines, type TestsPlan, type TestsProblem, withRetry } from '../../project/maestro.ts';
import { adbPath } from '../../engine/android.ts';
import { dropRecording, type RunRecorder, startRunRecording } from '../../engine/runRecorder.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';
import { currentVersion, type VersionEdit, versionEdits, versionIn } from '../../project/versionFiles.ts';
import { openedLines, openPullRequest, pullRequestAsked } from './pullRequest.ts';
import { currentProject, inProject } from '../../engine/projectScope.ts';
import { projectName } from '../../engine/projects.ts';
import { repoRoot, repoSetting } from '../../engine/repo.ts';
import { isToolTag } from '../../shared/release.ts';
import type { MachineId } from '../../shared/types.ts';
import { discardAndPull, type GitRunner, pull as pullCheckout, type PullReport } from './pull.ts';
import { androidBuilds } from '../devices/app.ts';
import { AndroidRunOptionIds, type AndroidRunOptions, type Artifacts, type BuildOn, type CodeState, type GradleDaemon, isOrbRecipe, type Job, type JobWithLines, type ProjectRecipes, type ProjectRun, type TagSuggestion, type TestResults, type VersionChange } from './api.ts';
import { type DaemonReading, DaemonTracker, psSeconds } from './daemonStats.ts';
import {
  type BuiltBundle,
  builtBundleIn,
  isAppVersion,
  isBundleFile,
  isTag,
  nextTag,
  orbArgs,
  type RecipeId,
  type RecipeOptions,
  Recipes,
  stopsGradleFirst,
  stripAnsi,
  uploadArgs,
  uploadRecipeFor,
} from './recipes.ts';
import { ownScript } from './ownScript.ts';

const git = (args: string[]) => run('git', ['-C', repoRoot(), ...args], { timeoutMs: 20_000 });

export async function localCode(): Promise<CodeState> {
  const [branch, commit, subject, status, upstream] = await Promise.all([
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['rev-parse', 'HEAD']),
    git(['log', '-1', '--format=%s']),
    git(['status', '--porcelain']),
    git(['rev-list', '--count', '@{u}..HEAD']),
  ]);

  return {
    machine: 'local',
    reachable: branch.code === 0,
    error: branch.code === 0 ? undefined : branch.stderr.trim(),
    branch: text(branch).trim(),
    commit: text(commit).trim(),
    subject: text(subject).trim(),
    dirty: text(status).split('\n').filter(Boolean).length,
    unpushed: upstream.code === 0 ? Number(text(upstream).trim()) : null,
    version: localVersion(),
  };
}

/**
 * Where this project writes its version (versionFiles.ts): from its fluxon.yaml, or
 * Orbit's places for a project without one (or with errors in it).
 */
function projectVersionEdits(): VersionEdit[] {
  const root = repoRoot();
  const file = join(root, ProjectFileName);

  return versionEdits(existsSync(file) ? readProject(file).project : undefined, root);
}

/** The project's version in this checkout, or undefined when it cannot be read. */
function localVersion(): string | undefined {
  return currentVersion(projectVersionEdits(), repoRoot());
}

/** What the Mac prints before the version file's text, which follows it whole. */
const VersionMark = '--fluxon-version-file--';

export async function macCode(): Promise<CodeState> {
  const edit = projectVersionEdits()[0];
  const result = await runShellOnMac(
    `cd ${requireMacCheckout()} && git rev-parse --abbrev-ref HEAD && git rev-parse HEAD && git log -1 --format=%s `
      + `&& git status --porcelain | wc -l${edit ? ` && echo ${VersionMark} && { cat ${shellQuote(edit.file)} 2>/dev/null; true; }` : ''}`,
    { timeoutMs: 20_000 },
  );
  const [head = '', file = ''] = text(result).split(`${VersionMark}\n`);
  const [branch, commit, subject, dirty] = head.trim().split('\n');
  const version = edit ? versionIn(file, edit) : undefined;

  if (result.code !== 0 || !branch) {
    return { machine: 'mac', reachable: false, error: result.stderr.trim() || 'Could not read the repository on the Mac' };
  }

  return { machine: 'mac', reachable: true, branch, commit, subject, dirty: Number(dirty?.trim() ?? 0), version };
}

/** Each machine's code: this PC's, and the Mac's when this project has a checkout there. */
export const allCode = (): Promise<CodeState[]> => Promise.all(macCheckout() === undefined ? [localCode()] : [localCode(), macCode()]);

/** Each machine's git, for pull.ts: `git -C` here, `cd <repo> && git …` on the Mac. */
const gitOn = (machine: MachineId): GitRunner => async (args) => {
  const result = machine === 'local'
    ? await run('git', ['-C', repoRoot(), ...args], { timeoutMs: 120_000 })
    : await runShellOnMac(`cd ${requireMacCheckout()} && git ${args.map(shellQuote).join(' ')}`, { timeoutMs: 120_000 });

  return { code: result.code, out: text(result), err: result.stderr };
};

/** Whether a job reads the Mac's checkout: an `orb` recipe that uses it, or any job run there. */
const usesMac = (job: Job): boolean => (isOrbRecipe(job.recipe) ? Recipes[job.recipe].uses.includes('mac') : job.machine === 'mac');

/** A running build reading that machine's checkout, which a pull must not move under it. */
function buildingOn(machine: MachineId): Job | undefined {
  return [...jobs.values()]
    .map((entry) => entry.job)
    .find((job) => job.status === 'running' && (machine === 'mac' ? usesMac(job) : job.machine === 'local'));
}

/** Fetch and fast-forward both machines, each on its own branch (pull.ts). */
export async function pullBoth(): Promise<PullReport[]> {
  const one = (machine: MachineId): Promise<PullReport> => {
    const building = buildingOn(machine);

    return building
      ? Promise.resolve({ machine, outcome: 'failed', detail: `Waiting for ${building.command}, which is using this checkout` })
      : pullCheckout(machine, gitOn(machine));
  };

  return Promise.all(macCheckout() === undefined ? [one('local')] : [one('local'), one('mac')]);
}

/** Discards exactly the confirmed files in the way on one machine, then fast-forwards it. */
export async function discardAndPullOn(machine: MachineId, files: readonly string[]): Promise<PullReport> {
  const building = buildingOn(machine);

  if (building) {
    throw new Error(`Waiting for ${building.command}, which is using this checkout`);
  }

  return discardAndPull(machine, gitOn(machine), files);
}

/**
 * Puts the Mac on this PC's branch at the pushed commit: fetch, check out, fast-forward.
 *
 * Refused when the Mac has uncommitted changes, which would be lost or merged into
 * something nobody meant, and when this PC's branch has commits the remote does not
 * (the Mac can only reach what was pushed; `orb sync` is for the rest). Fast-forward
 * only, so a Mac branch that has moved on its own is reported rather than overwritten.
 */
export async function matchMac(except?: string): Promise<CodeState> {
  if (macCheckout() === undefined) {
    throw new Error(NoMacCheckout);
  }

  // Moving the Mac's checkout under a build that is reading it is the collision
  // `Workspace` exists to prevent, whichever button asked for it. `except` is the Android
  // build on the Mac that asks first, which hasn't read anything yet.
  const building = [...jobs.values()].find((entry) => entry.job.status === 'running' && entry.job.id !== except && usesMac(entry.job));

  if (building) {
    throw new Error(`Waiting for ${building.job.command}, which is using the Mac's checkout`);
  }

  const local = await localCode();
  const branch = local.branch ?? '';

  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(branch) || branch === 'HEAD') {
    throw new Error('This PC is not on a branch');
  }

  if (local.unpushed === null) {
    throw new Error(`${branch} has no upstream here. Push it first, or use Sync working tree.`);
  }

  if ((local.unpushed ?? 0) > 0) {
    throw new Error(`${branch} has ${local.unpushed} unpushed commit(s). Push first, or use Sync working tree.`);
  }

  const b = shellQuote(branch);
  const result = await runShellOnMac(
    `cd ${requireMacCheckout()} && [ -z "$(git status --porcelain)" ] || { echo 'The Mac has uncommitted changes; commit or stash them there first.' >&2; exit 3; }; `
      + `git fetch --quiet origin ${b} && { git checkout --quiet ${b} 2>/dev/null || git checkout --quiet -b ${b} --track origin/${b}; } `
      + `&& git merge --ff-only --quiet origin/${b}`,
    { timeoutMs: 120_000 },
  );

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'Could not move the Mac to this branch');
  }

  return macCode();
}

/**
 * Raises the app's version on main and brings both machines onto it (set-version.cjs).
 *
 * Apple closes a version to new builds once it is approved, and refuses the upload only
 * after the whole archive (2026-10-31, twice). The version is pushed to main as one
 * commit, this PC's checkout follows, then the Mac's, so the next TestFlight builds it.
 * Refused while any build runs: both checkouts move under it.
 */
export async function setVersion(version: string): Promise<VersionChange> {
  if (!isAppVersion(version)) {
    throw new Error(`"${version}" is not a version like 1.0.2`);
  }

  const building = [...jobs.values()].find((entry) => entry.job.status === 'running');

  if (building) {
    throw new Error(`Waiting for ${building.job.command}, which is using a checkout`);
  }

  const edits = projectVersionEdits();

  if (edits.length === 0) {
    throw new Error("Fluxon can't find where this project writes its version: set versions.marketing in fluxon.yaml");
  }

  // Where the version is written goes to the script as JSON, on the Mac too, where it
  // runs from stdin with nothing of Fluxon's beside it.
  const script = ownScript('set-version.cjs');
  const where = ['--edits', JSON.stringify(edits)];
  const lines: string[] = [];
  const keep = (result: Awaited<ReturnType<typeof run>>) =>
    lines.push(...[text(result), result.stderr].join('\n').split('\n').map((part) => part.trim()).filter(Boolean));

  const pushed = await run('node', [script, 'push', version, repoRoot(), ...where], { timeoutMs: 120_000 });

  keep(pushed);

  // 1 is the push failing; 2 is only this PC not following, and the Mac still should.
  if (pushed.code === 1) {
    return { ok: false, lines };
  }

  // 3: main takes changes only by pull request, so the version is on a branch of Fluxon's and
  // neither checkout moves until it's merged. The pull request is opened here, as the owner.
  if (pushed.code === 3) {
    const ask = lines.map(pullRequestAsked).find(Boolean);

    if (!ask) {
      return { ok: false, lines };
    }

    try {
      const opened = await openPullRequest(ask);

      return { ok: true, lines: [...lines.filter((line) => !pullRequestAsked(line)), ...openedLines(opened).map((line) => line.replace(/^fluxon: /, ''))], pullRequest: opened };
    } catch (error) {
      return { ok: false, lines: [...lines, `Could not open the pull request for ${ask.branch}: ${error instanceof Error ? error.message : String(error)}. Open it on GitHub.`] };
    }
  }

  // A project with no checkout on the Mac has nothing there to move; never the default's.
  const checkout = macCheckout();

  if (checkout === undefined) {
    lines.push(`This project has no checkout on the Mac, so only this PC moved to ${version}.`);

    return { ok: pushed.code === 0, lines };
  }

  const followed = await runShellOnMac(`cd ${checkout} && node - follow ${shellQuote(version)} ${where.map(shellQuote).join(' ')}`, {
    input: readFileSync(script, 'utf8'),
    timeoutMs: 120_000,
  });

  keep(followed);

  if (followed.code === 255) {
    lines.push(`Could not reach the Mac; ${version} is on main for when it can pull.`);
  }

  return { ok: pushed.code === 0 && followed.code === 0, lines };
}

/**
 * `owner/repo` from the origin remote. Named to `gh` explicitly because origin is an
 * ssh alias (`github-personal:tulde23/orbit.git`), which `gh` cannot always map back to
 * a GitHub repository on its own.
 */
export async function repoSlug(): Promise<string> {
  const url = text(await git(['remote', 'get-url', 'origin'])).trim();
  const match = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec(url);

  if (!match) {
    throw new Error(`Cannot tell the GitHub repository from origin (${url})`);
  }

  return `${match[1]}/${match[2]}`;
}

/**
 * The environment for a `gh` call about this repository: the token of the account that
 * owns it, whichever account `gh` happens to have active.
 *
 * `gh` holds several accounts and acts as the active one, and the active one moves:
 * on 2026-09-29 it was an account that cannot see this private repository, so reading
 * the releases failed with "Could not resolve to a Repository", which reads as a typo
 * in the name rather than as the wrong account. CLAUDE.md already lists "the wrong gh
 * account active" as a way a release fails. So the owner's token is asked for by name
 * (`gh auth token --user`) and handed to these calls alone, in their environment: never
 * printed, never logged, and `gh`'s own choice of active account is left as it is.
 * With no such account signed in, the active one is used and its answer stands.
 */
export async function ghEnv(): Promise<Record<string, string>> {
  const owner = (await repoSlug()).split('/')[0] ?? '';
  const token = await run('gh', ['auth', 'token', '--user', owner], { timeoutMs: 15_000 });
  const value = text(token).trim();

  return token.code === 0 && value ? { GH_TOKEN: value } : {};
}

/** `ghEnv`, for the one caller that cannot wait: starting a job is synchronous. */
function ghEnvSync(): Record<string, string> {
  try {
    const url = execFileSync('git', ['-C', repoRoot(), 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const owner = /[:/]([^/:]+)\/[^/]+?(?:\.git)?$/.exec(url)?.[1];

    if (!owner) {
      return {};
    }

    const token = execFileSync('gh', ['auth', 'token', '--user', owner], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

    return token ? { GH_TOKEN: token } : {};
  } catch {
    return {};
  }
}

/**
 * The newest published release and the tag to suggest after it.
 *
 * Drafts are skipped: a draft's tag is not published and the next release should
 * follow the last one somebody could download. Every tag already on the remote counts
 * as taken, release or not, because `orb release` would be refused one after the
 * whole build had run.
 */
export async function suggestTag(): Promise<TagSuggestion> {
  const repo = await repoSlug();
  const [listed, remote] = await Promise.all([
    run('gh', ['release', 'list', '-R', repo, '--limit', '30', '--json', 'tagName,isDraft,createdAt'], {
      timeoutMs: 30_000,
      env: await ghEnv(),
    }),
    git(['ls-remote', '--tags', 'origin']),
  ]);

  if (listed.code !== 0) {
    throw new Error(listed.stderr.trim() || 'gh could not list the releases. Is it signed in to an account that can see the repository?');
  }

  const releases = (JSON.parse(text(listed)) as { tagName: string; isDraft: boolean; createdAt: string }[])
    // Fluxon's own releases share the repository and are not the app's (release.ts).
    .filter((release) => !release.isDraft && !isToolTag(release.tagName))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const taken = [
    ...releases.map((release) => release.tagName),
    ...text(remote)
      .split('\n')
      .map((line) => /refs\/tags\/([^\s^]+)/.exec(line)?.[1])
      .filter((tag): tag is string => Boolean(tag)),
  ];
  const latest = releases[0]?.tagName;

  return { repo, latest, next: latest ? nextTag(latest, taken) : undefined };
}

export function artifacts(): Artifacts {
  const manifest = join(repoRoot(), 'dist', 'build.json');
  const release = existsSync(manifest)
    ? (JSON.parse(readFileSync(manifest, 'utf8')) as NonNullable<Artifacts['release']>)
    : null;

  const apks = androidBuilds()
    .map((build) => ({ file: build.file, modified: build.modified, bytes: statSync(build.id).size, formFactor: build.formFactor }))
    .sort((a, b) => b.modified.localeCompare(a.modified));

  return {
    apks,
    release: release
      ? { version: release.version, commit: release.commit, branch: release.branch, dirty: release.dirty, builtAt: release.builtAt }
      : null,
  };
}

/**
 * Deletes the previous release and its tag, after `orb release` published the new one.
 *
 * Three checks before anything is deleted: both tags are real tags and not the same
 * one, the new release is visible on GitHub (so a publish that failed quietly never
 * costs the last good release), and the old one is still a release. Only the one tag
 * named is touched; older releases are left as they are.
 */
export async function pruneRelease(tag: string, previous: string, say: (line: string) => void): Promise<boolean> {
  if (!isTag(tag) || !isTag(previous) || tag === previous) {
    say(`fluxon: not pruning; "${previous}" is not a different release tag.`);

    return false;
  }

  const repo = await repoSlug();
  const env = await ghEnv();
  const published = await run('gh', ['release', 'view', tag, '-R', repo, '--json', 'tagName'], { timeoutMs: 30_000, env });

  if (published.code !== 0) {
    say(`fluxon: not pruning ${previous}; ${tag} is not visible on GitHub yet.`);

    return false;
  }

  say(`fluxon: deleting ${previous} and its tag.`);

  const deleted = await run('gh', ['release', 'delete', previous, '-R', repo, '--cleanup-tag', '--yes'], { timeoutMs: 60_000, env });

  if (deleted.code !== 0) {
    say(`fluxon: could not delete ${previous}: ${deleted.stderr.trim()}`);

    return false;
  }

  // The local tag goes too, or the next suggestion would skip a tag that no longer exists
  // anywhere that matters and `git push --tags` would bring it back.
  await git(['tag', '-d', previous]);
  say(`fluxon: deleted ${previous}.`);

  return true;
}

/**
 * Where `orb ios build --release` leaves the app, inside this project's checkout on the
 * Mac. A function, so it follows a change to the checkout in Settings → This project.
 */
const releaseApp = () => `${requireMacCheckout()}/client/ios/build/Build/Products/Release-iphonesimulator/Orbit.app`;

/**
 * Proves a no-Metro simulator build is one: the app holds a `main.jsbundle` written
 * since the job started. The Mac runs the `orb` of whatever it has checked out, and an
 * older one ignores `--release` and builds Debug, successfully, which would otherwise
 * be reported as a success and then ask for Metro when opened.
 */
async function verifyReleaseBundle(startedAt: string, say: (line: string) => void): Promise<boolean> {
  const since = Math.floor(Date.parse(startedAt) / 1000);
  const app = releaseApp();
  const result = await runShellOnMac(`B=${app}/main.jsbundle; [ -f "$B" ] && [ "$(stat -f %m "$B")" -ge ${since} ]`);

  if (result.code === 0) {
    say(`fluxon: ${app} has its JavaScript bundled in; it runs without Metro.`);

    return true;
  }

  say("fluxon: no fresh main.jsbundle in the Release app. The Mac's orb may predate --release: put the Mac on this branch, then build again.");

  return false;
}

/**
 * After a TestFlight upload, puts its build number on main (push-build-number.cjs,
 * run on the Mac from stdin). Its lines join the job's output, prefixed like the other
 * steps fluxon adds.
 */
async function pushBuildNumber(say: (line: string) => void): Promise<boolean> {
  const script = readFileSync(ownScript('push-build-number.cjs'), 'utf8');
  const result = await runShellOnMac(`cd ${requireMacCheckout()} && node -`, { input: script, timeoutMs: 120_000 });

  for (const line of [text(result), result.stderr].join('\n').split('\n').map((part) => part.trim()).filter(Boolean)) {
    say(`fluxon: ${line}`);
  }

  if (result.code !== 0) {
    say('fluxon: the upload itself succeeded; only the build number did not reach main.');
  }

  return result.code === 0;
}

/**
 * After a Play bundle is built, puts its versionCode on main: the same script as the
 * iOS step, run here against this checkout. The bump used to stay an uncommitted edit,
 * and the next pull refused every time main had moved. The phone's is in app.json, the
 * Wear app's in its Gradle file; the script knows both (`form`).
 */
async function pushVersionCode(say: (line: string) => void, form: 'android' | 'wear' = 'android', step = 'the bundle itself was built'): Promise<boolean> {
  const script = ownScript('push-build-number.cjs');
  const result = await run('node', [script, form, repoRoot()], { timeoutMs: 120_000 });

  for (const line of [text(result), result.stderr].join('\n').split('\n').map((part) => part.trim()).filter(Boolean)) {
    say(`fluxon: ${line}`);
  }

  if (result.code !== 0) {
    say(`fluxon: ${step}; only the version code did not reach main.`);
  }

  return result.code === 0;
}

export interface JobSink {
  output(jobId: string, lines: string[]): void;
  job(job: Job): void;
}

/** The newest lines kept per job; a release log runs to tens of thousands. */
const MaxLines = 20_000;

/** Jobs kept after they finish, so a reload still shows the last few. */
const KeptJobs = 8;

/** How far past `MaxLines` a job's lines may run before the front is trimmed. */
const TrimSlack = 1_000;

const BatchMs = 150;

interface Running {
  job: Job;
  lines: string[];
  child?: ChildProcess;
  cancelled: boolean;

  /** A failed bundle job's bundle, for Upload again (`leftoverBundle`). */
  bundle?: BuiltBundle;

  /** A Mac job's folder there, for Cancel. */
  mac?: MacJobFiles;

  /** The places it builds in (`orbWorkspaces`, `planProjectJob`): two jobs sharing one wait. */
  workspaces: string[];

  /** Pull requests being opened for its lines (`withPullRequests`): its end waits for them. */
  pending?: Promise<void>[];
}

/**
 * A job's line-adder that also opens the pull request a line asks for (pullRequest.ts): a
 * version or build number main refused, pushed to a branch instead. Opened in the job's project,
 * as its repository's owner; what happened joins the log, and the job's end waits for it.
 */
function withPullRequests(entry: Running, push: (line: string) => void): (line: string) => void {
  const project = currentProject();

  return (line) => {
    push(line);

    const ask = pullRequestAsked(stripAnsi(line));

    if (ask) {
      const opening = inProject(project, () => openPullRequest(ask)).then(
        (opened) => openedLines(opened).forEach(push),
        (error: unknown) => push(`fluxon: could not open the pull request for ${ask.branch}: ${error instanceof Error ? error.message : String(error)}. Open it on GitHub.`),
      );

      entry.pending = [...(entry.pending ?? []), opening];
    }
  };
}

/** Waits for a job's pull requests, so their lines are in the log before it ends. */
const pullRequestsSettled = (entry: Running) => Promise.allSettled(entry.pending ?? []);

const jobs = new Map<string, Running>();

export function listJobs(): JobWithLines[] {
  return [...jobs.values()].map(({ job, lines }) => ({ ...job, lines }));
}

/** The project work is for now: its window's, or the one repository outside any window. */
const projectNow = (): string | undefined => currentProject()?.root ?? repoSetting().value ?? undefined;

/** A folder as a workspace key: absolute, and without case on Windows, as it compares there. */
const folderKey = (path: string): string => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

/**
 * The places an `orb` recipe builds in (recipes.ts `uses`), as the same keys a job from
 * `fluxon.yaml` has: Orbit's phone and Wear Gradle projects, and its checkout on the Mac.
 * So an `orb` phone build and a `fluxon.yaml` build of the same Gradle project wait for
 * each other, and nothing else does.
 */
export function orbWorkspaces(recipe: RecipeId, project: string | undefined): string[] {
  const root = project ?? '';

  return Recipes[recipe].uses.map((use) => (use === 'mac' ? `mac:${folderKey(root)}` : folderKey(join(root, use === 'phone' ? 'client/android' : 'watch/wear'))));
}

/** The running job using any of these places, if one is. */
export const blockerFor = (workspaces: readonly string[]): Job | undefined =>
  [...jobs.values()].find((entry) => entry.job.status === 'running' && entry.workspaces.some((used) => workspaces.includes(used)))?.job;

export const blockerOf = (recipe: RecipeId) => blockerFor(orbWorkspaces(recipe, projectNow()));

/** The pattern that picks Gradle's and Kotlin's daemons out of every java process. */
const DaemonPattern = 'GradleDaemon|KotlinCompileDaemon';

/**
 * The Gradle and Kotlin daemons running on this PC, for the status bar, or null when they
 * could not be listed. Picked by command line, as `stopGradleDaemons` does: several sit
 * idle after a build, each holding memory, until the next phone build stops them.
 */
const daemonTracker = new DaemonTracker(cpus().length);

/** Whether a build runs on this PC now: it may be using a daemon. */
const buildingHere = () => [...jobs.values()].find((entry) => entry.job.status === 'running' && entry.job.machine === 'local');

export async function gradleDaemons(): Promise<GradleDaemon[] | null> {
  const readings = await readDaemons();

  return readings ? daemonTracker.update(readings, Date.now(), buildingHere() !== undefined) : null;
}

async function readDaemons(): Promise<DaemonReading[] | null> {
  if (process.platform !== 'win32') {
    const result = await run('ps', ['-Ao', 'pid=,rss=,time=,command='], { timeoutMs: 20_000 });

    if (result.code !== 0) {
      return null;
    }

    return text(result).split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
      .filter((m): m is RegExpMatchArray => m !== null && new RegExp(DaemonPattern).test(m[4] ?? ''))
      .map((m) => describeDaemon(Number(m[1]), m[4] ?? '', null, Math.round(Number(m[2]) / 1024), null, psSeconds(m[3] ?? '')));
  }

  const result = await run('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `@(Get-CimInstance Win32_Process -Filter "Name='java.exe'" | Where-Object { $_.CommandLine -match '${DaemonPattern}' } | `
      + 'ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; '
      + '[pscustomobject]@{ pid = $_.ProcessId; cmd = $_.CommandLine; threads = $p.Threads.Count; '
      + 'mb = [math]::Round($p.WorkingSet64 / 1MB); cpu = $p.CPU; started = $p.StartTime.ToString("o") } }) | ConvertTo-Json -Compress',
  ], { timeoutMs: 20_000 });

  if (result.code !== 0) {
    return null;
  }

  const raw = text(result).trim();

  if (!raw) {
    return [];
  }

  const parsed = JSON.parse(raw) as unknown;
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as { pid: number; cmd: string; threads: number; mb: number; cpu: number | null; started: string }[];

  return rows.map((row) => describeDaemon(row.pid, row.cmd, row.threads, row.mb, row.started, typeof row.cpu === 'number' ? row.cpu : null));
}

/** What a daemon's command line says it is: Gradle or Kotlin, and Gradle's version. */
function describeDaemon(pid: number, command: string, threads: number | null, memoryMb: number, startedAt: string | null, cpuSeconds: number | null): DaemonReading {
  const kotlin = /KotlinCompileDaemon/.test(command);
  const version = command.match(/gradle-daemon-main-([\d.]+)\.jar/)?.[1] ?? command.match(/gradle-([\d.]+)/)?.[1] ?? null;

  return { pid, kind: kotlin ? 'kotlin' : 'gradle', version: kotlin ? null : version, threads, memoryMb, startedAt, cpuSeconds };
}

/**
 * Stops the chosen daemons, from the status bar's panel. While a build on this PC runs,
 * only daemons it can't be using (`locked` false, daemonStats.ts): stopping the one it uses
 * kills the build halfway, which during a prebuild leaves `client/android` half-deleted
 * (CLAUDE.md). Refused, and said, when every one chosen is locked.
 *
 * Only ids that are daemons right now are stopped. The window sends numbers, and this
 * must not become a way to end any process on the PC that it names.
 */
export async function stopGradleDaemonsById(pids: readonly number[]): Promise<number> {
  const daemons = await gradleDaemons();
  const allowed = new Set((daemons ?? []).filter((daemon) => !daemon.locked).map((daemon) => daemon.pid));
  const chosen = pids.filter((pid) => allowed.has(pid));
  const building = buildingHere();

  if (building && chosen.length === 0 && pids.length > 0) {
    throw new Error(`Waiting for ${building.job.command}, which may be using them`);
  }

  for (const pid of chosen) {
    try {
      process.kill(pid);
    } catch {
      // Already gone between the list and the stop, which is the outcome wanted.
    }
  }

  return chosen.length;
}

/**
 * Stops this PC's Gradle and Kotlin daemons, picked by command line rather than by
 * name: several unrelated java processes usually run, Android Studio among them
 * (CLAUDE.md's recovery). A daemon holds no unsaved state, so this costs a cold build.
 * The number stopped, or null when they could not be listed.
 */
function stopGradleDaemons(): number | null {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$d = @(Get-CimInstance Win32_Process -Filter "Name='java.exe'" | Where-Object { $_.CommandLine -match '${DaemonPattern}' }); `
          + '$d | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; $d.Count',
      ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });

      return Number.parseInt(out.trim(), 10) || 0;
    }

    const list = execFileSync('pgrep', ['-f', 'GradleDaemon|KotlinCompileDaemon'], { encoding: 'utf8' }).trim();
    const pids = list.split(/\s+/).filter(Boolean);

    execFileSync('pkill', ['-f', 'GradleDaemon|KotlinCompileDaemon']);

    return pids.length;
  } catch (error) {
    // pgrep answers 1 when nothing matches, which is the ordinary case.
    return (error as { status?: number }).status === 1 ? 0 : null;
  }
}

/** Removes a finished job from the list, so a closed tab stays closed after a reload. */
export function dismissJob(jobId: string): void {
  if (jobs.get(jobId)?.job.status !== 'running') {
    jobs.delete(jobId);
  }
}

/**
 * Where one Mac job keeps its files (2026-11-24): `/tmp/fluxon/<project>/<job>/`, its pid
 * for Cancel and, for a detached job, its log, exit code and runner. A folder per job, so
 * two projects build on the Mac at once without touching each other's files. Both parts
 * are made of `[a-z0-9-]` only, so they are safe unquoted in every shell line here.
 */
export interface MacJobFiles {
  /** All this project's jobs, for the still-running check. */
  readonly projectDir: string;
  readonly dir: string;
  readonly pid: string;
}

/** Before a folder per job: every Mac job shared this one. Still honoured by the check below. */
const LegacyPidFile = '/tmp/fluxon-build.pid';

/** A project's name as a folder name on the Mac: `Orbit` → `orbit`. */
export const macSlug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'project';

export function macJobFiles(project: string, jobId: string): MacJobFiles {
  const projectDir = `/tmp/fluxon/${macSlug(project)}`;
  const dir = `${projectDir}/${jobId.toLowerCase().replace(/[^a-z0-9-]/g, '')}`;

  return { projectDir, dir, pid: `${dir}/pid` };
}

/** A detached job's log in its folder, named as its recipe names it: `…/ios.log`. */
export const macJobLog = (files: MacJobFiles, recipeLog: string): string => `${files.dir}/${recipeLog.split('/').pop() ?? 'job.log'}`;

/**
 * Refuses to start while a job this tool started earlier is still running on the Mac.
 *
 * The lock in this process (`blockerOf`) forgets everything when fluxon restarts,
 * and a TestFlight run is detached precisely so it survives that. So a fresh window
 * saw nothing running and started a second archive into the same DerivedData, and
 * both failed on each other's missing files ("unable to rename temporary", "disk I/O
 * error" on build.db), with the second run's `: > log` truncating the first's log as
 * it went (2026-09-29). The Mac is the only place that knows, so it is asked there,
 * first, before any unlock reads stdin or the log is touched.
 *
 * Alive is not enough: a pid is reused, and a stale file naming some unrelated process
 * would block every build. So the process must also be `orb` or the `script` a detached
 * job runs under.
 */
export const StillRunningCode = 75;

/**
 * This project's jobs, and the old shared pid file. Listed with `find`, never a glob:
 * zsh, the Mac's login shell, stops the whole line at a glob that matches nothing.
 */
const stillRunning = (files: MacJobFiles) =>
  `for F in ${LegacyPidFile} $(find ${files.projectDir} -mindepth 2 -maxdepth 2 -name pid 2>/dev/null); do `
  + `if [ -f "$F" ] && P=$(cat "$F") && kill -0 "$P" 2>/dev/null && ps -p "$P" -o command= | grep -qE "orb|script"; then `
  + `echo "fluxon: a build of this project started earlier is still running on the Mac (pid $P), probably from before fluxon restarted. `
  + `Wait for it to finish, or cancel it there. A TestFlight run logs to /tmp/ios.log."; exit ${StillRunningCode}; fi; done; `;

/**
 * The remote side of a Mac job. The password, if any, arrives on stdin and goes
 * straight into `security` from a shell builtin, so it never appears in an argument
 * list the Mac's process table would show, in the command echoed to the window, or
 * in a log. `exec` keeps the script's pid, which is its process group, so cancelling
 * with `kill -- -pid` takes xcodebuild and everything under it.
 */
export function macScript(args: string[], keychain: boolean, files: MacJobFiles): string {
  return `${MacPath} ${stillRunning(files)}cd ${requireMacCheckout()} || exit 1; mkdir -p ${files.dir} && echo $$ > ${files.pid}; ${keychain ? Unlock : ''}exec orb ${args.map(shellQuote).join(' ')}`;
}

/** Reads the first line of stdin as the password and unlocks the login keychain with it. */
const Unlock =
  'IFS= read -r ORB_PW; printf "%s\\n" "$ORB_PW" | security unlock-keychain ~/Library/Keychains/login.keychain-db >/dev/null 2>&1 '
  + '|| { echo "fluxon: the keychain would not unlock." >&2; exit 97; }; unset ORB_PW; ';

/** Printed by the follower as its last line, carrying the detached job's exit code. */
export const ExitMarker = 'FLUXON_EXIT=';

/** A detached job's files beside its log: `/tmp/ios.log`, `/tmp/ios.exit`, `/tmp/ios.run.sh`. */
export const detachedFiles = (log: string) => {
  const base = log.replace(/\.log$/, '');

  return { exit: `${base}.exit`, runner: `${base}.run.sh` };
};

/**
 * What a detached job runs under `script`: the orb command, then its exit code into a
 * file, since nothing waits on the process to collect it.
 */
export function detachedRunner(args: string[], log: string): string {
  return ['#!/bin/sh', MacPath, `cd ${requireMacCheckout()} || exit 1`, `orb ${args.map(shellQuote).join(' ')}`, `echo $? > ${detachedFiles(log).exit}`, ''].join('\n');
}

/**
 * Starts a detached job and returns at once. Stdin carries, in order, the password (only
 * when signing, one line, read straight into `security` as in `macScript`), an App Store
 * Connect key (only for a fluxon.yaml iOS build that has one, one base64 line), and the
 * runner, which `cat` writes to a file, so no argument is quoted three shells deep and
 * the password never reaches a file.
 *
 * The unlock happens in this ssh session and the job is started from it, so the job is
 * in the security session the keychain was unlocked for, and codesign can sign. `set -m`
 * under /bin/sh gives the job its own process group, which is what Cancel ends; zsh
 * refuses job control without a terminal. `nohup` keeps it running after this session
 * closes, which is the point.
 */
export function detachedLaunch(log: string, keychain: boolean, files: MacJobFiles, secretFile?: string, more: { readonly secrets?: readonly string[]; readonly alias?: string } = {}): string {
  const { exit, runner } = detachedFiles(log);

  // An Android build's upload key on the Mac (2026-12-02): one base64 line per file, the
  // same way, into a folder only this user can read; its script deletes the folder.
  const secrets = (more.secrets ?? [])
    .map(
      (file) =>
        `IFS= read -r FLUXON_KEY && (umask 077 && mkdir -p "$(dirname ${file})" && printf %s "$FLUXON_KEY" | base64 -D > ${file}) `
        + '|| { echo "fluxon: the upload key could not be put on the Mac." >&2; exit 98; }; ',
    )
    .join('');
  const signing = secrets ? `mkdir -p ${files.dir} && ${secrets}unset FLUXON_KEY; ` : '';

  // A fluxon.yaml iOS build's App Store Connect key (2026-11-30): the next stdin line, in
  // base64, into a file only this user can read, in the job's folder; the job's script
  // deletes it when it ends. Never an argument, never in the runner, never in the log.
  const secret = secretFile
    ? `mkdir -p ${files.dir} && IFS= read -r FLUXON_KEY && (umask 077 && printf %s "$FLUXON_KEY" | base64 -D > ${secretFile}) `
      + '|| { echo "fluxon: the App Store Connect key could not be put on the Mac." >&2; exit 98; }; unset FLUXON_KEY; '
    : '';

  // /tmp/ios.log follows the newest release, wherever its folder is, as it always named it.
  return `${MacPath} ${stillRunning(files)}${keychain ? Unlock : ''}${secret}${signing}mkdir -p ${files.dir} && cat > ${runner} && rm -f ${exit} && : > ${log} && ln -sf ${log} ${more.alias ?? '/tmp/ios.log'} && `
    + `/bin/sh -c 'set -m; nohup script -q ${log} /bin/sh ${runner} </dev/null >/dev/null 2>&1 & echo $! > ${files.pid}'`;
}

/**
 * Follows a detached job's log from the first line until it writes its exit code, then
 * prints the code after `ExitMarker`. If the job disappears without one (killed, or the
 * Mac rebooted), it is recorded as a failure rather than followed forever.
 */
export function detachedFollow(log: string, files: MacJobFiles): string {
  const { exit } = detachedFiles(log);

  return `${MacPath} exec /bin/sh -c 'tail -n +1 -f ${log} & T=$!; `
    + `while [ ! -f ${exit} ]; do sleep 2; kill -0 $(cat ${files.pid}) 2>/dev/null || { sleep 1; [ -f ${exit} ] || echo 1 > ${exit}; }; done; `
    // The blank echo ends a last log line cut off mid-write, which would otherwise have
    // the marker glued to its end.
    + `sleep 1; kill $T; echo; echo "${ExitMarker}$(cat ${exit})"'`;
}

/** The repository's `dist/`, where `orb build bundle` leaves every bundle it built. */
const distDir = () => join(repoRoot(), 'dist');

/**
 * The bundle a finished Play bundle job leaves for Upload again, or undefined.
 *
 * Only when `orb` itself failed (`exit`, before any step fluxon adds) after
 * printing that the bundle was in `dist/`, and the file is still there. After the bundle
 * line the only thing `orb build bundle` does is the upload, so that failure is the
 * upload's. A job whose upload went through and whose version-code push then failed has
 * an `orb` exit of 0 and gets nothing, since Play would refuse the same versionCode twice.
 */
function leftoverBundle(recipe: RecipeId, options: RecipeOptions, exit: number | null, lines: readonly string[]): BuiltBundle | undefined {
  if ((recipe !== 'androidBundle' && recipe !== 'androidWearBundle') || exit === 0) {
    return undefined;
  }

  const built = builtBundleIn(lines);
  const form = recipe === 'androidWearBundle' ? 'watch' : 'phone';

  if (!built || built.form !== form || !existsSync(join(distDir(), built.file))) {
    return undefined;
  }

  return { ...built, pushBuildNumber: options.pushBuildNumber === true };
}

/** `notes` are the job's first console lines, as where its password came from. */
export function startJob(recipe: RecipeId, options: RecipeOptions, password: string | undefined, sink: JobSink, notes: readonly string[] = []): Job {
  return launch(recipe, orbArgs(recipe, options, recipe === 'syncMac' ? requireMacCheckout() : undefined), options, password, sink, undefined, notes);
}

/**
 * Upload again: sends the bundle a failed bundle job built to Play, as a job of its own
 * (`androidUploadAgain`, `androidWearUploadAgain`), with its own log, Cancel and state.
 *
 * The window names a job and nothing else; the file is the one this process read from
 * that job's output and checked was in `dist/` (`leftoverBundle`). It is checked again
 * here, name and presence, because time has passed since: a `dist/` cleared in between
 * is refused here rather than by `orb play` after the job has started. The name goes to
 * `orb` as one argument of a spawn with no shell, like every recipe's.
 *
 * Built for the bare `Play refused: fetch failed` of 2026-10-13, twice: the bundle was
 * built and signed and only the upload failed, so the job failed, skipped its
 * version-code push, and both were done again by hand from a terminal.
 */
export function uploadAgain(jobId: string, sink: JobSink): Job {
  const original = jobs.get(jobId);
  const bundle = original?.bundle;

  if (!original || original.job.status !== 'failed' || !bundle) {
    throw new Error('That job left no bundle to upload again');
  }

  if (!isBundleFile(bundle.file) || !existsSync(join(distDir(), bundle.file))) {
    throw new Error(`dist/${bundle.file} is not there any more; build the bundle again`);
  }

  return launch(uploadRecipeFor(bundle.form), uploadArgs(bundle, distDir()), {}, undefined, sink, { from: original, bundle });
}

/** What an Upload again job carries: the bundle it sends, and the job it came from. */
interface Again {
  readonly from: Running;
  readonly bundle: BuiltBundle;
}

function launch(
  recipe: RecipeId,
  args: string[],
  options: RecipeOptions,
  password: string | undefined,
  sink: JobSink,
  again?: Again,
  notes: readonly string[] = [],
): Job {
  const spec = Recipes[recipe];

  const blocker = blockerOf(recipe);

  if (blocker) {
    throw new Error(`Waiting for ${blocker.command}, which uses the same checkout`);
  }

  if (spec.needsKeychain && !password) {
    throw new Error('Signing needs the Mac login password to unlock its keychain');
  }

  const project = projectNow();
  const job: Job = {
    id: randomUUID(),
    recipe,
    ...(project ? { project } : {}),
    machine: spec.machine,
    command: `orb ${args.join(' ')}`,
    status: 'running',
    startedAt: new Date().toISOString(),
  };

  const entry: Running = { job, lines: [], cancelled: false, workspaces: orbWorkspaces(recipe, project) };

  jobs.set(job.id, entry);

  for (const old of [...jobs.values()].filter((candidate) => candidate.job.status !== 'running').slice(0, -KeptJobs)) {
    jobs.delete(old.job.id);
  }

  let batch: string[] = [];
  const pushLine = (line: string) => {
    const clean = stripAnsi(line);

    batch.push(clean);
    entry.lines.push(clean);

    // Trimmed a thousand at a time, not a line at a time: once a long log was full,
    // splicing the front of a 20,000-line array on every line was a copy per line.
    if (entry.lines.length > MaxLines + TrimSlack) {
      entry.lines.splice(0, entry.lines.length - MaxLines);
    }
  };
  const push = withPullRequests(entry, pushLine);

  for (const note of notes) {
    push(note);
  }

  const flush = setInterval(() => {
    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }
  }, BatchMs);

  const finish = async (exit: number | null) => {
    let code = exit;

    if (code === 0 && recipe === 'iosSimulatorRelease' && !(await verifyReleaseBundle(job.startedAt, push).catch(() => false))) {
      code = 1;
    }

    // Nothing reached Apple with --no-upload, so there is no number to record.
    if (code === 0 && recipe === 'iosRelease' && options.pushBuildNumber && !options.noUpload && !entry.cancelled) {
      if (!(await pushBuildNumber(push).catch(() => false))) {
        code = 1;
      }
    }

    if (code === 0 && recipe === 'androidBundle' && options.pushBuildNumber && !entry.cancelled) {
      if (!(await pushVersionCode(push).catch(() => false))) {
        code = 1;
      }
    }

    if (code === 0 && recipe === 'androidWearBundle' && options.pushBuildNumber && !entry.cancelled) {
      if (!(await pushVersionCode(push, 'wear').catch(() => false))) {
        code = 1;
      }
    }

    // The push the failed bundle job skipped, now that Play has the bundle: the same step
    // with the same form, only if that job had asked for it. Its lines join this job's log.
    if (code === 0 && again && again.bundle.pushBuildNumber && !entry.cancelled) {
      if (!(await pushVersionCode(push, again.bundle.form === 'watch' ? 'wear' : 'android', 'the upload itself succeeded').catch(() => false))) {
        code = 1;
      }
    }

    if (code === 0 && recipe === 'androidRelease' && options.pruneOld && options.previous && options.tag && !entry.cancelled) {
      await pruneRelease(options.tag, options.previous, push).catch((error: unknown) =>
        push(`fluxon: could not prune: ${error instanceof Error ? error.message : String(error)}`),
      );
    }

    await pullRequestsSettled(entry);
    clearInterval(flush);

    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }

    const status = entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed';

    entry.bundle = status === 'failed' ? leftoverBundle(recipe, options, exit, entry.lines) : undefined;
    entry.job = {
      ...entry.job,
      status,
      endedAt: new Date().toISOString(),
      exitCode: code ?? undefined,
      ...(entry.bundle ? { bundle: entry.bundle } : {}),
    };
    entry.child = undefined;
    sink.job(entry.job);

    // Play has that bundle now, and refuses a versionCode it holds, so the failed job
    // stops offering to send it. Only once Play took it: an upload that failed again
    // leaves the button where it was, for a third try.
    if (again && exit === 0 && !entry.cancelled && again.from.bundle && jobs.has(again.from.job.id)) {
      again.from.bundle = undefined;
      again.from.job = { ...again.from.job, bundle: undefined };
      sink.job(again.from.job);
    }
  };

  /** Streams a process into the job, finishing with the code it reports. */
  const attach = (child: ChildProcess) => {
    let reported: number | undefined;

    entry.child = child;
    onLines(child.stdout!, (line) => {
      const at = line.indexOf(ExitMarker);

      if (at === -1) {
        push(line);

        return;
      }

      if (at > 0) {
        push(line.slice(0, at));
      }

      reported = Number(line.slice(at + ExitMarker.length).trim());
    });
    onLines(child.stderr!, push);
    child.on('error', (error) => {
      push(error.message);
      void finish(-1);
    });
    child.on('close', (code) => void finish(reported ?? code));
  };

  sink.job(job);

  const files = macJobFiles(project ? projectName(project) : 'project', job.id);

  entry.mac = files;

  if (spec.machine === 'mac' && spec.log) {
    const log = macJobLog(files, spec.log);
    const input = `${spec.needsKeychain && password ? `${password}\n` : ''}${detachedRunner(args, log)}`;

    void run('ssh', [...SshOptions, macHost(), detachedLaunch(log, spec.needsKeychain === true, files)], { input, timeoutMs: 60_000 }).then(
      (launched) => {
        if (launched.code !== 0) {
          `${text(launched)}\n${launched.stderr}`.split('\n').filter((line) => line.trim()).forEach(push);
          void finish(launched.code);

          return;
        }

        push(`fluxon: running on the Mac under script; the whole log is ${log} there, and it keeps going if this window closes.`);
        attach(spawn('ssh', [...SshOptions, macHost(), detachedFollow(log, files)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
      },
    );

    return job;
  }

  // Before a phone build: no stale Gradle daemon holding client/android (stopsGradleFirst).
  // An upload builds nothing, so it has nothing to say about daemons either.
  if (spec.machine === 'local' && spec.uses.includes('phone') && !spec.uploads) {
    const others = [...jobs.values()]
      .filter((other) => other.job.id !== job.id && other.job.status === 'running')
      .map((other) => other.job.recipe)
      .filter(isOrbRecipe);

    if (stopsGradleFirst(recipe, others)) {
      const stopped = stopGradleDaemons();

      push(stopped === null
        ? 'fluxon: could not check for Gradle daemons; if the prebuild fails with EBUSY, stop them and run it again.'
        : stopped > 0
          ? `fluxon: stopped ${stopped} Gradle/Kotlin daemon(s) before the build, so the prebuild can rewrite client/android. The first compile is a cold one.`
          : 'fluxon: no Gradle daemons running.');
    } else {
      push('fluxon: another Android build is running, so its Gradle daemons were left alone.');
    }
  }

  // A release publishes with gh, as the repository's owner (see `ghEnv`). Asked for
  // before the job starts, since spawning cannot wait on it.
  const releaseEnv = recipe === 'androidRelease' ? ghEnvSync() : {};

  const child =
    spec.machine === 'local'
      ? // Node from PATH, not process.execPath: in the window that is Electron itself.
        spawn('node', [join(repoRoot(), 'tools', 'orbit-cli', 'orb.mjs'), ...args], {
          cwd: repoRoot(),
          windowsHide: true,
          detached: process.platform !== 'win32',
          env: { ...process.env, ...releaseEnv, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn('ssh', [...SshOptions, macHost(), macScript(args, spec.needsKeychain === true, files)], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

  if (child.stdin) {
    child.stdin.on('error', () => undefined);
    child.stdin.end(spec.needsKeychain && password ? `${password}\n` : '');
  }

  attach(child);

  return job;
}

/**
 * This project's recipes, from its `fluxon.yaml` (2026-11-24): an Android build per app
 * that has one, its `recipes`, and whether `orb`'s are offered too. Reads names only:
 * whose key signs a release is said from the file, not looked up in Keylo.
 */
export function projectRecipes(): ProjectRecipes {
  const root = repoRoot();
  const file = join(root, ProjectFileName);
  const orb = existsSync(join(root, 'tools', 'orbit-cli', 'orb.mjs'));

  if (!existsSync(file)) {
    return { file: null, problems: 0, apps: [], recipes: [], orb, mac: false };
  }

  const read = readProject(file);
  const problems = read.problems.filter((problem) => problem.severity === 'error').length;
  const mac = macCheckout() !== undefined;

  if (!read.project) {
    return { file, problems, apps: [], recipes: [], orb, mac };
  }

  return {
    file,
    problems,
    orb,
    mac,
    apps: read.project.apps.map((app) => {
      const signing = app.android?.signing;
      const signer = !signing ? 'project' : 'keylo' in signing ? 'keylo' : 'local';

      return {
        key: app.key,
        framework: app.framework,
        ...(app.android
          ? {
              android: {
                id: app.android.id,
                signer,
                ...(signing && 'keylo' in signing ? { key: signing.keylo } : {}),
                ...(app.android.play ? { track: app.android.play.track } : {}),
                storeNumbers: read.project?.versions.numbers === 'store',
              } as const,
            }
          : {}),
        ...(app.ios
          ? {
              ios: {
                id: app.ios.id,
                scheme: app.ios.scheme,
                key: !app.ios.appStore ? 'none' : 'keylo' in app.ios.appStore ? 'keylo' : 'parts',
                ...(app.ios.appStore && 'keylo' in app.ios.appStore ? { keyName: app.ios.appStore.keylo } : {}),
                storeNumbers: read.project?.versions.numbers === 'store' && app.ios.appStore !== undefined,
              } as const,
            }
          : {}),
      };
    }),
    recipes: read.project.recipes.map(({ name, run: command, platform }) => ({ name, run: command, platform })),
  };
}

/** The `fluxon build` line a job is the same as, flags and all. */
export const androidCommand = (app: string, variant: string, options: AndroidRunOptions = {}, on: BuildOn = 'local'): string =>
  [`fluxon build ${app} android ${variant}`, ...AndroidRunOptionIds.filter((id) => options[id]).map((id) => `--${id}`), ...(on === 'local' ? [] : [`--on ${on}`])].join(' ');

/** A `fluxon.yaml` job, planned: what it runs, where, and in which places. */
export interface PlannedJob {
  readonly run: ProjectRun;
  readonly machine: MachineId;
  readonly command: string;
  /** Run in order; after a failure only those marked `always` still run (a test run's copy back from the Mac). */
  readonly steps: readonly (BuildStep & { readonly always?: boolean })[];
  readonly workspaces: readonly string[];
  readonly android?: AndroidPlan;

  /** An iOS build: one script on the Mac (or here, on a Mac), run by `runIosJob`. */
  readonly ios?: IosPlan;

  /** Where an Android build was placed, and for Auto why (`placementNote` words it). */
  readonly placement?: Placement;

  /** A test run: where Maestro writes its report and screenshots, read when it ends. */
  readonly tests?: PlannedTests;
}

/** A test run's own parts of a planned job (2026-12-10): its report, and what happens around Maestro. */
export interface PlannedTests {
  readonly folder: string;
  readonly report: string;

  /** The device, for recording its screen. */
  readonly device?: { readonly machine: MachineId; readonly platform: 'android' | 'ios'; readonly serial: string };

  /** Where its video goes, and whether it's kept when every flow passed. */
  readonly recording?: { readonly folder: string; readonly keep: RecordWhen };

  /** Plans a second run of the flows that failed, by file, into a folder of its own; absent when no retry was asked for. */
  readonly retry?: (files: readonly string[]) => TestsPlan | TestsProblem;

  /** Each flow's file, by the name Maestro's report gives it: which files a retry runs. */
  readonly files?: Readonly<Record<string, string>>;

  /** What the run's history keeps beside its results (`run.json`). */
  readonly record?: Omit<RunRecord, 'id' | 'status' | 'startedAt' | 'endedAt' | 'cases' | 'recording'>;
}

/**
 * A test run as its folder remembers it, `run.json` (2026-12-10): the Tests tab's history reads
 * these, so a run is still there after Fluxon restarts, and a run from the CLI is there too.
 */
export interface RunRecord {
  readonly id: string;
  readonly project: string;
  readonly app: string;
  readonly serial: string;
  readonly platform: 'android' | 'ios';
  readonly deviceName?: string;
  readonly flows?: readonly string[];
  readonly tags?: readonly string[];
  readonly commit?: string;
  readonly from: 'window' | 'cli';
  readonly status: Job['status'];
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly cases: readonly TestCase[];
  readonly recording: boolean;

  /** The runs started together, one per device; absent for a run started alone. */
  readonly batch?: string;

  /** Whether the player should offer a screenshot of every step (cut from the recording). */
  readonly stepShots?: boolean;
}

export const RunRecordFile = 'run.json';

/** Writes a run's `run.json` into its folder; a failure to is said in the log, never thrown. */
export function writeRunRecord(folder: string, record: RunRecord, push: (line: string) => void): void {
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, RunRecordFile), JSON.stringify(record, null, 2));
  } catch (error) {
    push(`fluxon: couldn't keep this run in the history: ${(error as Error).message}`);
  }
}

/** This checkout's commit, short, or undefined when git can't say. */
export async function shortCommit(root: string): Promise<string | undefined> {
  const found = await run('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { timeoutMs: 10_000 });

  return found.code === 0 ? text(found).trim() || undefined : undefined;
}

/**
 * Works out a `fluxon.yaml` job before anything runs, so the window can be told what
 * stands in its way: a missing app or key comes back as a problem, never a failed job.
 */
export async function planProjectJob(
  request: ProjectRun,
): Promise<PlannedJob | PlanProblem | IosPlanProblem | MacAndroidProblem | TestsProblem | { readonly problem: 'noProjectFile' | 'projectProblems' | 'noRecipe' | 'noMacCheckout' }> {
  const root = repoRoot();
  const file = join(root, ProjectFileName);

  if (!existsSync(file)) {
    return { problem: 'noProjectFile' };
  }

  const read = readProject(file);

  if (!read.project) {
    return { problem: 'projectProblems' };
  }

  if (request.kind === 'android') {
    // A Flutter or tool installed since Fluxon started is found without a restart.
    await refreshWindowsEnv();

    const placement = await placeAndroid(request.on ?? 'local', root);

    if ('problem' in placement) {
      return placement;
    }

    const plan = await planAndroidBuild(read.project, dirname(file), request.app, request.variant, { ...request.options, on: placement.on, keylo: await findKeylo() });

    if ('problem' in plan) {
      return plan;
    }

    return {
      run: request,
      machine: placement.on,
      command: androidCommand(plan.app, plan.variant, request.options, request.on),
      steps: plan.steps,
      // On the Mac it holds the Mac's checkout, as an iOS build does, and this one's version file.
      workspaces: placement.on === 'mac' ? [folderKey(plan.androidRoot), `mac:${folderKey(root)}`] : [folderKey(plan.androidRoot)],
      android: plan,
      placement,
    };
  }

  if (request.kind === 'ios') {
    // On a Mac it builds here, in this checkout; elsewhere in the project's checkout on the Mac.
    if (process.platform !== 'darwin' && macCheckout() === undefined) {
      return { problem: 'noMacCheckout' };
    }

    const plan = await planIosBuild(read.project, dirname(file), request.app, request.variant, { ...request.options, keylo: await findKeylo() });

    if ('problem' in plan) {
      return plan;
    }

    return {
      run: request,
      machine: process.platform === 'darwin' ? 'local' : 'mac',
      command: iosCommand(plan.app, plan.variant, request.options),
      steps: [],
      workspaces: [process.platform === 'darwin' ? folderKey(join(root, plan.iosRoot)) : `mac:${folderKey(root)}`],
      ios: plan,
    };
  }

  // Maestro's flows on a device of this PC's (maestro.ts). One run per device at a time.
  if (request.kind === 'test') {
    await refreshWindowsEnv();

    const project = read.project;
    const dir = dirname(file);
    const maestro = maestroCommand(process.env, homedir(), process.platform);
    const base = { ...(request.app ? { app: request.app } : {}), serial: request.device, ...(request.platform ? { platform: request.platform } : {}) };
    const plan = planTests(
      project,
      dir,
      {
        ...base,
        ...(request.flow ? { flow: request.flow } : {}),
        ...(request.flows ? { flows: request.flows } : {}),
        ...(request.tags ? { tags: request.tags } : {}),
        ...(request.record ? { record: request.record } : {}),
        ...(request.biometrics !== undefined ? { biometrics: request.biometrics } : {}),
      },
      { maestro },
    );

    if ('problem' in plan) {
      return plan;
    }

    mkdirSync(plan.prepare, { recursive: true });

    const platform = request.platform === 'ios' ? 'ios' : 'android';
    const machine: MachineId = platform === 'ios' ? 'mac' : 'local';
    // `pm clear` on this PC's Android device; a simulator has no such thing, and its flows clear state themselves.
    const clear =
      request.clearState && platform === 'android' && plan.app.android
        ? [{ label: "clear the app's data", command: adbPath('local'), args: ['-s', request.device, 'shell', 'pm', 'clear', plan.app.android.id], cwd: dir }]
        : [];
    const testsDir = plan.app.tests !== undefined ? join(dir, plan.app.tests) : undefined;
    const files = testsDir ? Object.fromEntries(describeFlows(testsDir).map((flow) => [flow.name, flow.file])) : {};
    const app = plan.app.key;
    const commit = await shortCommit(root);

    return {
      run: { ...request, app },
      machine,
      command: plan.command,
      steps: [...clear, ...plan.steps],
      workspaces: [`test:${request.device}`],
      tests: {
        folder: plan.folder,
        report: plan.report,
        device: { machine, platform, serial: request.device },
        ...(plan.recording ? { recording: plan.recording } : {}),
        // A sibling folder, so a simulator's retry has a /tmp folder of its own on the Mac too.
        ...(request.retry ? { retry: (only: readonly string[]) => planTests(project, dir, { ...base, app, flows: only }, { maestro, folder: `${plan.folder}-retry` }) } : {}),
        files,
        record: {
          project: root,
          app,
          serial: request.device,
          platform,
          ...(request.name ? { deviceName: request.name } : {}),
          ...(request.flows ? { flows: request.flows } : request.flow ? { flows: [request.flow] } : {}),
          ...(request.tags ? { tags: request.tags } : {}),
          ...(commit ? { commit } : {}),
          from: 'window',
          ...(request.batch ? { batch: request.batch } : {}),
          ...(request.stepShots && request.record === 'all' ? { stepShots: true } : {}),
        },
      },
    };
  }

  const recipe = read.project.recipes.find((candidate) => candidate.name === request.name);

  if (!recipe) {
    return { problem: 'noRecipe' };
  }

  // An iOS recipe runs on the Mac, in this project's checkout there, as written in fluxon.yaml.
  if (recipe.platform === 'ios') {
    const checkout = macCheckout();

    if (checkout === undefined) {
      return { problem: 'noMacCheckout' };
    }

    const remote = `${MacPath} cd ${checkout}${recipe.cwd === '.' ? '' : `/${recipe.cwd}`} || exit 1; ${recipe.run}`;

    return {
      run: request,
      machine: 'mac',
      command: recipe.run,
      steps: [{ label: recipe.name, command: 'ssh', args: [...SshOptions, macHost(), remote], cwd: root }],
      workspaces: [`mac:${folderKey(root)}`],
    };
  }

  return {
    run: request,
    machine: 'local',
    command: recipe.run,
    steps: [{ label: recipe.name, command: recipe.run, args: [], cwd: join(root, recipe.cwd), shell: true }],
    workspaces: [`recipe:${folderKey(root)}:${recipe.name}`],
  };
}

/** A test run's report, read; undefined when Maestro wrote none (it never started, or was stopped). */
export function testResults(tests: { readonly folder: string; readonly report: string }): TestResults | undefined {
  try {
    return { folder: tests.folder, cases: readJunit(readFileSync(tests.report, 'utf8')) };
  } catch {
    return undefined;
  }
}

/** What `runIosJob` reports to, and asks, while it runs: the window's job, or the CLI. */
export interface IosRunHooks {
  readonly jobId: string;

  /** The Mac's login password, for a TestFlight build's keychain; never logged. */
  readonly password?: string;

  /** The key, already read from Keylo with the password in one check (keychain.ts); read here otherwise. Never logged. */
  readonly secrets?: IosSecrets;
  readonly push: (line: string) => void;
  readonly onChild: (child: ChildProcess) => void;
  readonly onMacFiles?: (files: MacJobFiles) => void;
  readonly cancelled: () => boolean;
}

/**
 * Runs a fluxon.yaml iOS build (2026-11-30): App Store Connect first, on this PC
 * (`prepareIos`), then the build's script (`iosScript`). On a Mac it runs here, in this
 * checkout. Anywhere else it runs on the Mac, in the project's checkout there, detached
 * under `script` exactly as orb's TestFlight runs are, so it survives the window and the
 * ssh session: stdin carries the password (TestFlight only, straight into `security`),
 * the App Store Connect key (one base64 line, into a file the script deletes), then the
 * script; the log is followed until its exit code appears. Resolves with that code.
 */
export async function runIosJob(plan: IosPlan, hooks: IosRunHooks): Promise<number> {
  const prepared = await prepareIos(plan, await findKeylo(), hooks.push, undefined, hooks.secrets);

  if ('error' in prepared) {
    hooks.push(`fluxon: ${prepared.error}`);

    return 1;
  }

  if (hooks.cancelled()) {
    return 1;
  }

  const project = projectNow();
  const name = project ? projectName(project) : 'project';
  const key = prepared.credentials?.key;

  if (process.platform === 'darwin') {
    const dir = join(tmpdir(), 'fluxon', macSlug(name), hooks.jobId.toLowerCase().replace(/[^a-z0-9-]/g, ''));
    const runner = join(dir, 'ios.run.sh');

    mkdirSync(dir, { recursive: true });

    if (key) {
      writeFileSync(join(dir, 'asc.p8'), key, { mode: 0o600 });
    }

    writeFileSync(runner, iosScript(plan, prepared, { checkout: repoRoot(), jobDir: dir, exitFile: join(dir, 'ios.exit'), path: MacPath }));

    return new Promise((resolveRun) => {
      const child = spawn('/bin/sh', [runner], { cwd: repoRoot(), detached: true, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });

      hooks.onChild(child);
      onLines(child.stdout!, hooks.push);
      onLines(child.stderr!, hooks.push);
      child.on('error', (error) => {
        hooks.push(error.message);
        resolveRun(-1);
      });
      child.on('close', (code) => resolveRun(code ?? -1));
    });
  }

  const checkout = macCheckout();

  if (checkout === undefined) {
    hooks.push("fluxon: this project has no checkout on the Mac yet; set it in the project's settings");

    return 1;
  }

  if (plan.keychain && !hooks.password) {
    hooks.push("fluxon: a TestFlight build signs on the Mac, which needs its login password: save it in Keylo as mac/keychain, or start the build from the window");

    return 1;
  }

  const files = macJobFiles(name, hooks.jobId);
  const log = macJobLog(files, '/tmp/ios.log');
  const script = iosScript(plan, prepared, { checkout, jobDir: files.dir, exitFile: detachedFiles(log).exit, path: MacPath });
  const input = `${plan.keychain ? `${hooks.password}\n` : ''}${key ? `${Buffer.from(key, 'utf8').toString('base64')}\n` : ''}${script}`;

  hooks.onMacFiles?.(files);

  const launched = await run('ssh', [...SshOptions, macHost(), detachedLaunch(log, plan.keychain, files, key ? `${files.dir}/asc.p8` : undefined)], { input, timeoutMs: 60_000 });

  if (launched.code !== 0) {
    `${text(launched)}\n${launched.stderr}`.split('\n').filter((line) => line.trim()).forEach(hooks.push);

    return launched.code;
  }

  hooks.push(`fluxon: running on the Mac under script; the whole log is ${log} there, and it keeps going if this window closes.`);

  return followOnMac(log, files, hooks);
}

/** Follows a detached job on the Mac until its exit code, its lines to `hooks.push`. */
function followOnMac(log: string, files: MacJobFiles, hooks: Pick<IosRunHooks, 'push' | 'onChild'>): Promise<number> {
  return new Promise((resolveRun) => {
    let reported: number | undefined;
    const child = spawn('ssh', [...SshOptions, macHost(), detachedFollow(log, files)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    hooks.onChild(child);
    onLines(child.stdout!, (line) => {
      const at = line.indexOf(ExitMarker);

      if (at === -1) {
        hooks.push(line);

        return;
      }

      if (at > 0) {
        hooks.push(line.slice(0, at));
      }

      reported = Number(line.slice(at + ExitMarker.length).trim());
    });
    onLines(child.stderr!, hooks.push);
    child.on('error', (error) => {
      hooks.push(error.message);
      resolveRun(-1);
    });
    child.on('close', (code) => resolveRun(reported ?? code ?? -1));
  });
}

/**
 * Runs a planned `fluxon.yaml` job as a job like any other: its lines into the console in
 * batches, Cancel ending its current step's process tree, and the places it builds in
 * kept from anything else that would build there meanwhile.
 */
export function startPlannedJob(planned: PlannedJob, sink: JobSink, notes: readonly string[] = [], password?: string, secrets?: IosSecrets): Job {
  const blocker = blockerFor(planned.workspaces);

  if (blocker) {
    throw new Error(`Waiting for ${blocker.command}, which uses the same checkout`);
  }

  const project = projectNow();
  const job: Job = {
    id: randomUUID(),
    recipe: 'fluxon',
    run: planned.run,
    ...(project ? { project } : {}),
    machine: planned.machine,
    command: planned.command,
    status: 'running',
    startedAt: new Date().toISOString(),
  };
  const entry: Running = { job, lines: [], cancelled: false, workspaces: [...planned.workspaces] };

  jobs.set(job.id, entry);

  for (const old of [...jobs.values()].filter((candidate) => candidate.job.status !== 'running').slice(0, -KeptJobs)) {
    jobs.delete(old.job.id);
  }

  let batch: string[] = [];
  const pushLine = (line: string) => {
    const clean = stripAnsi(line);

    batch.push(clean);
    entry.lines.push(clean);

    if (entry.lines.length > MaxLines + TrimSlack) {
      entry.lines.splice(0, entry.lines.length - MaxLines);
    }
  };
  const push = withPullRequests(entry, pushLine);
  const flush = setInterval(() => {
    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }
  }, BatchMs);

  notes.forEach(push);
  sink.job(job);

  const step = (current: BuildStep): Promise<number> =>
    new Promise((resolveStep) => {
      const child = current.shell
        ? spawn([/\s/.test(current.command) && current.args.length > 0 ? `"${current.command}"` : current.command, ...current.args].join(' '), {
            cwd: current.cwd,
            shell: true,
            env: { ...process.env, ...current.env, NO_COLOR: '1', FORCE_COLOR: '0' },
            windowsHide: true,
            detached: process.platform !== 'win32',
          })
        : spawn(current.command, current.args, {
            cwd: current.cwd,
            env: { ...process.env, ...current.env, NO_COLOR: '1', FORCE_COLOR: '0' },
            windowsHide: true,
            detached: process.platform !== 'win32',
          });

      entry.child = child;
      onLines(child.stdout!, push);
      onLines(child.stderr!, push);
      child.on('error', (error) => {
        push(error.message);
        resolveStep(-1);
      });
      onFinished(child, resolveStep);
    });

  // An iOS build is one script, on the Mac or here (`runIosJob`); its end is the same as the steps'.
  if (planned.ios) {
    void runIosJob(planned.ios, {
      jobId: job.id,
      ...(password ? { password } : {}),
      ...(secrets ? { secrets } : {}),
      push,
      onChild: (child) => {
        entry.child = child;
      },
      onMacFiles: (files) => {
        entry.mac = files;
      },
      cancelled: () => entry.cancelled,
    }).then(async (code) => {
      await pullRequestsSettled(entry);
      clearInterval(flush);

      if (batch.length > 0) {
        sink.output(job.id, batch);
        batch = [];
      }

      entry.job = { ...entry.job, status: entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed', endedAt: new Date().toISOString(), exitCode: code };
      entry.child = undefined;
      sink.job(entry.job);
    });

    return job;
  }

  // An Android build on the Mac: this PC's steps, the Mac's script, the copy, then this PC's again.
  if (planned.android?.mac) {
    const android = planned.android;

    void runAndroidOnMac(android, {
      jobId: job.id,
      push,
      onChild: (child) => {
        entry.child = child;
      },
      onMacFiles: (files) => {
        entry.mac = files;
      },
      cancelled: () => entry.cancelled,
      runHere: (current) => {
        // Cancel ends a step here by its process tree, not the Mac's job.
        entry.mac = undefined;
        push(`fluxon: ${current.label}`);

        return step(current);
      },
    }).then(async (code) => {
      await pullRequestsSettled(entry);
      clearInterval(flush);

      if (batch.length > 0) {
        sink.output(job.id, batch);
        batch = [];
      }

      entry.job = { ...entry.job, status: entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed', endedAt: new Date().toISOString(), exitCode: code };
      entry.child = undefined;
      sink.job(entry.job);
    });

    return job;
  }

  void (async () => {
    const started = Date.now();
    let code = 0;
    const tests = planned.tests;
    let recorder: RunRecorder | undefined;

    // The screen, recorded for as long as Maestro runs: a failure to start is said, and the run goes on.
    if (tests?.recording && tests.device) {
      try {
        recorder = await startRunRecording(tests.device, tests.recording.folder);
        push('fluxon: recording the screen');
      } catch (error) {
        push(`fluxon: couldn't record the screen: ${(error as Error).message}`);
      }
    }

    for (const current of planned.steps) {
      if (entry.cancelled) {
        break;
      }

      // After a failure, only what must happen anyway: the first failure stays the job's code.
      if (code !== 0 && !current.always) {
        continue;
      }

      push(`fluxon: ${current.label}`);

      const found = await step(current);

      code = code === 0 ? found : code;
    }

    const recorded = recorder ? await recorder.stop().catch(() => undefined) : undefined;

    // A test run fails when a flow does; either way its report says which, flow by flow.
    if (tests && !entry.cancelled) {
      let results = testResults(tests);

      // Each failed flow once more, in a run of its own: one that passes then was flaky, and the run passes.
      const failed = results?.cases.filter((found) => !found.ok).map((found) => tests.files?.[found.name]).filter((found): found is string => found !== undefined) ?? [];

      if (results && tests.retry && failed.length > 0) {
        const again = tests.retry(failed);

        if ('problem' in again) {
          push(`fluxon: couldn't retry: ${again.problem}`);
        } else {
          push(`fluxon: retrying ${failed.length === 1 ? 'the failed flow' : `the ${failed.length} failed flows`} once`);
          mkdirSync(again.prepare, { recursive: true });

          let retryCode = 0;

          for (const current of again.steps) {
            if (entry.cancelled || (retryCode !== 0 && !current.always)) {
              continue;
            }

            push(`fluxon: ${current.label}`);
            const found = await step(current);
            retryCode = retryCode === 0 ? found : retryCode;
          }

          const retried = testResults({ folder: again.folder, report: again.report });

          if (retried) {
            results = { ...results, cases: withRetry(results.cases, retried.cases) };
            code = results.cases.every((found) => found.ok) ? 0 : code;
          }
        }
      }

      // Kept only on a failure when that's what was asked: a flaky flow counts, since it's what one would watch.
      const keep = recorded !== undefined && (tests.recording?.keep === 'all' || (results?.cases.some((found) => !found.ok || found.flaky) ?? true));

      if (recorded && !keep && tests.recording) {
        dropRecording(tests.recording.folder);
      }

      if (results) {
        results = { ...results, ...(keep ? { recording: true } : {}) };
        entry.job = { ...entry.job, tests: results };

        for (const line of testLines(results)) {
          push(line);
        }
      } else {
        push(`fluxon: Maestro wrote no report to ${tests.report}`);
      }

      if (tests.record) {
        writeRunRecord(
          tests.folder,
          {
            ...tests.record,
            id: job.id,
            status: entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed',
            startedAt: job.startedAt,
            endedAt: new Date().toISOString(),
            cases: results?.cases ?? [],
            recording: keep,
          },
          push,
        );
      }
    } else if (tests?.recording && recorded) {
      // Cancelled: nothing to watch it beside.
      dropRecording(tests.recording.folder);
    }

    // A version code from the store goes back out of the file, whether the build worked or not.
    if (planned.android && !planned.android.mac) {
      putBackVersion(planned.android, push);
    }

    if (code === 0 && planned.android && !entry.cancelled) {
      const built = builtOutputs(planned.android, started)[0];

      // Gradle with nothing to redo leaves the last build's file as it was: name that one.
      const unchanged = built ? undefined : builtOutputs(planned.android, 0)[0];

      push(
        built
          ? `fluxon: built ${built}`
          : unchanged
            ? `fluxon: up to date: ${unchanged} (nothing had changed since it was built)`
            : `fluxon: the build finished, but nothing was found in ${planned.android.outputDir}`,
      );
    }

    await pullRequestsSettled(entry);
    clearInterval(flush);

    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }

    entry.job = { ...entry.job, status: entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed', endedAt: new Date().toISOString(), exitCode: code };
    entry.child = undefined;
    sink.job(entry.job);
  })();

  return job;
}

export async function cancelJob(jobId: string): Promise<void> {
  const entry = jobs.get(jobId);

  if (!entry?.child || entry.job.status !== 'running') {
    return;
  }

  entry.cancelled = true;

  // A fluxon.yaml recipe on the Mac has no pid file there: ending its ssh session ends it.
  // An iOS build does (`runIosJob`, detached), and is ended there by it, below.
  if (entry.job.machine === 'mac' && entry.job.recipe === 'fluxon' && !entry.mac) {
    entry.child.kill();

    return;
  }

  if (entry.job.machine === 'mac') {
    // The ssh client's death does not reach a remote process that is not writing, so
    // the job is ended on the Mac, then the client. By tree, children first, not by
    // process group: a detached job runs under `script`, which starts its command in a
    // new session on its own pty, and killing the recorded group left xcodebuild
    // running (seen 2026-09-28).
    const pid = entry.mac?.pid ?? LegacyPidFile;

    await runShellOnMac(`k() { for c in $(pgrep -P "$1"); do k "$c"; done; kill -TERM "$1" 2>/dev/null; }; P=$(cat ${pid} 2>/dev/null) && k "$P"; rm -f ${pid}`);
    entry.child.kill();

    return;
  }

  if (process.platform === 'win32') {
    // Gradle runs under a .bat and a daemon; only the whole tree stops it.
    await run('taskkill', ['/PID', String(entry.child.pid), '/T', '/F']);
  } else if (entry.child.pid) {
    process.kill(-entry.child.pid, 'SIGTERM');
  }
}

// ---------------------------------------------------------------------------------------
// Android on the Mac (2026-12-02, macAndroid.ts): where a build goes, and running it there.

/** Why an Android build can't run on the Mac now. Each is a sentence in project.json's `build`. */
export type MacAndroidProblem =
  | { readonly problem: 'noMacCheckout' }
  | { readonly problem: 'macNotOnBranch' }
  | { readonly problem: 'macNoUpstream'; readonly branch: string }
  | { readonly problem: 'macUnpushed'; readonly branch: string; readonly count: string }
  | { readonly problem: 'macDirtyHere'; readonly count: string }
  | { readonly problem: 'macUnreachable' }
  | { readonly problem: 'macNoCheckoutThere'; readonly folder: string }
  | { readonly problem: 'macDirty' }
  | { readonly problem: 'macNoJava' }
  | { readonly problem: 'macNoAndroidSdk' }
  | { readonly problem: 'macBusy'; readonly command: string };

/**
 * Where an Android build runs. For Auto, `busy` is why this PC was too busy (the build went
 * to the Mac), or with `blocked`, why the Mac couldn't take it after all (it stayed here).
 */
export interface Placement {
  readonly on: 'local' | 'mac';
  readonly auto?: { readonly busy?: BusyReason; readonly blocked?: MacAndroidProblem };
}

/** This PC's files changed and not committed, counting only files git tracks. */
async function trackedChanges(): Promise<number> {
  const status = await git(['status', '--porcelain', '--untracked-files=no']);

  return text(status).split('\n').filter((line) => line.trim()).length;
}

/**
 * Whether the Mac can build this project's Android now, or why not: this PC's code must be
 * committed and pushed (the Mac builds the commit), and the Mac must be reachable, have its
 * checkout, clean, with Java and the Android SDK, and not be building this project already.
 */
export async function macReadyForAndroid(root: string): Promise<MacAndroidProblem | undefined> {
  const checkout = macCheckout();

  if (checkout === undefined) {
    return { problem: 'noMacCheckout' };
  }

  const blocker = blockerFor([`mac:${folderKey(root)}`]);

  if (blocker) {
    return { problem: 'macBusy', command: blocker.command };
  }

  const [local, changed] = await Promise.all([localCode(), trackedChanges()]);
  const branch = local.branch ?? '';

  if (!local.reachable || !branch || branch === 'HEAD') {
    return { problem: 'macNotOnBranch' };
  }

  if (local.unpushed === null) {
    return { problem: 'macNoUpstream', branch };
  }

  if ((local.unpushed ?? 0) > 0) {
    return { problem: 'macUnpushed', branch, count: String(local.unpushed) };
  }

  if (changed > 0) {
    return { problem: 'macDirtyHere', count: String(changed) };
  }

  // One ssh for all of it; each refusal has its own exit code. `macCheckout()` is safe unquoted.
  const mac = await runShellOnMac(
    `${MacAndroidTools} cd ${checkout} 2>/dev/null || exit 10; [ -n "$JAVA_HOME" ] || exit 11; [ -n "$ANDROID_HOME" ] || exit 12; `
      + '[ -z "$(git status --porcelain --untracked-files=no)" ] || exit 13',
    { timeoutMs: 20_000 },
  );
  const refused: Record<number, MacAndroidProblem> = {
    10: { problem: 'macNoCheckoutThere', folder: checkout },
    11: { problem: 'macNoJava' },
    12: { problem: 'macNoAndroidSdk' },
    13: { problem: 'macDirty' },
  };

  return mac.code === 0 ? undefined : (refused[mac.code] ?? { problem: 'macUnreachable' });
}

/** This PC's load: CPU over a second, free memory, and the Android builds Fluxon is running here. */
export async function pcLoad(): Promise<PcLoad> {
  const before = cpus();

  await new Promise((done) => setTimeout(done, 1_000));

  const gradleJobs = [...jobs.values()].filter((entry) => entry.job.status === 'running' && entry.job.machine === 'local' && entry.job.run?.kind === 'android').length;

  return { cpu: cpuBusy(before, cpus()), freeMemory: freemem(), totalMemory: totalmem(), gradleJobs };
}

/**
 * Where an Android build runs: here, or the Mac when asked (refused with the reason when it
 * can't), or for Auto the Mac when this PC is busy and the Mac can take it, here otherwise.
 */
export async function placeAndroid(on: BuildOn, root: string, load: () => Promise<PcLoad> = pcLoad): Promise<Placement | MacAndroidProblem> {
  if (on === 'local') {
    return { on: 'local' };
  }

  if (on === 'mac') {
    return (await macReadyForAndroid(root)) ?? { on: 'mac' };
  }

  const busy = busyReason(await load());

  if (!busy) {
    return { on: 'local', auto: {} };
  }

  const blocked = await macReadyForAndroid(root);

  return blocked ? { on: 'local', auto: { busy, blocked } } : { on: 'mac', auto: { busy } };
}

/** The line a placement adds to the job's log, in project.json's words (`words` is its `t`). */
export function placementNote(placement: Placement, words: (key: string, values?: Record<string, string>) => string): string | undefined {
  if (!placement.auto) {
    return placement.on === 'mac' ? words('build.on.mac') : undefined;
  }

  if (!placement.auto.busy) {
    return words('build.on.autoIdle');
  }

  const busy = words(`build.busy.${placement.auto.busy.code}`, placement.auto.busy.values);

  if (placement.auto.blocked) {
    const { problem, ...values } = placement.auto.blocked;

    return words('build.on.autoBlocked', { busy, why: words(`build.${problem}`, values as Record<string, string>) });
  }

  return words('build.on.autoMac', { busy });
}

/** What `runAndroidOnMac` reports to: the window's job or the CLI, and how a step runs here. */
export interface MacAndroidHooks {
  readonly jobId: string;
  readonly push: (line: string) => void;
  readonly onChild: (child: ChildProcess) => void;
  readonly onMacFiles?: (files: MacJobFiles) => void;
  readonly cancelled: () => boolean;
  readonly runHere: (step: BuildStep) => Promise<number>;
}

/** Runs the key step, its output (the key, as lines for ssh) kept, never logged; its errors logged. */
function keyLines(step: BuildStep, push: (line: string) => void): Promise<{ code: number; lines: string }> {
  return new Promise((resolveKey) => {
    const out: Buffer[] = [];
    const child = spawn(step.command, step.args, { cwd: step.cwd, env: { ...process.env, ...step.env }, windowsHide: true });

    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    onLines(child.stderr!, push);
    child.on('error', (error) => {
      push(error.message);
      resolveKey({ code: -1, lines: '' });
    });
    onFinished(child, (code) => resolveKey({ code, lines: Buffer.concat(out).toString('utf8') }));
  });
}

/** Copies a file from the Mac with scp, beside where a build here leaves it; a partial copy is never left under its name. */
function copyFromMac(from: string, to: string, push: (line: string) => void, onChild: (child: ChildProcess) => void): Promise<number> {
  const part = `${to}.part`;

  mkdirSync(dirname(to), { recursive: true });

  return new Promise((resolveCopy) => {
    // scp names its remote file in SFTP terms, so the path is passed as it is, unquoted.
    const child = spawn('scp', ['-q', ...SshOptions, `${macHost()}:${from}`, part], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    onChild(child);
    onLines(child.stderr!, push);
    child.on('error', (error) => {
      push(error.message);
      resolveCopy(-1);
    });
    onFinished(child, (code) => {
      if (code === 0) {
        rmSync(to, { force: true });
        renameSync(part, to);
      } else {
        rmSync(part, { force: true });
      }

      resolveCopy(code);
    });
  });
}

/**
 * Runs an Android build on the Mac (2026-12-02): this PC's steps first (the version code),
 * the Mac moved onto this PC's branch (`matchMac`, fast-forward only), the key printed for
 * ssh's stdin, the Mac's script detached under `script` as an iOS build is and followed to
 * its end, the output copied back into the folder a build here writes, then this PC's
 * remaining steps (the signer check, the upload, the push). Resolves with the exit code.
 */
export async function runAndroidOnMac(plan: AndroidPlan, hooks: MacAndroidHooks): Promise<number> {
  try {
    return await androidOnMac(plan, hooks);
  } finally {
    // This PC's copy of the version file, which the Mac's script was handed; the Mac puts back its own.
    putBackVersion(plan, hooks.push);
  }
}

async function androidOnMac(plan: AndroidPlan, hooks: MacAndroidHooks): Promise<number> {
  const mac = plan.mac;
  const checkout = macCheckout();

  if (!mac || checkout === undefined) {
    hooks.push("fluxon: this project has no checkout on the Mac yet; set it in the project's settings");

    return 1;
  }

  for (const step of plan.steps) {
    if (hooks.cancelled()) {
      return 1;
    }

    const code = await hooks.runHere(step);

    if (code !== 0) {
      return code;
    }
  }

  hooks.push("fluxon: moving the Mac's checkout onto this PC's branch");

  try {
    await matchMac(hooks.jobId);
  } catch (error) {
    hooks.push(`fluxon: ${error instanceof Error ? error.message : String(error)}`);

    return 1;
  }

  const root = repoRoot();
  const local = await localCode();
  let key = '';

  if (mac.signing) {
    hooks.push('fluxon: the upload key, for the Mac');

    const read = await keyLines(mac.signing, hooks.push);
    const lines = read.lines.trim().split('\n');

    if (read.code !== 0 || lines.length !== SigningFiles.length) {
      hooks.push('fluxon: the upload key could not be read for the Mac');

      return read.code || 1;
    }

    key = `${lines.join('\n')}\n`;
  }

  if (hooks.cancelled()) {
    return 1;
  }

  const project = projectNow();
  const files = macJobFiles(project ? projectName(project) : 'project', hooks.jobId);
  const log = macJobLog(files, '/tmp/android.log');
  const script = macAndroidScript(mac.spec, {
    checkout,
    jobDir: files.dir,
    exitFile: detachedFiles(log).exit,
    path: MacPath,
    commit: local.commit ?? '',
    ...(mac.spec.versionFile ? { versionText: readFileSync(join(root, mac.spec.versionFile), 'utf8') } : {}),
  });
  const secrets = mac.signing ? SigningFiles.map((name) => `${files.dir}/sign/${name}`) : [];

  hooks.onMacFiles?.(files);

  const launched = await run('ssh', [...SshOptions, macHost(), detachedLaunch(log, false, files, undefined, { secrets, alias: '/tmp/android.log' })], { input: `${key}${script}`, timeoutMs: 60_000 });

  key = '';

  if (launched.code !== 0) {
    `${text(launched)}\n${launched.stderr}`.split('\n').filter((line) => line.trim()).forEach(hooks.push);

    return launched.code;
  }

  hooks.push(`fluxon: building on the Mac under script; the whole log is ${log} there, and it keeps going if this window closes.`);

  // The markers are read, not shown: what they say is said below in words.
  const markers: string[] = [];
  const code = await followOnMac(log, files, {
    onChild: hooks.onChild,
    push: (line) => {
      if (line.includes(OutputMarker) || line.includes(AbiMarker)) {
        markers.push(line);
      } else {
        hooks.push(line);
      }
    },
  });

  if (code !== 0 || hooks.cancelled()) {
    return code || 1;
  }

  const output = macOutput(markers);

  if (!output) {
    hooks.push(`fluxon: the Mac's build finished, but didn't say what it built in ${mac.spec.outputDir}`);

    return 1;
  }

  const to = join(plan.outputDir, basename(output.path));

  hooks.push(`fluxon: copying ${basename(output.path)} (${(output.bytes / 1024 ** 2).toFixed(1)} MB) from the Mac`);

  const copied = await copyFromMac(output.path, to, hooks.push, hooks.onChild);

  if (copied !== 0) {
    hooks.push(`fluxon: the build worked on the Mac, but it couldn't be copied here; it is at ${output.path} there`);

    return copied;
  }

  for (const step of mac.after) {
    if (hooks.cancelled()) {
      return 1;
    }

    const code = await hooks.runHere(step);

    if (code !== 0) {
      return code;
    }
  }

  hooks.push(`fluxon: built ${to}`);

  if (missesEmulator(output.abis)) {
    hooks.push(`fluxon: its native code is for ${output.abis?.join(', ')} only, so this PC's x86_64 emulators can't install it; a phone can`);
  }

  return 0;
}
