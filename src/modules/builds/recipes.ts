/**
 * What the Builds module can run, as `orb` command lines, and nothing else.
 *
 * Every recipe is an existing `orb` command, run on the machine that owns it: Gradle
 * here, Xcode on the Mac. CLAUDE.md's rule is that two ways of building one thing is
 * two sets of results to reconcile, so this file composes arguments and builds nothing
 * itself. Pure, so the window can show the exact command before it runs and the tests
 * can pin every line.
 */
import type { MachineId } from '../../shared/types.ts';

export const RecipeIds = [
  'androidPhone',
  'androidWatch',
  'androidBoth',
  'androidRelease',
  'syncMac',
  'iosPrebuild',
  'iosPods',
  'iosSimulator',
  'iosWatch',
  'iosRelease',
] as const;

export type RecipeId = (typeof RecipeIds)[number];

export type OptionId = 'clean' | 'phoneOnly' | 'watchOnly' | 'skipPrebuild' | 'publishOnly' | 'link' | 'noUpload' | 'uploadOnly';

export interface Recipe {
  readonly machine: MachineId;
  readonly group: 'android' | 'ios';

  /** A GitHub release needs a tag, and a guessed one is refused (see `orb release`). */
  readonly needsTag?: boolean;

  /** Signing on the Mac: the keychain is unlocked in the same ssh session first. */
  readonly needsKeychain?: boolean;
  readonly options: readonly OptionId[];
}

export const Recipes: Record<RecipeId, Recipe> = {
  androidPhone: { machine: 'local', group: 'android', options: [] },
  androidWatch: { machine: 'local', group: 'android', options: [] },
  androidBoth: { machine: 'local', group: 'android', options: [] },
  androidRelease: {
    machine: 'local',
    group: 'android',
    needsTag: true,
    options: ['phoneOnly', 'watchOnly', 'skipPrebuild', 'publishOnly'],
  },

  // Runs here and writes there: `orb sync` copies this working tree to the Mac.
  syncMac: { machine: 'local', group: 'ios', options: [] },
  iosPrebuild: { machine: 'mac', group: 'ios', options: ['clean'] },
  iosPods: { machine: 'mac', group: 'ios', options: [] },
  iosSimulator: { machine: 'mac', group: 'ios', options: [] },
  iosWatch: { machine: 'mac', group: 'ios', options: ['link'] },
  iosRelease: { machine: 'mac', group: 'ios', needsKeychain: true, options: ['noUpload', 'uploadOnly'] },
};

/** Where the repository is on the Mac (CLAUDE.md, "Reaching the machines"). */
export const MacRepo = '~/development/orbit';

export type RecipeOptions = Partial<Record<OptionId, boolean>> & { readonly tag?: string };

/** A release tag as `orb release` publishes them: v1.0.0, v1.0.0-alpha.3. */
export function isTag(value: string): boolean {
  return /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(value) && value.length <= 40;
}

/**
 * The arguments after `orb`. Options a recipe does not offer are ignored rather than
 * passed, so the window cannot add a flag the recipe never named.
 */
export function orbArgs(id: RecipeId, options: RecipeOptions = {}): string[] {
  const offered = (option: OptionId) => Recipes[id].options.includes(option) && options[option] === true;

  switch (id) {
    case 'androidPhone':
      return ['build', 'phone'];
    case 'androidWatch':
      return ['build', 'watch'];
    case 'androidBoth':
      return ['build', 'both'];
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
      return ['sync', `mac:${MacRepo}`];
    case 'iosPrebuild':
      return ['ios', 'prebuild', ...(offered('clean') ? ['--clean'] : [])];
    case 'iosPods':
      return ['ios', 'pods'];
    case 'iosSimulator':
      return ['ios', 'build'];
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

/** orb colours its output; the window shows plain text. */
export const stripAnsi = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
