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
  'androidUploadAgain',
  'androidWearUploadAgain',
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
  | 'pushBuildNumber'
  | 'small';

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
   * it: the job outlives fluxon, a closed lid or a dropped network, and the log
   * stays where CLAUDE.md says a release is read from.
   */
  readonly log?: string;
  readonly options: readonly OptionId[];

  /**
   * Sends a bundle already in `dist/` to Play and builds nothing: the form it sends.
   * Such a recipe runs no Gradle, so it never stops the daemons (`stopsGradleFirst`),
   * and it is started only from a failed bundle job's Upload again, never on its own.
   */
  readonly uploads?: BundleForm;
}

export const Recipes: Record<RecipeId, Recipe> = {
  androidPhone: { machine: 'local', uses: ['phone'], group: 'android', options: [] },
  androidWatch: { machine: 'local', uses: ['wear'], group: 'android', options: ['small'] },
  androidBoth: { machine: 'local', uses: ['phone', 'wear'], group: 'android', options: [] },
  androidDebug: { machine: 'local', uses: ['phone'], group: 'android', options: [] },

  // The signed App Bundle for Google Play, checked for its signer (`orb build bundle`).
  // `upload` sends the bundle just built to Play's internal testing (`orb play`).
  // `pushBuildNumber` puts the versionCode on main once the bundle is built, the step
  // iosRelease has after its upload (service.ts); never an orb flag.
  androidBundle: { machine: 'local', uses: ['phone'], group: 'android', options: ['bump', 'skipPrebuild', 'upload', 'pushBuildNumber'] },
  // `pushBuildNumber` the same, for the Wear versionCode in watch/wear/app/build.gradle.kts.
  androidWearBundle: { machine: 'local', uses: ['wear'], group: 'android', options: ['bump', 'upload', 'pushBuildNumber'] },
  // Upload again: the bundle a failed bundle job built and Play never took, sent with
  // `orb play upload --aab` and not rebuilt. It reads only dist/, but it holds the same
  // checkout as the bundle job, because the version-code push that may follow commits,
  // pushes and moves that checkout onto origin's main (push-build-number.cjs), which
  // must not happen under a prebuild or a --bump. Never offered as a row (view.tsx).
  androidUploadAgain: { machine: 'local', uses: ['phone'], group: 'android', options: [], uploads: 'phone' },
  androidWearUploadAgain: { machine: 'local', uses: ['wear'], group: 'android', options: [], uploads: 'watch' },
  androidRelease: {
    machine: 'local',
    uses: ['phone', 'wear'],
    group: 'android',
    needsTag: true,
    // `pruneOld` is not an orb flag: it is a step fluxon runs after `orb release`
    // succeeds (service.ts), so `orbArgs` never passes it.
    options: ['phoneOnly', 'watchOnly', 'skipPrebuild', 'publishOnly', 'pruneOld'],
  },

  // Runs here and writes there: `orb sync` copies this working tree to the Mac.
  syncMac: { machine: 'local', uses: ['mac'], group: 'ios', options: [] },
  iosPrebuild: { machine: 'mac', uses: ['mac'], group: 'ios', options: ['clean'] },
  iosPods: { machine: 'mac', uses: ['mac'], group: 'ios', options: [] },
  // Prebuild and pods run first unless skipped, as the Play bundle's do: without them a
  // watch string or a new Swift file builds stale with nothing failing (2026-10-22).
  iosSimulator: { machine: 'mac', uses: ['mac'], group: 'ios', options: ['skipPrebuild'] },
  iosSimulatorRelease: { machine: 'mac', uses: ['mac'], group: 'ios', options: ['skipPrebuild'] },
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
    && !Recipes[recipe].uploads
    && !running.some((other) => Recipes[other].group === 'android' && Recipes[other].machine === 'local' && !Recipes[other].uploads);
}

/** Whether two recipes write to a checkout in common, and so cannot run at once. */
/**
 * Whether two recipes can't run at once. With a window per project (2026-11-24), the
 * checkouts on this PC are each project's own, so they clash only within one project;
 * the Mac's stays shared by every project, since its jobs share one pid file for Cancel
 * (service.ts) until each job has a folder of its own there.
 */
