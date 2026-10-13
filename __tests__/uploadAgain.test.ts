import { describe, expect, it } from 'vitest';

import {
  builtBundleIn,
  bundleFormOf,
  isBundleFile,
  orbArgs,
  RecipeIds,
  Recipes,
  stopsGradleFirst,
  uploadArgs,
  uploadRecipeFor,
} from '../src/modules/builds/recipes.ts';

/*
 * What `orb build bundle --upload` prints, as build.mjs and play.mjs write it
 * (`Console.success` is two spaces, a tick, three spaces). The upload failure is the one
 * from 2026-10-13: built, signed, copied into dist/, and then Play was never reached.
 */
const builtThenRefused = [
  '  ✔   versionCode 54 -> 55 in app.json (commit it with the release)',
  'BUILD SUCCESSFUL in 9m 12s',
  '  ✔   Signed with the upload key (checked in the bundle, not the configuration)',
  '  ✔   orbit-1.0.0-55.aab (76 MB) in dist/',
  'Google Play, internal',
  '  ℹ   Uploading orbit-1.0.0-55.aab (76 MB)...',
  '  ✖   Could not reach Play: fetch failed',
  '  ℹ   Trying once more, with a fresh connection and a new edit...',
  '  ✖   Play refused: fetch failed',
];

const watchBuiltThenRefused = [
  '  ✔   Signed with the upload key (checked in the bundle, not the configuration)',
  // Coloured, as when NO_COLOR is not honoured: the console strips it, and so must this.
  '  \x1b[0;32m✔\x1b[0m   orbit-wear-1.0.0-100010.aab (31 MB) in dist/',
  'Google Play, wear:internal',
  '  ✖   Play refused: fetch failed',
];

const failedInGradle = [
  '  ⚠   dist/ already has a bundle for versionCode 55. If that one was uploaded, Play will refuse this one: use --bump.',
  'FAILURE: Build failed with an exception.',
  '  ✖   Gradle failed.',
  '  ℹ   If it mentions MSB3027 or a locked DLL, stop the local API first.',
];

describe('finding the bundle a job built', () => {
  it('reads the phone bundle from the line printed once it is in dist/', () => {
    expect(builtBundleIn(builtThenRefused)).toEqual({ file: 'orbit-1.0.0-55.aab', form: 'phone' });
  });

  it("reads the watch's, coloured or not", () => {
    expect(builtBundleIn(watchBuiltThenRefused)).toEqual({ file: 'orbit-wear-1.0.0-100010.aab', form: 'watch' });
  });

  it('finds nothing in a job that failed before the bundle existed', () => {
    expect(builtBundleIn(failedInGradle)).toBeUndefined();
    expect(builtBundleIn([])).toBeUndefined();
  });

  it('is not fooled by the upload naming the file, or by a path in the line', () => {
    expect(builtBundleIn(['  ℹ   Uploading orbit-1.0.0-55.aab (76 MB)...'])).toBeUndefined();
    expect(builtBundleIn(['  ✔   ../orbit-1.0.0-55.aab (76 MB) in dist/'])).toBeUndefined();
    expect(builtBundleIn(['  ✔   orbit-1.0.0-55.apk (76 MB) in dist/'])).toBeUndefined();
  });
});

describe('a bundle file name', () => {
  it('accepts what orb build bundle writes', () => {
    expect(isBundleFile('orbit-1.0.0-54.aab')).toBe(true);
    expect(isBundleFile('orbit-1.0.0-2.aab')).toBe(true);
    expect(isBundleFile('orbit-wear-1.0.0-100009.aab')).toBe(true);
    expect(bundleFormOf('orbit-wear-1.0.0-100009.aab')).toBe('watch');
    expect(bundleFormOf('orbit-1.0.0-54.aab')).toBe('phone');
  });

  it('refuses paths, parent folders, other extensions and anything else', () => {
    for (const name of [
      'dist/orbit-1.0.0-54.aab',
      '../orbit-1.0.0-54.aab',
      '..\\orbit-1.0.0-54.aab',
      'C:\\orbit-1.0.0-54.aab',
      '/tmp/orbit-1.0.0-54.aab',
      'orbit-1.0.0-54.aab/..',
      'orbit-1..0-54.aab',
      'orbit-1.0.0-54.apk',
      'orbit-1.0.0-54.aab.exe',
      'orbit-1.0.0-54',
      'orbit-1.0.0-abc.aab',
      'orbit-watch-1.0.0-54.aab',
      'orbit-1.0.0-54.aab --validate',
      'orbit-1.0.0-54.aab;calc',
      '-orbit-1.0.0-54.aab',
      '',
    ]) {
      expect(isBundleFile(name), name).toBe(false);
    }
  });
});

describe('the Upload again job', () => {
  it('sends the phone bundle to the phone track, by its exact file in dist/', () => {
    expect(uploadArgs({ file: 'orbit-1.0.0-55.aab', form: 'phone' }, 'D:\\Orbit\\dist')).toEqual([
      'play',
      'upload',
      '--aab',
      'D:\\Orbit\\dist/orbit-1.0.0-55.aab',
    ]);
  });

  it("sends the watch's to the Wear track", () => {
    expect(uploadArgs({ file: 'orbit-wear-1.0.0-100010.aab', form: 'watch' }, '/repo/dist/')).toEqual([
      'play',
      'upload',
      'watch',
      '--aab',
      '/repo/dist/orbit-wear-1.0.0-100010.aab',
    ]);
  });

  it('never validates and never builds: the arguments are the upload and nothing more', () => {
    const args = uploadArgs({ file: 'orbit-1.0.0-55.aab', form: 'phone' }, '/repo/dist');

    expect(args).not.toContain('--validate');
    expect(args).not.toContain('build');
    expect(args).toHaveLength(4);
  });

  it('refuses a name that is not a bundle, or a form the name contradicts', () => {
    expect(() => uploadArgs({ file: '../orbit-1.0.0-55.aab', form: 'phone' }, '/repo/dist')).toThrow();
    expect(() => uploadArgs({ file: 'orbit-wear-1.0.0-100010.aab', form: 'phone' }, '/repo/dist')).toThrow();
    expect(() => uploadArgs({ file: 'orbit-1.0.0-55.aab', form: 'watch' }, '/repo/dist')).toThrow();
  });

  it('holds the checkout of its form, since the version-code push moves it', () => {
    expect(uploadRecipeFor('phone')).toBe('androidUploadAgain');
    expect(uploadRecipeFor('watch')).toBe('androidWearUploadAgain');
    expect(Recipes.androidUploadAgain.uses).toEqual(Recipes.androidBundle.uses);
    expect(Recipes.androidWearUploadAgain.uses).toEqual(Recipes.androidWearBundle.uses);
    expect(RecipeIds.filter((id) => Recipes[id].uploads)).toEqual(['androidUploadAgain', 'androidWearUploadAgain']);
  });

  it('cannot be run as a recipe on its own, having no bundle to name', () => {
    expect(() => orbArgs('androidUploadAgain')).toThrow();
    expect(() => orbArgs('androidWearUploadAgain', { upload: true })).toThrow();
  });

  it('stops no Gradle daemon, and does not keep a phone build from stopping them', () => {
    expect(stopsGradleFirst('androidUploadAgain', [])).toBe(false);
    expect(stopsGradleFirst('androidBundle', ['androidWearUploadAgain'])).toBe(true);
  });
});
