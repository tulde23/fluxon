/**
 * A Flutter version the project pins with FVM (2026-12-02): found in `.fvmrc`, built with
 * only that SDK, here and on the Mac, and installed by `fvm install`. go-mobile, pinned to
 * 3.35.2, was built with 3.50.1 from the PATH, which rewrote its Gradle properties and
 * pubspec.lock and then refused its Gradle.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import projectText from '../locales/en-US/project.json';
import { pathFromRegistry, registryValue } from '../src/engine/windowsEnv.ts';
import { installerFor, installView } from '../src/modules/doctor/install.ts';
import { type AndroidPlan, planAndroidBuild, problemValues } from '../src/project/androidBuild.ts';
import { flutterPin, fvmCaches, macPinnedFlutter, pinnedFlutter } from '../src/project/flutterSdk.ts';
import { type IosPlan, iosScript, planIosBuild } from '../src/project/iosBuild.ts';
import { parseProject } from '../src/project/project.ts';
import { createT } from '../src/shared/i18n.ts';

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-pin-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noKeylo = { ok: false } as const;
const windows = process.platform === 'win32';
const flutterFile = windows ? 'flutter.bat' : 'flutter';

/** A Flutter app in `app/`, as go-mobile's is at its root. */
function flutterApp(root = 'app'): void {
  put(`${root}/pubspec.yaml`, 'name: ink\nversion: 1.0.0+1\ndependencies:\n  flutter:\n    sdk: flutter\n');
  put(`${root}/android/settings.gradle.kts`);
  put(`${root}/android/app/build.gradle.kts`, 'android { defaultConfig { applicationId = "com.ink.app" } }\n');
  put(`${root}/ios/Runner.xcworkspace/contents.xcworkspacedata`);
}

