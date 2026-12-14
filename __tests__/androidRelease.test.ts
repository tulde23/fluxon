import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type AndroidPlan, gradleSigningScript, planAndroidBuild, putBackVersion, runAndroidBuild, versionCodeCeiling } from '../src/project/androidBuild.ts';
import { parseProject } from '../src/project/project.ts';
import { androidLine, variantDefaults, variantOptions } from '../src/modules/builds/ProjectRecipes.tsx';
import { androidCommand } from '../src/modules/builds/service.ts';

const require = createRequire(import.meta.url);
const script = join(import.meta.dirname, '..', 'src', 'project', 'play-release.cjs');
const release = require(script) as {
  highestInRange: (listings: object, base?: number, ceiling?: number | null) => number | null;
  decideCode: (input: { current: number; bump: boolean; storeHighest: number | null }) => number;
  readCode: (text: string, kind: 'expo' | 'gradle') => number | null;
  writeCode: (text: string, kind: 'expo' | 'gradle', value: number) => string;
};

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-release-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const gradlew = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
const noKeylo = { ok: false } as const;

function project(yaml: string) {
  const read = parseProject(yaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

const Ink = (android = '') =>
  ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: expo', '    root: .', '    android:', '      id: com.ink.app', ...android.split('\n').filter(Boolean).map((line) => `      ${line}`), ''].join('\n');

describe('a bundle for Play', () => {
  it('takes its number from Play, prebuilds, checks the signer, uploads and pushes, in that order, the key only in the environment', async () => {
    put(`android/${gradlew}`);
    put('app.json', '{ "expo": { "android": {\n  "package": "com.ink.app" } } }');
    put('keys/play.json', '{}');

    const key = join(dir, 'keys', 'play.json').replace(/\\/g, '/');
    const plan = (await planAndroidBuild(project(Ink(`play: { key: file:${key}, track: internal }`)), dir, undefined, 'bundle', {
      keylo: noKeylo,
      prebuild: true,
      bump: true,
      upload: true,
      push: true,
    })) as AndroidPlan;

    expect(plan.steps.map((step) => step.label)).toEqual(['version code', 'prebuild', 'gradle', 'signer', 'upload', 'push']);

    const number = plan.steps[0];

    expect(number?.command).toBe('node');
    expect(number?.args).toEqual(expect.arrayContaining(['number', '--kind', 'expo', '--package', 'com.ink.app', '--base', '0', '--bump', '--store']));
    expect(number?.env).toEqual({ FLUXON_PLAY_KEY: expect.stringMatching(/keys[\\/]play\.json$/) });
    expect(JSON.stringify(plan.steps.map((step) => step.args))).not.toContain('play.json');
    expect(plan.steps.find((step) => step.label === 'signer')?.args).toContain('--strict');
    expect(plan.steps.find((step) => step.label === 'upload')?.args).toEqual(expect.arrayContaining(['upload', '--package', 'com.ink.app', '--track', 'internal']));
    expect(plan.steps.at(-1)?.args.slice(1)).toEqual(['file', dir, 'app.json', 'expo']);
    expect(plan.versionFile).toBe('app.json');
    expect(plan.track).toBe('internal');
  });

  it('needs Keylo for a Play key kept there, and finds its own scripts', async () => {
    put(`android/${gradlew}`);
    put('app.json', '{}');

    expect(await planAndroidBuild(project(Ink('play: { key: keylo:ink/play }')), dir, undefined, 'bundle', { keylo: noKeylo, upload: true })).toEqual({ problem: 'noKeylo' });
    expect(gradleSigningScript()).toMatch(/gradle-signing\.cjs$/);
  });

  it('refuses an upload with no Play key named, before anything runs', async () => {
    put(`android/${gradlew}`);
    put('app.json', '{}');

    expect(await planAndroidBuild(project(Ink()), dir, undefined, 'bundle', { keylo: noKeylo, upload: true })).toEqual({ problem: 'noPlayKey', app: 'ink' });
  });

  it('asks Play nothing and edits nothing for a plain bundle with no Play key', async () => {
    put(`android/${gradlew}`);
    put('app.json', '{}');

    const plan = (await planAndroidBuild(project(Ink()), dir, undefined, 'bundle', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.steps.map((step) => step.label)).toEqual(['gradle', 'signer']);
  });

  it('counts a Wear app\'s codes apart from the phone\'s on one listing', () => {
    const both = project(
      ['fluxon: 1', 'name: Orbit', 'apps:', '  phone:', '    framework: expo', '    root: client', '    android: { id: app.stayorbit, versionCodeBase: 0 }', '  wear:', '    framework: android', '    root: watch/wear', '    android: { id: app.stayorbit, root: ., versionCodeBase: 100000 }', ''].join('\n'),
    );
    const [phone, wear] = both.apps;

    expect(phone && versionCodeCeiling(both, phone)).toBe(100000);
    expect(wear && versionCodeCeiling(both, wear)).toBeUndefined();
  });

  it('names the job and the row by the same fluxon build line', () => {
    expect(androidCommand('inkstat', 'bundle', { prebuild: true, bump: true, upload: true })).toBe('fluxon build inkstat android bundle --prebuild --bump --upload');
    expect(androidLine('inkstat', 'bundle', { push: true, bump: true })).toBe('fluxon build inkstat android bundle --bump --push');
    expect(variantOptions('bundle', 'expo')).toEqual(['prebuild', 'bump', 'upload', 'push']);
    expect(variantOptions('debug', 'android')).toEqual([]);
  });

  it('ticks the whole release for a bundle with a Play track, only the prebuild without one', () => {
    expect(variantDefaults('bundle', 'expo', 'internal')).toEqual({ prebuild: true, bump: true, upload: true, push: true });
    // A number from the store each build: nothing to push to main unless asked.
    expect(variantDefaults('bundle', 'expo', 'internal', true)).toEqual({ prebuild: true, bump: true, upload: true });
    expect(variantDefaults('bundle', 'android', 'internal')).toEqual({ bump: true, upload: true, push: true });
    expect(variantDefaults('bundle', 'expo', undefined)).toEqual({ prebuild: true });
    expect(variantDefaults('release', 'expo', 'internal')).toEqual({});
  });
});

describe('the version code (play-release.cjs)', () => {
  it('reads Play\'s highest for this app only, by its range', () => {
    const listings = {
      bundles: [{ versionCode: 4 }, { versionCode: 100007 }],
      apks: [{ versionCode: 2 }],
      tracks: [{ releases: [{ versionCodes: ['6'] }] }, { releases: [{ versionCodes: ['100009'] }] }],
    };

    expect(release.highestInRange(listings, 0, 100000)).toBe(6);
    expect(release.highestInRange(listings, 100000, null)).toBe(100009);
    expect(release.highestInRange({}, 0, null)).toBeNull();
  });

  it('raises past Play when Play has reached it, bumps on request, and never lowers', () => {
    expect(release.decideCode({ current: 5, bump: false, storeHighest: 7 })).toBe(8);
    expect(release.decideCode({ current: 5, bump: true, storeHighest: null })).toBe(6);
    expect(release.decideCode({ current: 9, bump: false, storeHighest: 7 })).toBe(9);
    expect(release.decideCode({ current: 7, bump: true, storeHighest: 7 })).toBe(8);
  });

  it('edits one number, adding one to an app.json that has none, keeping its line endings', () => {
    const json = '{\r\n  "expo": {\r\n    "android": {\r\n      "package": "com.ink.app"\r\n    }\r\n  }\r\n}\r\n';
    const added = release.writeCode(json, 'expo', 2);

    expect(added).toBe('{\r\n  "expo": {\r\n    "android": {\r\n      "versionCode": 2,\r\n      "package": "com.ink.app"\r\n    }\r\n  }\r\n}\r\n');
    expect(release.readCode(added, 'expo')).toBe(2);
    expect(release.writeCode(added, 'expo', 3)).toBe(added.replace('"versionCode": 2', '"versionCode": 3'));
    expect(release.writeCode('defaultConfig {\n  versionCode 4\n}', 'gradle', 5)).toBe('defaultConfig {\n  versionCode 5\n}');
    expect(release.writeCode('defaultConfig {\n  versionCode = 4\n}', 'gradle', 5)).toBe('defaultConfig {\n  versionCode = 5\n}');
    expect(() => release.readCode('"versionCode": 1, "versionCode": 2', 'expo')).toThrow();
  });

  it('adds it to expo.android, never to a plugin\'s own "android" settings (InkStat\'s app.json)', () => {
    const json = [
      '{',
      '  "expo": {',
      '    "name": "Ink \\"Stat\\" {",',
      '    "android": {',
      '      "package": "com.ink.app",',
      '      "adaptiveIcon": { "backgroundColor": "#F7F3EA" }',
      '    },',
      '    "plugins": [',
      '      ["expo-image-picker", {',
      '        "android": {',
      '          "photosPermission": "x"',
      '        }',
      '      }]',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n');
    const added = release.writeCode(json, 'expo', 2);

    expect(JSON.parse(added).expo.android.versionCode).toBe(2);
    expect(JSON.parse(added).expo.plugins[0][1].android.versionCode).toBeUndefined();
    expect(added.split('\n')[4]).toBe('      "versionCode": 2,');
    expect(() => release.writeCode('{ "expo": { "plugins": [{ "android": {} }] } }', 'expo', 2)).toThrow(/no expo.android/);
  });

  it('bumps a real app.json with no Play key, and the generated Gradle file with it', () => {
    put('app.json', '{\n  "expo": {\n    "android": {\n      "package": "com.ink.app"\n    }\n  }\n}\n');
    put('android/app/build.gradle', 'android {\n  defaultConfig {\n    versionCode 1\n  }\n}\n');

    const out = execFileSync(
      'node',
      [script, 'number', '--file', join(dir, 'app.json'), '--kind', 'expo', '--also', join(dir, 'android', 'app', 'build.gradle'), '--package', 'com.ink.app', '--base', '0', '--bump', '--store'],
      { encoding: 'utf8', env: { ...process.env, FLUXON_PLAY_KEY: '' } },
    );

    expect(out).toContain("wasn't asked");
    expect(out).toContain('version code 1 -> 2 in app.json');
    expect(release.readCode(readFileSync(join(dir, 'app.json'), 'utf8'), 'expo')).toBe(2);
    expect(readFileSync(join(dir, 'android', 'app', 'build.gradle'), 'utf8')).toContain('versionCode 2');
  });
});

describe('a version code from the store is the build\'s only', () => {
  const app = '{ "expo": { "android": {\n  "package": "com.ink.app",\n  "versionCode": 17 } } }';
  const playYaml = () => `play: { key: file:${join(dir, 'keys', 'play.json').replace(/\\/g, '/')}, track: internal }`;
  const storeProject = () => project(Ink(playYaml()).replace('apps:', 'versions:\n  numbers: store\napps:'));

  beforeEach(() => {
    put(`android/${gradlew}`);
    put('app.json', app);
    put('keys/play.json', '{}');
  });

  it('remembers the file to put back, unless the number is pushed or the file is where numbers are kept', async () => {
    const kept = (await planAndroidBuild(storeProject(), dir, undefined, 'bundle', { keylo: noKeylo, upload: true })) as AndroidPlan;

    expect(kept.putBack).toEqual({ file: join(dir, 'app.json'), text: app });

    const pushed = (await planAndroidBuild(storeProject(), dir, undefined, 'bundle', { keylo: noKeylo, upload: true, push: true })) as AndroidPlan;

    expect(pushed.putBack).toBeUndefined();

    const fromFile = (await planAndroidBuild(project(Ink(playYaml()).replace('apps:', 'versions:\n  numbers: file\napps:')), dir, undefined, 'bundle', { keylo: noKeylo, bump: true })) as AndroidPlan;

    expect(fromFile.putBack).toBeUndefined();
  });

  it('puts the file back when only the number changed, and leaves an edit of anyone\'s alone', () => {
    const file = join(dir, 'app.json');
    const plan = { putBack: { file, text: app }, versionFile: 'app.json' } as unknown as AndroidPlan;
    const said: string[] = [];

    writeFileSync(file, app.replace('17', '18'));
    putBackVersion(plan, (line) => said.push(line));
    expect(readFileSync(file, 'utf8')).toBe(app);
    expect(said).toEqual(['fluxon: put app.json back; the store sets the version code each build']);

    const edited = app.replace('17', '18').replace('com.ink.app', 'com.ink.other');

    writeFileSync(file, edited);
    putBackVersion(plan, (line) => said.push(line));
    expect(readFileSync(file, 'utf8')).toBe(edited);
    expect(said.at(-1)).toBe('fluxon: app.json changed during the build, so it was left as it is');
  });

  it('puts it back after a build that fails, too', async () => {
    const file = join(dir, 'app.json');
    const step = (label: string, code: number) => ({ label, command: 'node', args: ['-e', `require('fs').writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(app.replace('17', '18'))}); process.exit(${code})`], cwd: dir });
    const plan = { steps: [step('version code', 0), step('gradle', 1)], putBack: { file, text: app }, versionFile: 'app.json', outputDir: dir, outputExtension: '.aab' } as unknown as AndroidPlan;

    const result = await runAndroidBuild(plan, () => undefined, () => undefined);

    expect(result.code).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(app);
  });
});