export function conflicts(a: RecipeId, b: RecipeId, sameProject = true): boolean {
  return Recipes[a].uses.some((workspace) => Recipes[b].uses.includes(workspace) && (sameProject || workspace === 'mac'));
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
      return ['build', 'watch', ...(offered('small') ? ['--small'] : [])];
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
    case 'androidUploadAgain':
    case 'androidWearUploadAgain':
      // Its one argument is a file a failed job built, which no option can name; the
      // service composes it with `uploadArgs` from what that job remembered.
      throw new Error('Upload again starts from a bundle job that built its bundle and failed to upload it');
    case 'syncMac':
      return ['sync', `mac:${macRepo}`];
    case 'iosPrebuild':
      return ['ios', 'prebuild', ...(offered('clean') ? ['--clean'] : [])];
    case 'iosPods':
      return ['ios', 'pods'];
    case 'iosSimulator':
      return ['ios', 'build', ...(offered('skipPrebuild') ? [] : ['--prebuild'])];
    case 'iosSimulatorRelease':
      return ['ios', 'build', '--release', ...(offered('skipPrebuild') ? [] : ['--prebuild'])];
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

/** Which app a Play bundle is: the phone's, or the Wear app's in the same listing. */
export type BundleForm = 'phone' | 'watch';

/**
 * What a bundle job that failed after building leaves behind, for Upload again.
 *
 * `pushBuildNumber` is the failed job's own choice, carried over: the version-code push
 * it skipped because the job failed is the one a successful re-upload owes.
 */
export interface BuiltBundle {
  readonly file: string;
  readonly form: BundleForm;
  readonly pushBuildNumber: boolean;
}

/**
 * A bundle's file name as `orb build bundle` writes it into `dist/`:
 * `orbit-1.0.0-54.aab`, `orbit-wear-1.0.0-100054.aab`. A name and nothing else, so no
 * separator, no `..`, and no other extension can reach the upload's command line.
 */
export function isBundleFile(name: string): boolean {
  return name.length <= 80 && /^orbit(?:-wear)?-\d+(?:\.\d+){1,3}-\d{1,9}\.aab$/.test(name);
}

/** The form a bundle's name says it is; only meaningful for a name `isBundleFile` accepts. */
export const bundleFormOf = (name: string): BundleForm => (name.startsWith('orbit-wear-') ? 'watch' : 'phone');

/**
 * The bundle a job's output says it built and copied into `dist/`, or undefined.
 *
 * Read from the line `orb build bundle` prints once the bundle is signed, checked and
 * copied (build.mjs, `Console.success` after `copyFileSync`): `✔   orbit-1.0.0-54.aab
 * (76 MB) in dist/`. Nothing before it means the bundle is there, so a job that failed
 * in the prebuild, Gradle or the signer check answers undefined. The last such line
 * wins, though a job prints one.
 */
export function builtBundleIn(lines: readonly string[]): { file: string; form: BundleForm } | undefined {
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const file = /^\s*✔\s+(\S+\.aab) \(\d+ MB\) in dist\/\s*$/.exec(stripAnsi(lines[at] ?? ''))?.[1];

    if (file && isBundleFile(file)) {
      return { file, form: bundleFormOf(file) };
    }
  }

  return undefined;
}

/** The Upload again recipe for each form, so its job holds that form's checkout. */
export const uploadRecipeFor = (form: BundleForm): RecipeId => (form === 'watch' ? 'androidWearUploadAgain' : 'androidUploadAgain');

/**
 * The arguments after `orb` that send one bundle to Play: `play upload [watch] --aab
 * <dist>/<file>`, the same call `orb build bundle --upload` makes once it has built.
 * `dist` is the repository's `dist/` folder, from the service; the name is checked here
 * and must agree with the form, so a phone job can never send the watch's bundle to the
 * phone's track or the other way about. Pure, and separators are not this file's to
 * choose, so it joins with `/`, which Node on Windows accepts.
 */
export function uploadArgs(bundle: { file: string; form: BundleForm }, dist: string): string[] {
  if (!isBundleFile(bundle.file) || bundleFormOf(bundle.file) !== bundle.form) {
    throw new Error(`Not a ${bundle.form} bundle in dist/: ${bundle.file}`);
  }

  return ['play', 'upload', ...(bundle.form === 'watch' ? ['watch'] : []), '--aab', `${dist.replace(/[\\/]+$/, '')}/${bundle.file}`];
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

/**
 * The app's version as App Store Connect and Play read it: three numbers, `1.0.2`.
 * The same rule `set-version.cjs` holds, so the window refuses what main would.
 */
export function isAppVersion(value: string): boolean {
  return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value);
}

/** Negative, zero or positive, as `a` is below, at or above `b`, part by part. */
export function compareAppVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);

  for (let i = 0; i < 3; i += 1) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) {
      return (left[i] ?? 0) - (right[i] ?? 0);
    }
  }

  return 0;
}

/** The version to offer after `current`: the patch up by one. */
export function nextAppVersion(current: string): string | undefined {
  if (!isAppVersion(current)) {
    return undefined;
  }

  const [major, minor, patch] = current.split('.').map(Number);

  return `${major}.${minor}.${(patch ?? 0) + 1}`;
}