function project(root = 'app') {
  const yaml = ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: flutter', `    root: ${root}`, '    android:', '      id: com.ink.app', '    ios:', '      scheme: Runner', '      id: com.ink.app', ''].join('\n');
  const read = parseProject(yaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

/** An installed SDK in an FVM cache: just its `bin/flutter`. */
function installed(cache: string, version: string): string {
  const file = join(cache, 'versions', version, 'bin', flutterFile);

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '#!/bin/sh\necho flutter\n');
  chmodSync(file, 0o755);

  return file;
}

describe('the pin', () => {
  it("is the app folder's .fvmrc, or the nearest one above it inside the project", () => {
    put('app/.fvmrc', '{ "flutter": "3.35.2" }');
    expect(flutterPin(join(dir, 'app'), dir)).toEqual({ version: '3.35.2', file: 'app/.fvmrc', folder: join(dir, 'app') });

    rmSync(join(dir, 'app', '.fvmrc'));
    put('.fvmrc', '{ "flutter": "stable" }');
    expect(flutterPin(join(dir, 'app'), dir)).toEqual({ version: 'stable', file: '.fvmrc', folder: dir });
  });

  it("reads FVM 2's fvm_config.json", () => {
    put('.fvm/fvm_config.json', '{ "flutterSdkVersion": "3.19.6" }');

    expect(flutterPin(dir, dir)?.version).toBe('3.19.6');
  });

  it('is never looked for above the project, and a version that is not one pins nothing', () => {
    put('.fvmrc', '{ "flutter": "3.35.2" }');
    expect(flutterPin(join(dir, 'project', 'app'), join(dir, 'project'))).toBeUndefined();

    put('.fvmrc', '{ "flutter": "3.35.2\'; rm -rf ~; \'" }');
    expect(flutterPin(dir, dir)).toBeUndefined();
    expect(() => macPinnedFlutter("1'; x")).toThrow();

    put('.fvmrc', 'not json');
    expect(flutterPin(dir, dir)).toBeUndefined();
  });
});

describe('the pinned SDK', () => {
  const pin = () => flutterPin(dir, dir) as NonNullable<ReturnType<typeof flutterPin>>;

  it("is found in FVM_CACHE_PATH, FVM's default cache, or the project's own .fvm link", () => {
    put('.fvmrc', '{ "flutter": "3.35.2" }');
    const home = join(dir, 'home');

    expect(pinnedFlutter(pin(), {}, process.platform, home)).toBeUndefined();

    const cached = installed(join(dir, 'cache'), '3.35.2');
    expect(pinnedFlutter(pin(), { FVM_CACHE_PATH: join(dir, 'cache') }, process.platform, home)).toBe(cached);

    const linked = join(dir, '.fvm', 'flutter_sdk', 'bin', flutterFile);
    mkdirSync(dirname(linked), { recursive: true });
    writeFileSync(linked, '');
    expect(pinnedFlutter(pin(), { FVM_CACHE_PATH: join(dir, 'cache') }, process.platform, home)).toBe(linked);
  });

  it("defaults to FVM's own cache for the platform", () => {
    expect(fvmCaches({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, 'win32', 'C:\\Users\\x').at(-1)).toBe(join('C:\\Users\\x\\AppData\\Local', 'fvm'));
    expect(fvmCaches({}, 'darwin', '/Users/x').at(-1)).toBe(join('/Users/x', 'fvm'));
    expect(fvmCaches({ FVM_CACHE_PATH: '/c', FVM_HOME: '/h' }, 'darwin', '/Users/x')).toEqual(['/c', '/h', join('/Users/x', 'fvm')]);
  });
});

describe('a pinned Android build', () => {
  it('configures with the pinned SDK, never the flutter on the PATH', async () => {
    flutterApp();
    put('app/.fvmrc', '{ "flutter": "3.35.2" }');
    const sdk = installed(join(dir, 'cache'), '3.35.2');

    const plan = (await planAndroidBuild(project(), dir, undefined, 'debug', { keylo: noKeylo, clean: true, env: { FVM_CACHE_PATH: join(dir, 'cache') }, home: join(dir, 'home') })) as AndroidPlan;

    expect(plan.steps.filter((step) => step.label.startsWith('flutter')).map((step) => [step.label, step.command])).toEqual([
      ['flutter clean', sdk],
      ['flutter config', sdk],
    ]);
  });

  it("doesn't build when the pinned version isn't installed, and says how to install it", async () => {
    flutterApp();
    put('.fvmrc', '{ "flutter": "3.35.2" }');

    const problem = await planAndroidBuild(project(), dir, undefined, 'debug', { keylo: noKeylo, env: {}, home: join(dir, 'home') });

    expect(problem).toEqual({ problem: 'flutterNotInstalled', app: 'ink', version: '3.35.2', file: '.fvmrc' });

    const t = createT(projectText);
    expect(t('build.flutterNotInstalled', problemValues(problem as { problem: string }))).toContain('fvm install 3.35.2');
  });

  it('uses the flutter on the PATH when nothing is pinned', async () => {
    flutterApp();

    const plan = (await planAndroidBuild(project(), dir, undefined, 'debug', { keylo: noKeylo, env: {}, home: join(dir, 'home') })) as AndroidPlan;

    expect(plan.steps.find((step) => step.label === 'flutter config')?.command).toBe('flutter');
  });
});

const sh = spawnSync('sh', ['-c', 'true']).status === 0;
const posix = (path: string) => path.replace(/\\/g, '/');

describe('a pinned iOS build on the Mac', () => {
  it('carries the version from this checkout to the script, which puts only that SDK first on the PATH', async () => {
    flutterApp('.');
    put('.fvmrc', '{ "flutter": "3.35.2" }');

    const plan = (await planIosBuild(project('.'), dir, undefined, 'simulator', { keylo: noKeylo })) as IosPlan;
    const script = iosScript(plan, { highest: 0 }, { checkout: '/x', jobDir: '/tmp/j', exitFile: '/tmp/j/exit', path: '' });

    expect(plan.flutterVersion).toBe('3.35.2');
    expect(script).toContain(macPinnedFlutter('3.35.2'));
    expect(script).toContain('PATH="$F:$PATH"');
    expect(script).not.toContain('$HOME/development/flutter/bin');

    if (sh) {
      const file = join(dir, 'run.sh');

      writeFileSync(file, script);
      expect(spawnSync('sh', ['-n', posix(file)]).status).toBe(0);
    }
  });

  it.skipIf(!sh)("finds the SDK where FVM keeps it on the Mac, and nothing when it isn't there", () => {
    const home = join(dir, 'home');
    const look = (env: Record<string, string>) =>
      spawnSync('sh', ['-c', `${macPinnedFlutter('3.35.2')} printf %s "$F"`], { encoding: 'utf8', env: { ...process.env, FVM_CACHE_PATH: '', FVM_HOME: '', ...env } }).stdout;

    expect(look({ HOME: posix(home) })).toBe('');

    const file = join(home, 'fvm', 'versions', '3.35.2', 'bin', 'flutter');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
    // Git Bash on Windows names the same folder its own way (/tmp for C:/Temp), so only the end is compared.
    expect(look({ HOME: posix(home) })).toMatch(/\/home\/fvm\/versions\/3\.35\.2\/bin$/);
  });
});

describe("Doctor's install for a pinned Flutter", () => {
  const local = { platform: 'win32', manager: true } as const;

  it('runs fvm install for that version, here through a shell, or on the Mac', () => {
    const here = installerFor('flutter', local, true, { version: '3.35.2', localFvm: 'C:\\Users\\A B\\Pub\\Cache\\bin\\fvm.bat', macFvm: true });

    expect(here).toEqual({ kind: 'run', machine: 'local', command: 'C:\\Users\\A B\\Pub\\Cache\\bin\\fvm.bat', args: ['install', '3.35.2'], fvm: true, shell: true });
    expect(here && installView(here)).toEqual({ kind: 'run', line: '"C:\\Users\\A B\\Pub\\Cache\\bin\\fvm.bat" install 3.35.2', fvm: true });
    expect(installerFor('macFlutter', local, true, { version: '3.35.2', macFvm: true })).toEqual({ kind: 'run', machine: 'mac', command: 'fvm', args: ['install', '3.35.2'], fvm: true });
  });

  it("opens FVM's page where there's no FVM, never Homebrew's newest Flutter", () => {
    expect(installerFor('flutter', local, true, { version: '3.35.2', macFvm: false })?.kind).toBe('page');
    expect(installerFor('macFlutter', local, true, { version: '3.35.2', macFvm: false })).toEqual({ kind: 'page', url: 'https://fvm.app/documentation/getting-started/installation' });
  });
});

describe("Windows' environment, read again", () => {
  it('reads one value out of reg query, and PATH from both keys', () => {
    const user = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\develop\\flutter\\bin;%USERPROFILE%\\bin\r\n    FVM_CACHE_PATH    REG_SZ    C:\\develop\\fvm\r\n';

    expect(registryValue(user, 'FVM_CACHE_PATH')).toBe('C:\\develop\\fvm');
    expect(registryValue(user, 'FVM_HOME')).toBeUndefined();
    expect(registryValue('    PSModulePath    REG_SZ    x\r\n    PATHEXT    REG_SZ    .EXE', 'Path')).toBeUndefined();
    expect(pathFromRegistry('    Path    REG_SZ    C:\\W', user, { USERPROFILE: 'C:\\Users\\x' })).toBe('C:\\W;C:\\develop\\flutter\\bin;C:\\Users\\x\\bin');
  });
});
