/**
 * What the Builds module can run, as `orb` command lines, and nothing else.
 *
 * Every recipe is an existing `orb` command, run on the machine that owns it: Gradle
 * here, Xcode on the Mac. CLAUDE.md's rule is that two ways of building one thing is
 * two sets of results to reconcile, so this file composes arguments and builds nothing
 * itself. Pure, so the window can show the exact command before it runs and the tests
 * can pin every line.
 */
import { DefaultMacRepo } from '../../shared/settings.ts';
import type { MachineId } from '../../shared/types.ts';

export const RecipeIds = [
  'androidPhone',
  'androidWatch',
  'androidBoth',
  'androidDebug',
  'androidBundle',
  'androidWearBundle',
  'androidRelease',
  'syncMac',
  'iosPrebuild',
  'iosPods',
  'iosSimulator',
  'iosSimulatorRelease',
  'iosWatch',
  'iosRelease',
] as const;

export type RecipeId = (typeof RecipeIds)[number];

export type OptionId =
  | 'clean'
  | 'phoneOnly'
  | 'watchOnly'
  | 'skipPrebuild'
  | 'bump'
  | 'upload'
  | 'publishOnly'
  | 'pruneOld'
  | 'link'
  | 'noUpload'
  | 'uploadOnly'
  | 'pushBuildNumber';

/**
 * The checkouts a build writes to, which is what decides whether two can run at once.
 *
 * Not the machine: one job per machine was the rule until 2026-09-29, and it stopped a
 * watch build waiting on a phone build that shares nothing with it. What two builds
 * must not share is a tree one of them rewrites. `phone` is `client/android`: two Gradle
 * builds in one project fight over its build directories and locks, and the bundle and
 * the GitHub release also prebuild, which deletes and regenerates the whole tree under
 * whatever else is building in it (CLAUDE.md "A Gradle daemon will break the next build");
 * `wear` is the separate `watch/wear` Gradle project; `mac` is the Mac's checkout,
 * which every iOS recipe builds in and `orb sync` writes into. Mac jobs also share one
 * pid file for Cancel (service.ts), which `mac` covers too.
 */
export type Workspace = 'phone' | 'wear' | 'mac';

export interface Recipe {
  readonly machine: MachineId;
  readonly uses: readonly Workspace[];
  readonly group: 'android' | 'ios';

  /** A GitHub release needs a tag, and a guessed one is refused (see `orb release`). */
  readonly needsTag?: boolean;

  /** Signing on the Mac: the keychain is unlocked in the same ssh session first. */
  readonly needsKeychain?: boolean;

  /**
   * Runs detached on the Mac under `script`, into this log, and is followed by tailing
   * it: the job outlives orb-insights, a closed lid or a dropped network, and the log
   * stays where CLAUDE.md says a release is read from.
   */
  readonly log?: string;
  readonly options: readonly OptionId[];
}

