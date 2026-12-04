/**
 * Android builds on the Mac (2026-12-02): only Gradle and what feeds it run there; the
 * version code, the signer check, the upload and the push stay on this PC; the key goes on
 * stdin and reaches Gradle through perl, never an argument; the output comes back. Auto
 * sends a build there only when this PC is busy.
 *
 * The script is run for real under sh, with stand-ins for Java, the SDK and Gradle, in a
 * real git checkout: the commit check, the version file and its restoring, the signing
 * variables and the output's markers are exercised, not just looked at.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import projectText from '../locales/en-US/project.json';
import { androidLine, rememberedBuildOn } from '../src/modules/builds/ProjectRecipes.tsx';
import { androidCommand, detachedLaunch, macJobFiles, placeAndroid, placementNote } from '../src/modules/builds/service.ts';
import { installerFor, installView } from '../src/modules/doctor/install.ts';
import { type AndroidPlan, planAndroidBuild } from '../src/project/androidBuild.ts';
import { busyReason, BusyMemoryBytes, cpuBusy, macAndroidScript, type MacAndroidSpec, macOutput, missesEmulator } from '../src/project/macAndroid.ts';
import { parseProject } from '../src/project/project.ts';
import { createT } from '../src/shared/i18n.ts';

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-mac-android-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noKeylo = { ok: false } as const;
const posix = (path: string) => path.replace(/\\/g, '/');
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';

/** A native Android app, its upload key on this PC and a Play key, as a release needs. */
function nativeApp(): void {
  put(`android/${gradlew}`, '');
  put('android/gradlew', '');
  put('android/app/build.gradle.kts', 'android { defaultConfig { applicationId = "com.ink.app"\n versionCode = 7 } }\n');
  put('keys/upload.jks', 'KEYSTORE');
  put('keys/play.json', '{}');
}

