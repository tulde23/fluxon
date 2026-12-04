import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type AndroidPlan, builtOutputs, chooseApp, gradleSigningScript, planAndroidBuild } from '../src/project/androidBuild.ts';
import { parseProject } from '../src/project/project.ts';

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-build-'));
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

const Expo = (android: string) =>
  ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: expo', '    root: .', '    android:', '      id: com.ink.app', ...android.split('\n').filter(Boolean).map((line) => `      ${line}`), ''].join('\n');

describe('planning an Android build', () => {
  it('prebuilds an Expo app whose android folder is missing, then runs the variant\'s task', async () => {
    put('app.json', '{}');

    const plan = (await planAndroidBuild(project(Expo('')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.steps.map((step) => [step.label, step.command, step.args.join(' ')])).toEqual([
      ['prebuild', 'npx', 'expo prebuild --platform android --no-install'],
      ['gradle', join(dir, 'android', gradlew), ':app:assembleDebug'],
    ]);
    expect(plan.signer).toEqual({ from: 'none' });
    expect(plan.outputDir).toBe(join(dir, 'android', 'app', 'build', 'outputs', 'apk', 'debug'));
  });

  it('skips the prebuild once the android folder is there, unless asked to clean', async () => {
    put(`android/${gradlew}`);

    const kept = (await planAndroidBuild(project(Expo('')), dir, 'ink', 'bundle', { keylo: noKeylo })) as AndroidPlan;
    const cleaned = (await planAndroidBuild(project(Expo('')), dir, 'ink', 'bundle', { keylo: noKeylo, clean: true })) as AndroidPlan;

    expect(kept.steps.map((step) => step.label)).toEqual(['gradle', 'signer']);
    expect(kept.steps[0]?.args).toEqual([':app:bundleRelease']);
    expect(kept.outputExtension).toBe('.aab');
    expect(cleaned.steps[0]?.args).toContain('--clean');
  });

  it('says a release with no key named is signed as the project says', async () => {
    put(`android/${gradlew}`);

    const plan = (await planAndroidBuild(project(Expo('')), dir, undefined, 'release', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.signer).toEqual({ from: 'project' });
    expect(plan.steps.at(-1)?.command).toBe(join(dir, 'android', gradlew));
  });

  it('hands a key on this PC to Gradle through the environment, never as an argument', async () => {
    put(`android/${gradlew}`);
    put('keys/upload.jks', 'not really a keystore');

    const keystore = join(dir, 'keys', 'upload.jks');
    const plan = (await planAndroidBuild(project(Expo(`signing: { keystore: file:${keystore.replace(/\\/g, '/')}, alias: upload, storePassword: env:STORE_PW }`)), dir, undefined, 'bundle', {
      keylo: noKeylo,
      env: { STORE_PW: 's3cret' },
    })) as AndroidPlan;
    const gradle = plan.steps.find((step) => step.label === 'gradle');

    expect(plan.signer).toEqual({ from: 'local' });
    expect(gradle?.args).toEqual([gradleSigningScript(), join(dir, 'android', gradlew), ':app:bundleRelease']);
    expect(gradle?.env).toMatchObject({ FLUXON_KEY_ALIAS: 'upload', FLUXON_STORE_PASSWORD: 's3cret', FLUXON_KEY_PASSWORD: 's3cret' });
    expect(JSON.stringify(gradle?.args)).not.toContain('s3cret');
  });

  it('refuses a key it cannot find, naming the part', async () => {
    put(`android/${gradlew}`);

    const plan = await planAndroidBuild(project(Expo('signing: { keystore: file:/nowhere/upload.jks, alias: upload, storePassword: env:STORE_PW }')), dir, undefined, 'release', {
      keylo: noKeylo,
      env: {},
    });

    expect(plan).toEqual({ problem: 'keyNotFound', part: 'file:/nowhere/upload.jks' });
  });

  it('needs Keylo for a key kept there', async () => {
    put(`android/${gradlew}`);

    expect(await planAndroidBuild(project(Expo('signing: keylo:ink/android-signing')), dir, undefined, 'release', { keylo: noKeylo })).toEqual({ problem: 'noKeylo' });
  });

  it("runs the hooks around Gradle, in the app's root", async () => {
    put(`android/${gradlew}`);

    const plan = (await planAndroidBuild(project(Expo('hooks:\n  beforeBuild: node scripts/before.mjs\n  afterBuild: node scripts/after.mjs')), dir, undefined, 'debug', {
      keylo: noKeylo,
    })) as AndroidPlan;

    expect(plan.steps.map((step) => [step.label, step.shell === true, step.cwd])).toEqual([
      ['hook beforeBuild', true, dir],
      ['gradle', process.platform === 'win32', join(dir, 'android')],
      ['hook afterBuild', true, dir],
    ]);
  });

  it('tells a hook which build it runs for', async () => {
    put(`android/${gradlew}`);

    const hooks = 'hooks:\n  beforeBuild: node scripts/before.mjs';
    const debug = (await planAndroidBuild(project(Expo(hooks)), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;
    const release = (await planAndroidBuild(project(Expo(hooks)), dir, undefined, 'release', { keylo: noKeylo })) as AndroidPlan;

    expect(debug.steps[0]?.env).toEqual({ FLUXON_PLATFORM: 'android', FLUXON_VARIANT: 'debug', FLUXON_RELEASE: '0' });
    expect(release.steps[0]?.env).toEqual({ FLUXON_PLATFORM: 'android', FLUXON_VARIANT: 'release', FLUXON_RELEASE: '1' });
  });

  it("runs the hooks in the app's root even before the prebuild makes its android folder", async () => {
    put('mobile/app.json', '{}');

    const yaml = ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: expo', '    root: mobile', '    android:', '      id: com.ink.app', '      hooks:', '        beforeBuild: node scripts/before.mjs', '        afterBuild: node scripts/after.mjs', ''].join('\n');
    const plan = (await planAndroidBuild(project(yaml), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.steps.map((step) => [step.label, step.cwd])).toEqual([
      ['hook beforeBuild', join(dir, 'mobile')],
      ['prebuild', join(dir, 'mobile')],
      ['gradle', join(dir, 'mobile', 'android')],
      ['hook afterBuild', join(dir, 'mobile')],
    ]);
  });

  it("installs a JavaScript app's packages before the hook when node_modules is missing, saying why", async () => {
    put(`android/${gradlew}`);
    put('package.json', '{}');
    put('package-lock.json', '{}');

    const plan = (await planAndroidBuild(project(Expo('hooks:\n  beforeBuild: node scripts/before.mjs')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.steps.map((step) => [step.label, step.command, step.cwd, step.shell === true])).toEqual([
      ['npm ci (node_modules is missing)', 'npm ci', dir, true],
      ['hook beforeBuild', 'node scripts/before.mjs', dir, true],
      ['gradle', join(dir, 'android', gradlew), join(dir, 'android'), process.platform === 'win32'],
    ]);
  });

  it('reinstalls when package-lock.json changed since the last install, and not when it is current', async () => {
    put(`android/${gradlew}`);
    put('package.json', '{}');
    put('node_modules/.package-lock.json', '{}');
    put('package-lock.json', '{}');

    const older = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'node_modules', '.package-lock.json'), older, older);

    const changed = (await planAndroidBuild(project(Expo('')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(changed.steps[0]?.label).toBe('npm ci (package-lock.json changed since the last install)');

    const newer = new Date(Date.now() + 60_000);
    utimesSync(join(dir, 'node_modules', '.package-lock.json'), newer, newer);

    const current = (await planAndroidBuild(project(Expo('')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(current.steps.map((step) => step.label)).toEqual(['gradle']);
  });

  it('uses npm install for an app with no lockfile, and only when node_modules is missing', async () => {
    put(`android/${gradlew}`);
    put('package.json', '{}');

    const missing = (await planAndroidBuild(project(Expo('')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(missing.steps[0]?.label).toBe('npm install (node_modules is missing)');

    put('node_modules/x/package.json', '{}');

    const there = (await planAndroidBuild(project(Expo('')), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(there.steps.map((step) => step.label)).toEqual(['gradle']);
  });

  it('wants a Gradle project for an Android app, and an app to build', async () => {
    put('wear/settings.gradle.kts');

    const native = project(['fluxon: 1', 'name: W', 'apps:', '  wear:', '    framework: android', '    root: wear', '    android: { id: a.b }', '  phone:', '    framework: expo', '    root: .', '    android: { id: a.c }', ''].join('\n'));

    expect(await planAndroidBuild(native, dir, 'wear', 'debug', { keylo: noKeylo })).toEqual({ problem: 'noGradle', folder: join(dir, 'wear') });
    expect(chooseApp(native, undefined)).toEqual({ problem: 'whichApp', apps: ['wear', 'phone'] });
    expect(chooseApp(native, 'watch')).toEqual({ problem: 'noApp', apps: ['wear', 'phone'] });
  });

  it('reports only what this build wrote, newest first', () => {
    const plan = { outputDir: join(dir, 'out'), outputExtension: '.apk' } as AndroidPlan;

    put('out/old.apk');
    put('out/notes.txt');

    expect(builtOutputs(plan, Date.now() + 60_000)).toEqual([]);
    expect(builtOutputs(plan, Date.now())).toEqual([join(dir, 'out', 'old.apk')]);
  });
});