export const Recipes: Record<RecipeId, Recipe> = {
  androidPhone: { machine: 'local', uses: ['phone'], group: 'android', options: [] },
  androidWatch: { machine: 'local', uses: ['wear'], group: 'android', options: [] },
  androidBoth: { machine: 'local', uses: ['phone', 'wear'], group: 'android', options: [] },
  androidDebug: { machine: 'local', uses: ['phone'], group: 'android', options: [] },

  // The signed App Bundle for Google Play, checked for its signer (`orb build bundle`).
  // `upload` sends the bundle just built to Play's internal testing (`orb play`).
  // `pushBuildNumber` puts the versionCode on master once the bundle is built, the step
  // iosRelease has after its upload (service.ts); never an orb flag.
  androidBundle: { machine: 'local', uses: ['phone'], group: 'android', options: ['bump', 'skipPrebuild', 'upload', 'pushBuildNumber'] },
  // `pushBuildNumber` the same, for the Wear versionCode in watch/wear/app/build.gradle.kts.
  androidWearBundle: { machine: 'local', uses: ['wear'], group: 'android', options: ['bump', 'upload', 'pushBuildNumber'] },
  androidRelease: {
    machine: 'local',
    uses: ['phone', 'wear'],
    group: 'android',
    needsTag: true,
    // `pruneOld` is not an orb flag: it is a step orb-insights runs after `orb release`
    // succeeds (service.ts), so `orbArgs` never passes it.
    options: ['phoneOnly', 'watchOnly', 'skipPrebuild', 'publishOnly', 'pruneOld'],
  },

  // Runs here and writes there: `orb sync` copies this working tree to the Mac.
  syncMac: { machine: 'local', uses: ['mac'], group: 'ios', options: [] },
  iosPrebuild: { machine: 'mac', uses: ['mac'], group: 'ios', options: ['clean'] },
  iosPods: { machine: 'mac', uses: ['mac'], group: 'ios', options: [] },
  iosSimulator: { machine: 'mac', uses: ['mac'], group: 'ios', options: [] },
  iosSimulatorRelease: { machine: 'mac', uses: ['mac'], group: 'ios', options: [] },
  iosWatch: { machine: 'mac', uses: ['mac'], group: 'ios', options: ['link'] },
  // `pushBuildNumber` is a step after the upload (service.ts), never an orb flag.
  iosRelease: {
    machine: 'mac',
    uses: ['mac'],
    group: 'ios',
    needsKeychain: true,
    log: '/tmp/ios.log',
    options: ['noUpload', 'uploadOnly', 'pushBuildNumber'],
  },
};

/**
 * Whether to stop this PC's Gradle and Kotlin daemons before a recipe starts.
 *
 * A daemon left by Android Studio, or by an earlier build, holds files under
 * `client/android`, and the prebuild a phone build runs deletes and regenerates that
 * tree: it fails partway with EBUSY and leaves it half-deleted (CLAUDE.md "A Gradle
 * daemon will break the next build"). So a recipe that builds in `phone` stops them
 * first, unless another Android job is running: daemons are shared between Gradle
 * projects, and the Wear build may run beside a phone build by design.
 */
export function stopsGradleFirst(recipe: RecipeId, running: readonly RecipeId[]): boolean {
  return Recipes[recipe].uses.includes('phone')
    && !running.some((other) => Recipes[other].group === 'android' && Recipes[other].machine === 'local');
}

/** Whether two recipes write to a checkout in common, and so cannot run at once. */
export function conflicts(a: RecipeId, b: RecipeId): boolean {
  return Recipes[a].uses.some((workspace) => Recipes[b].uses.includes(workspace));
}

export type RecipeOptions = Partial<Record<OptionId, boolean>> & {
  readonly tag?: string;

  /** The release `pruneOld` deletes once the new one is published. */
  readonly previous?: string;
};

/** A release tag as `orb release` publishes them: v1.0.0, v1.0.0-alpha.3. */
export function isTag(value: string): boolean {
  return /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(value) && value.length <= 40;
}

/**
 * The arguments after `orb`. Options a recipe does not offer are ignored rather than
 * passed, so the window cannot add a flag the recipe never named.
 *
 * `macRepo` is where Sync sends the tree. This file is pure, so it cannot read Settings
 * itself: the service passes the effective `macRepo()`, and only the window's preview
 * of a recipe falls back to the default.
 */