function project(extra = '') {
  const yaml = [
    'fluxon: 1',
    'name: Ink',
    'apps:',
    '  ink:',
    '    framework: android',
    '    root: .',
    '    android:',
    '      id: com.ink.app',
    '      root: android',
    `      signing: { keystore: file:${posix(join(dir, 'keys', 'upload.jks'))}, alias: upload, storePassword: env:INK_STORE, keyPassword: env:INK_KEY }`,
    `      play: { key: file:${posix(join(dir, 'keys', 'play.json'))}, track: internal }`,
    extra,
    '',
  ].join('\n');
  const read = parseProject(yaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

describe('an Android plan for the Mac', () => {
  it('keeps the version code here, sends Gradle to the Mac, and runs the signer check, upload and push here after', async () => {
    nativeApp();

    const plan = (await planAndroidBuild(project(), dir, undefined, 'bundle', {
      keylo: noKeylo,
      on: 'mac',
      bump: true,
      upload: true,
      push: true,
      env: { INK_STORE: 's', INK_KEY: 'k' },
    })) as AndroidPlan;

    expect(plan).not.toHaveProperty('problem');
    expect(plan.steps.map((step) => step.label)).toEqual(['version code']);
    expect(plan.mac?.after.map((step) => step.label)).toEqual(['signer', 'upload', 'push']);
    expect(plan.mac?.spec).toMatchObject({ framework: 'android', androidRoot: 'android', task: ':app:bundleRelease', outputDir: 'android/app/build/outputs/bundle/release', outputExtension: '.aab', signed: true, versionFile: 'android/app/build.gradle.kts' });

    // The key step prints the key for ssh; this PC's values are its environment, never its arguments.
    const key = plan.mac?.signing;

    expect(key?.args.join(' ')).toMatch(/signing-payload\.cjs$/);
    expect(key?.env).toEqual({ FLUXON_KEYSTORE: posix(join(dir, 'keys', 'upload.jks')), FLUXON_KEY_ALIAS: 'upload', FLUXON_STORE_PASSWORD: 's', FLUXON_KEY_PASSWORD: 'k' });
    expect(plan.signer).toEqual({ from: 'local' });
  });

  it('sends a debug build with no key, and nothing to run here', async () => {
    nativeApp();

    const plan = (await planAndroidBuild(project(), dir, undefined, 'debug', { keylo: noKeylo, on: 'mac' })) as AndroidPlan;

    expect(plan.steps).toEqual([]);
    expect(plan.mac?.signing).toBeUndefined();
    expect(plan.mac?.after).toEqual([]);
    expect(plan.mac?.spec).toMatchObject({ task: ':app:assembleDebug', outputDir: 'android/app/build/outputs/apk/debug', outputExtension: '.apk', signed: false });
  });

  it("doesn't need a pinned Flutter here: the Mac's is the one it builds with", async () => {
    put('pubspec.yaml', 'name: ink\nversion: 1.0.0+1\ndependencies:\n  flutter:\n    sdk: flutter\n');
    put('.fvmrc', '{ "flutter": "3.35.2" }');
    put('android/app/build.gradle.kts', '');

    const flutter = parseProject(['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: flutter', '    root: .', '    android:', '      id: com.ink.app', ''].join('\n'), dir).project;
    const plan = (await planAndroidBuild(flutter as NonNullable<typeof flutter>, dir, undefined, 'debug', { keylo: noKeylo, on: 'mac', env: {}, home: join(dir, 'home') })) as AndroidPlan;

    expect(plan.mac?.spec).toMatchObject({ framework: 'flutter', flutterVersion: '3.35.2', outputDir: 'build/app/outputs/apk/debug' });
  });
});

describe("the Mac's script", () => {
  const spec = (overrides: Partial<MacAndroidSpec> = {}): MacAndroidSpec => ({
    framework: 'android',
    appRoot: '.',
    androidRoot: 'android',
    task: ':app:assembleDebug',
    variant: 'debug',
    clean: false,
    prebuild: false,
    hooks: {},
    outputDir: 'android/app/build/outputs/apk/debug',
    outputExtension: '.apk',
    signed: false,
    ...overrides,
  });
  const where = { checkout: '~/development/ink', jobDir: '/tmp/fluxon/ink/job', exitFile: '/tmp/fluxon/ink/job/android.exit', path: '', commit: 'a'.repeat(40) };

  it("runs the hooks in the app's root, which is there before the prebuild makes the Gradle folder", () => {
    const script = macAndroidScript(spec({ framework: 'expo', appRoot: 'mobile', androidRoot: 'mobile/android', hooks: { beforeBuild: 'node scripts/before.mjs', afterBuild: 'node scripts/after.mjs' } }), where);

    expect(script).toContain(`(export FLUXON_PLATFORM='android' FLUXON_VARIANT='debug' FLUXON_RELEASE='0'; cd "$A" && node scripts/before.mjs) || fail "the beforeBuild hook failed"`);
    expect(script).toContain(`(export FLUXON_PLATFORM='android' FLUXON_VARIANT='debug' FLUXON_RELEASE='0'; cd "$A" && node scripts/after.mjs) || fail "the afterBuild hook failed"`);
    expect(script).not.toContain('(cd "$G" && node');
    expect(script.indexOf('scripts/before.mjs')).toBeLessThan(script.indexOf('expo prebuild'));
  });

  it('builds only the commit it is given, and refuses a task or commit it would have to quote', () => {
    expect(macAndroidScript(spec(), where)).toContain(`[ "$AT" = ${'a'.repeat(40)} ]`);
    expect(() => macAndroidScript(spec({ task: ':app:x; rm -rf ~' }), where)).toThrow();
    expect(() => macAndroidScript(spec(), { ...where, commit: 'main' })).toThrow();
  });

  it('hands the key to Gradle from files, never as an argument, and deletes them however it ends', () => {
    const script = macAndroidScript(spec({ signed: true, variant: 'bundle', task: ':app:bundleRelease', outputExtension: '.aab' }), where);

    expect(script).toContain(`rm -rf "$J/sign"`);
    expect(script).toContain('ORG_GRADLE_PROJECT_android.injected.signing.store.password"} = r("$d/storePassword")');
    expect(script).toContain('exec @ARGV');
  });

  it('builds a pinned Flutter only with that version', () => {
    const script = macAndroidScript(spec({ framework: 'flutter', flutterVersion: '3.35.2' }), where);

    expect(script).toContain("V='3.35.2'");
    expect(script).toContain('flutter build apk --debug --config-only');
    expect(script).not.toContain('$HOME/development/flutter/bin');
  });
});

const sh = spawnSync('sh', ['-c', 'command -v perl && command -v git'], { encoding: 'utf8' }).status === 0;
const pathEntry = (path: string) => posix(path).replace(/^([A-Za-z]):/, (_match, drive: string) => `/${drive.toLowerCase()}`);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function tool(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

describe.skipIf(!sh)("the Mac's script, run", { timeout: 60_000 }, () => {
  function checkout(): { root: string; commit: string } {
    const root = join(dir, 'mac');

    mkdirSync(root, { recursive: true });
    git(root, 'init', '--quiet', '-b', 'main');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(root, 'version.txt'), 'versionCode 7\n');
    // A Gradle wrapper that records what signing it was given, and writes an APK holding arm64 code only.
    mkdirSync(join(root, 'android'), { recursive: true });
    writeFileSync(
      join(root, 'android', 'gradlew'),
      [
        '#!/bin/sh',
        'echo "gradle $*"',
        'echo "alias=$(env | grep -c "ORG_GRADLE_PROJECT_android.injected.signing.key.alias=upload")"',
        'echo "version=$(cat ../version.txt)"',
        'mkdir -p app/build/outputs/apk/release && cp "$FLUXON_TEST_APK" app/build/outputs/apk/release/app-release.apk',
        '',
      ].join('\n'),
    );
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', 'Start');

    return { root, commit: git(root, 'rev-parse', 'HEAD') };
  }

  function job(): { jobDir: string; bin: string; env: NodeJS.ProcessEnv } {
    const jobDir = join(dir, 'job');
    const bin = join(dir, 'bin');
    const java = join(dir, 'jdk');
    const sdk = join(dir, 'sdk');
    const apk = join(dir, 'fixture.apk');

    tool(join(java, 'bin', 'java'), 'echo \'openjdk version "17.0.13" 2024-10-15\' >&2');
    mkdirSync(join(sdk, 'licenses'), { recursive: true });
    // An APK's native code, as unzip -Z1 lists what matches lib/*: arm64 only.
    tool(join(bin, 'unzip'), 'printf "lib/arm64-v8a/libapp.so\\nlib/arm64-v8a/libflutter.so\\n"');
    writeFileSync(apk, 'APK');
    mkdirSync(join(jobDir, 'sign'), { recursive: true });

    for (const [name, value] of [['keystore', 'KEYSTORE'], ['alias', 'upload'], ['storePassword', 's3cret'], ['keyPassword', 's3cret']]) {
      writeFileSync(join(jobDir, 'sign', name as string), value as string);
    }

    return { jobDir, bin, env: { ...process.env, JAVA_HOME: posix(java), ANDROID_HOME: posix(sdk), FLUXON_TEST_APK: posix(apk) } };
  }

  it('builds the commit with the key and this PC\'s version file, names the output, then puts the file back and deletes the key', () => {
    const { root, commit } = checkout();
    const { jobDir, bin, env } = job();
    const script = macAndroidScript(
      {
        framework: 'android',
        appRoot: '.',
        androidRoot: 'android',
        task: ':app:assembleRelease',
        variant: 'release',
        clean: false,
        prebuild: false,
        hooks: { beforeBuild: 'echo before-hook' },
        outputDir: 'android/app/build/outputs/apk/release',
        outputExtension: '.apk',
        versionFile: 'version.txt',
        signed: true,
      },
      { checkout: posix(root), jobDir: posix(jobDir), exitFile: posix(join(jobDir, 'exit')), path: `export PATH="${pathEntry(bin)}:$PATH";`, commit, versionText: 'versionCode 8\n' },
    );

    writeFileSync(join(jobDir, 'run.sh'), script);

    const done = spawnSync('sh', [posix(join(jobDir, 'run.sh'))], { encoding: 'utf8', env });
    const out = `${done.stdout}${done.stderr}`;

    expect(done.status, out).toBe(0);
    expect(out).toContain('before-hook');
    expect(out).toContain('gradle :app:assembleRelease --console=plain');
    expect(out).toContain('alias=1');
    expect(out).toContain('version=versionCode 8');
    expect(out).not.toContain('s3cret');

    const output = macOutput(out.split('\n'));

    expect(output?.path).toMatch(/android\/app\/build\/outputs\/apk\/release\/app-release\.apk$/);
    expect(output?.bytes).toBe(3);
    expect(output?.abis).toEqual(['arm64-v8a']);
    expect(missesEmulator(output?.abis)).toBe(true);

    // The key is gone, the version file is the commit's again, and the exit code was written.
    expect(existsSync(join(jobDir, 'sign'))).toBe(false);
    expect(readFileSync(join(root, 'version.txt'), 'utf8')).toBe('versionCode 7\n');
    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(readFileSync(join(jobDir, 'exit'), 'utf8').trim()).toBe('0');
  });

  it("refuses a checkout that isn't at this PC's commit", () => {
    const { root } = checkout();
    const { jobDir, bin, env } = job();
    const script = macAndroidScript(
      {
        framework: 'android',
        appRoot: '.',
        androidRoot: 'android',
        task: ':app:assembleDebug',
        variant: 'debug',
        clean: false,
        prebuild: false,
        hooks: {},
        outputDir: 'android/app/build/outputs/apk/debug',
        outputExtension: '.apk',
        signed: false,
      },
      { checkout: posix(root), jobDir: posix(jobDir), exitFile: posix(join(jobDir, 'exit')), path: `export PATH="${pathEntry(bin)}:$PATH";`, commit: 'b'.repeat(40) },
    );

    writeFileSync(join(jobDir, 'run.sh'), script);

    const done = spawnSync('sh', [posix(join(jobDir, 'run.sh'))], { encoding: 'utf8', env });

    expect(done.status).toBe(1);
    expect(done.stderr).toContain('not bbbbbbbbbb, the commit this PC is on');
    expect(done.stdout).not.toContain('gradle');
  });
});

describe('the launch', () => {
  it('reads one key line per file into a folder only this user can read, and logs to its own name', () => {
    const files = macJobFiles('Ink', 'job-1');
    const launch = detachedLaunch('/tmp/fluxon/ink/job-1/android.log', false, files, undefined, {
      secrets: ['keystore', 'alias'].map((name) => `${files.dir}/sign/${name}`),
      alias: '/tmp/android.log',
    });

    expect(launch.match(/IFS= read -r FLUXON_KEY/g)).toHaveLength(2);
    expect(launch).toContain(`base64 -D > ${files.dir}/sign/keystore`);
    expect(launch).toContain('umask 077');
    expect(launch).toContain('ln -sf /tmp/fluxon/ink/job-1/android.log /tmp/android.log');
    expect(launch).not.toContain('android.log /tmp/ios.log');
  });
});

describe('Auto', () => {
  const idle = { cpu: 0.2, freeMemory: 16 * 1024 ** 3, totalMemory: 32 * 1024 ** 3, gradleJobs: 0 };

  it('calls this PC busy for another Gradle build, a busy processor, or little free memory', () => {
    expect(busyReason(idle)).toBeUndefined();
    expect(busyReason({ ...idle, gradleJobs: 1 })?.code).toBe('gradleRunning');
    expect(busyReason({ ...idle, cpu: 0.92 })).toEqual({ code: 'cpuBusy', values: { percent: '92' } });
    expect(busyReason({ ...idle, freeMemory: BusyMemoryBytes - 1 })?.code).toBe('lowMemory');
    // A big PC with a few GB free is not busy: what Gradle needs is a number, not a share.
    expect(busyReason({ ...idle, totalMemory: 64 * 1024 ** 3, freeMemory: 5.6 * 1024 ** 3 })).toBeUndefined();
  });

  it('measures the processor between two samples of every core', () => {
    const core = (idleTime: number, user: number) => ({ times: { user, nice: 0, sys: 0, idle: idleTime, irq: 0 } });

    expect(cpuBusy([core(0, 0), core(0, 0)], [core(25, 75), core(25, 75)])).toBe(0.75);
    expect(cpuBusy([core(0, 0)], [core(0, 0)])).toBe(0);
  });

  it('builds here when this PC is idle, and says so', async () => {
    const placement = await placeAndroid('auto', dir, async () => idle);
    const t = createT(projectText);

    expect(placement).toEqual({ on: 'local', auto: {} });
    expect(placementNote(placement as Exclude<typeof placement, { problem: string }>, (key, values) => t(key as never, values))).toBe(t('build.on.autoIdle'));
  });

  it('says why the Mac took it, or why it could not', () => {
    const t = createT(projectText);
    const words = (key: string, values?: Record<string, string>) => t(key as never, values);

    expect(placementNote({ on: 'mac', auto: { busy: { code: 'cpuBusy', values: { percent: '92' } } } }, words)).toContain('its processor is 92% busy');
    expect(placementNote({ on: 'local', auto: { busy: { code: 'gradleRunning', values: {} }, blocked: { problem: 'macUnpushed', branch: 'main', count: '2' } } }, words)).toContain('main has 2 commits');
    expect(placementNote({ on: 'local' }, words)).toBeUndefined();
  });
});

describe('the Builds tab and the CLI', () => {
  it('names where it builds in the command', () => {
    expect(androidLine('ink', 'debug', {}, 'mac')).toBe('fluxon build ink android debug --on mac');
    expect(androidLine('ink', 'debug', {})).toBe('fluxon build ink android debug');
    expect(androidCommand('ink', 'bundle', { upload: true }, 'auto')).toBe('fluxon build ink android bundle --upload --on auto');
  });

  it('builds here when the remembered choice cannot be read', () => {
    expect(rememberedBuildOn('/p/fluxon.yaml', 'ink')).toBe('local');
  });
});

describe("Doctor's checks for building Android on the Mac", () => {
  it('installs a JDK Homebrew needs no sudo for, and the SDK tools', () => {
    expect(installerFor('macJava', { platform: 'win32', manager: true }, true)).toEqual({ kind: 'run', machine: 'mac', command: 'brew', args: ['install', 'openjdk@17'] });
    // The SDK's tools are Java programs: one Install brings Java first, then them.
    const sdk = installerFor('macAndroidSdk', { platform: 'win32', manager: true }, true);

    expect(sdk).toEqual({ kind: 'run', machine: 'mac', command: 'brew', args: ['install', 'openjdk@17'], then: ['install', '--cask', 'android-commandlinetools'] });
    expect(sdk && installView(sdk)).toEqual({ kind: 'run', line: 'brew install openjdk@17 && brew install --cask android-commandlinetools' });

    // Installed, with its licenses not yet accepted: the one thing left is accepting them.
    const licenses = installerFor('macAndroidSdk', { platform: 'win32', manager: true }, true, undefined, { sdkUnlicensed: true });

    expect(licenses && installView(licenses)).toEqual({ kind: 'run', line: 'sdkmanager --licenses', licenses: true });
  });
});