export function orbArgs(id: RecipeId, options: RecipeOptions = {}, macRepo: string = DefaultMacRepo): string[] {
  const offered = (option: OptionId) => Recipes[id].options.includes(option) && options[option] === true;

  switch (id) {
    case 'androidPhone':
      return ['build', 'phone'];
    case 'androidWatch':
      return ['build', 'watch'];
    case 'androidBoth':
      return ['build', 'both'];
    case 'androidDebug':
      return ['build', 'debug'];
    case 'androidWearBundle':
      return ['build', 'bundle', 'watch', ...(offered('bump') ? ['--bump'] : []), ...(offered('upload') ? ['--upload'] : [])];
    case 'androidBundle':
      return [
        'build',
        'bundle',
        ...(offered('bump') ? ['--bump'] : []),
        ...(offered('skipPrebuild') ? ['--skip-prebuild'] : []),
        ...(offered('upload') ? ['--upload'] : []),
      ];
    case 'androidRelease': {
      if (!options.tag || !isTag(options.tag)) {
        throw new Error('A release needs a tag such as v1.0.0-alpha.3');
      }

      if (offered('phoneOnly') && offered('watchOnly')) {
        throw new Error('Phone only and watch only cannot both be chosen');
      }

      return [
        'release',
        options.tag,
        ...(offered('phoneOnly') ? ['--phone-only'] : []),
        ...(offered('watchOnly') ? ['--watch-only'] : []),
        ...(offered('skipPrebuild') ? ['--skip-prebuild'] : []),
        ...(offered('publishOnly') ? ['--publish-only'] : []),
      ];
    }
    case 'syncMac':
      return ['sync', `mac:${macRepo}`];
    case 'iosPrebuild':
      return ['ios', 'prebuild', ...(offered('clean') ? ['--clean'] : [])];
    case 'iosPods':
      return ['ios', 'pods'];
    case 'iosSimulator':
      return ['ios', 'build'];
    case 'iosSimulatorRelease':
      return ['ios', 'build', '--release'];
    case 'iosWatch':
      return ['ios', 'watch', ...(offered('link') ? ['--build'] : [])];
    case 'iosRelease':
      if (offered('noUpload') && offered('uploadOnly')) {
        throw new Error('Upload only and no upload cannot both be chosen');
      }

      return [
        'ios',
        'release',
        ...(offered('noUpload') ? ['--no-upload'] : []),
        ...(offered('uploadOnly') ? ['--upload-only'] : []),
      ];
  }
}

/**
 * The lines worth seeing in a build log. Xcode's command lines contain `error`,
 * `failed` and `export` as flags and paths, so a loose match drowns the real problems
 * in thousands of false ones (CLAUDE.md, "Filter that log narrowly"); these are the
 * patterns that held up, plus Gradle's.
 */
export function isProblem(line: string): boolean {
  return (
    /^[^ ]+:\d+:\d+: error:/.test(line)
    || /\*\* [A-Z ]+(SUCCEEDED|FAILED) \*\*/.test(line)
    || /^e: /.test(line)
    || /^FAILURE: |^BUILD (SUCCESSFUL|FAILED)|^\* What went wrong:/.test(line)
    || /^(✖|×|ERROR:?) /.test(line)
  );
}

/**
 * orb colours its output; the window shows plain text. A log written by `script` also
 * carries the pty's carriage returns, and starts with the `^D` and backspaces it echoes
 * for the closed stdin.
 */
export const stripAnsi = (line: string) =>
  line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').replace(/^(?:\x04|\^D)\x08*/, '');

/**
 * The tag after `latest`: the prerelease number up by one (`v1.0.0-alpha.27` to
 * `-alpha.28`), a first number for a bare label (`-beta` to `-beta.1`), otherwise the
 * patch (`v1.0.0` to `v1.0.1`). Anything in `taken` is skipped, so a tag that exists
 * without a release (pushed by hand, or a release deleted) is never offered: `gh
 * release create` would refuse it after the whole build had run.
 */
export function nextTag(latest: string, taken: readonly string[] = []): string | undefined {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*?))?(?:\.(\d+))?$/.exec(latest);

  if (!match) {
    return undefined;
  }

  const [, major, minor, patch, label, number] = match;
  const bump = (n: number) =>
    label ? `v${major}.${minor}.${patch}-${label}.${n}` : `v${major}.${minor}.${Number(patch) + n}`;
  let step = label ? Number(number ?? 0) + 1 : 1;
  let candidate = bump(step);

  while (taken.includes(candidate)) {
    step += 1;
    candidate = bump(step);
  }

  return candidate;
}
