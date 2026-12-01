/**
 * A Flutter app (2026-12-01): found by its pubspec.yaml, its version and build number kept
 * there (`version: 1.2.3+45`), and Flutter's own `--config-only` run before Gradle or Xcode,
 * so what they read from Flutter (local.properties, Generated.xcconfig) carries the number.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import projectText from '../locales/en-US/project.json';
import { iosVariantsFor } from '../src/modules/builds/ProjectRecipes.tsx';
import { type AndroidPlan, planAndroidBuild } from '../src/project/androidBuild.ts';
import { detectApps, initText } from '../src/project/detect.ts';
import { type IosPlan, iosScript, marketingVersion, numberFiles, planIosBuild } from '../src/project/iosBuild.ts';
import { type App, type IosTarget, parseProject, pubspecVersion } from '../src/project/project.ts';
import { createT } from '../src/shared/i18n.ts';

const t = createT(projectText);
const require = createRequire(import.meta.url);
const release = require(join(import.meta.dirname, '..', 'src', 'project', 'play-release.cjs')) as {
  readCode: (text: string, kind: 'pubspec') => number | null;
  writeCode: (text: string, kind: 'pubspec', value: number) => string;
};

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-flutter-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noKeylo = { ok: false } as const;
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';

const Pubspec = (version: string) => `name: ink\r\ndescription: Ink.\r\nversion: ${version}\r\n\r\ndependencies:\r\n  flutter:\r\n    sdk: flutter\r\n`;

const Yaml = [
  'fluxon: 1',
  'name: Ink',
  'apps:',
  '  ink:',
  '    framework: flutter',
  '    root: .',
  '    android:',
  '      id: com.ink.app',
  '    ios:',
  '      scheme: Runner',
  '      id: com.ink.app',
  'versions:',
  '  marketing: pubspec.yaml',
  '',
].join('\n');

function project() {
  const read = parseProject(Yaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

/** A Flutter app as `flutter create` makes it, at build `version`. */
function flutterApp(version = '1.2.3+45'): void {
  put('pubspec.yaml', Pubspec(version));
  put('android/settings.gradle.kts');
  put('android/app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  defaultConfig {\n    applicationId = "com.ink.app"\n    versionCode = flutter.versionCode\n  }\n}\n');
  put('ios/Runner.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.ink.app.RunnerTests;\nPRODUCT_BUNDLE_IDENTIFIER = com.ink.app;\nCURRENT_PROJECT_VERSION = "$(FLUTTER_BUILD_NUMBER)";');
  put('ios/Runner.xcworkspace/contents.xcworkspacedata');
  put('macos/Runner.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.ink.app;');
}

describe('a Flutter app in fluxon.yaml', () => {
  it('reads, with Gradle in android/, Xcode in ios/ and the version in pubspec.yaml', () => {
    flutterApp();

    const read = parseProject(Yaml, dir);

    expect(read.problems).toEqual([]);
    expect(read.project?.apps[0]).toMatchObject({ framework: 'flutter', android: { root: 'android', module: 'app' }, ios: { root: 'ios', scheme: 'Runner' } });
    expect(read.project?.versions.marketing).toEqual({ file: 'pubspec.yaml' });
  });

  it('says when the pubspec has no version', () => {
    flutterApp();
    put('pubspec.yaml', 'name: ink\n');

    expect(parseProject(Yaml, dir).problems.map((problem) => [problem.code, problem.values.key])).toEqual([['versionKeyNotFound', 'version']]);
  });

  it('splits the version line, as Flutter reads it', () => {
    expect(pubspecVersion('name: a\nversion: 1.2.3+45\n')).toEqual({ name: '1.2.3', build: 45 });
    expect(pubspecVersion('version: "2.0.0+7"   # the release\r\n')).toEqual({ name: '2.0.0', build: 7 });
    expect(pubspecVersion('version: 1.0.0\n')).toEqual({ name: '1.0.0' });
    expect(pubspecVersion('  version: 1.0.0+1\n')).toBeUndefined();
    expect(pubspecVersion('name: a\n')).toBeUndefined();
  });
});

describe("the pubspec's build number", () => {
  it('is read and written as one number, keeping the line endings', () => {
    const text = Pubspec('1.2.3+45');

    expect(release.readCode(text, 'pubspec')).toBe(45);
    expect(release.writeCode(text, 'pubspec', 46)).toBe(Pubspec('1.2.3+46'));
  });

  it('is added to a version with none', () => {
    expect(release.readCode(Pubspec('1.2.3'), 'pubspec')).toBeNull();
    expect(release.writeCode(Pubspec('1.2.3'), 'pubspec', 2)).toBe(Pubspec('1.2.3+2'));
    expect(release.writeCode('version: "1.2.3" # x\n', 'pubspec', 2)).toBe('version: "1.2.3+2" # x\n');
    expect(() => release.writeCode('name: a\n', 'pubspec', 2)).toThrow(/no version/);
  });
});

describe('a Flutter Android build', () => {
  it("runs Flutter's configuration, then Gradle, and finds the output in Flutter's build folder", async () => {
    flutterApp();

    const plan = (await planAndroidBuild(project(), dir, undefined, 'debug', { keylo: noKeylo })) as AndroidPlan;

    expect(plan.steps.map((step) => [step.label, step.command, step.args.join(' ')])).toEqual([
      ['flutter config', 'flutter', 'build apk --debug --config-only'],
      ['gradle', join(dir, 'android', gradlew), ':app:assembleDebug'],
    ]);
    expect(plan.outputDir).toBe(join(dir, 'build', 'app', 'outputs', 'apk', 'debug'));
  });

  it('raises the number in the pubspec before the configuration copies it, and pushes the pubspec', async () => {
    flutterApp();

    const plan = (await planAndroidBuild(project(), dir, undefined, 'bundle', { keylo: noKeylo, bump: true, push: true, clean: true })) as AndroidPlan;

    expect(plan.steps.map((step) => step.label)).toEqual(['version code', 'flutter clean', 'flutter config', 'gradle', 'signer', 'push']);
    expect(plan.steps[0]?.args).toEqual(expect.arrayContaining(['--file', join(dir, 'pubspec.yaml'), '--kind', 'pubspec']));
    expect(plan.steps[2]?.args.join(' ')).toBe('build apk --release --config-only');
    expect(plan.steps.at(-1)?.args.slice(-2)).toEqual(['pubspec.yaml', 'pubspec']);
    expect(plan.outputDir).toBe(join(dir, 'build', 'app', 'outputs', 'bundle', 'release'));
    expect(plan.versionFile).toBe('pubspec.yaml');
  });
});

describe('a Flutter iOS build', () => {
  it('keeps its build number and version in the pubspec', () => {
    flutterApp();

    const app = project().apps[0] as App & { ios: IosTarget };

    expect(numberFiles(app, dir)).toEqual([{ file: 'pubspec.yaml', kind: 'pubspec' }]);
    expect(marketingVersion(app, dir)).toBe('1.2.3');

    // With no `+N` there is nothing to raise: Flutter would build number 1 every time.
    put('pubspec.yaml', Pubspec('1.2.3'));
    expect(numberFiles(app, dir)).toEqual([]);
  });

  it('offers no Release Simulator build, which Flutter cannot make', async () => {
    flutterApp();

    expect(await planIosBuild(project(), dir, undefined, 'simulator-release', { keylo: noKeylo })).toEqual({ problem: 'noReleaseSimulator', app: 'ink' });
    expect(iosVariantsFor('flutter')).toEqual(['simulator', 'testflight']);
    expect(iosVariantsFor('expo')).toEqual(['simulator', 'simulator-release', 'testflight']);
  });
});

describe('fluxon init', () => {
  it('finds a Flutter app, and not its platform folders as apps of their own, nor a plugin', () => {
    flutterApp();
    put('plugin/pubspec.yaml', 'name: helper\ndependencies:\n  flutter:\n    sdk: flutter\n');
    put('plugin/android/build.gradle', 'apply plugin: "com.android.library"');

    const apps = detectApps(dir);

    expect(apps).toEqual([
      {
        key: 'ink',
        name: 'ink',
        framework: 'flutter',
        root: '.',
        android: { id: 'com.ink.app' },
        ios: { scheme: 'Runner', id: 'com.ink.app' },
        version: 'pubspec.yaml',
      },
    ]);

    const read = parseProject(initText('ink', apps, t), dir);

    expect(read.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    expect(read.project?.versions.marketing).toEqual({ file: 'pubspec.yaml' });
  });
});

// ---------------------------------------------------------------------------------------
// The Mac's script, run with stand-ins for Flutter, Xcode and PlistBuddy in a real git
// repository, as iosBuild.test.ts runs an Expo app's.

const sh = spawnSync('sh', ['-c', 'command -v perl && command -v git'], { encoding: 'utf8' }).status === 0;
const posix = (path: string) => path.replace(/\\/g, '/');
const pathEntry = (path: string) => posix(path).replace(/^([A-Za-z]):/, (_match, drive: string) => `/${drive.toLowerCase()}`);

function tool(bin: string, name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

function standIns(bin: string): void {
  mkdirSync(bin, { recursive: true });
  tool(bin, 'plistbuddy', `key=$(printf %s "$2" | sed 's/^Print ://'); perl -0ne "print \\$1 if /<key>$key<\\/key>\\s*<string>([^<]*)<\\/string>/" "$3"`);

  // flutter build ios --config-only: the Info.plist takes the pubspec's version and build.
  tool(
    bin,
    'flutter',
    `v=$(perl -ne 'print $1 if /^version:\\s*([^+\\s]+)/' pubspec.yaml); b=$(perl -ne 'print $1 if /^version:\\s*[^+\\s]+\\+(\\d+)/' pubspec.yaml)
mkdir -p ios/Runner
printf '<dict><key>CFBundleShortVersionString</key><string>%s</string><key>CFBundleVersion</key><string>%s</string></dict>' "$v" "$b" > ios/Runner/Info.plist
echo "flutter $*"`,
  );
  tool(
    bin,
    'xcodebuild',
    `case "$1" in
archive) while [ $# -gt 0 ]; do [ "$1" = -archivePath ] && A=$2; shift; done
  mkdir -p "$A/Products/Applications/Runner.app"; cp Runner/Info.plist "$A/Products/Applications/Runner.app/Info.plist"; echo archived ;;
-exportArchive) while [ $# -gt 0 ]; do [ "$1" = -exportPath ] && E=$2; shift; done; mkdir -p "$E"; : > "$E/Runner.ipa" ;;
build) echo built ;;
esac`,
  );
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const plan = (overrides: Partial<IosPlan> = {}): IosPlan => ({
  app: 'ink',
  variant: 'testflight',
  framework: 'flutter',
  appRoot: '.',
  iosRoot: 'ios',
  scheme: 'Runner',
  bundleId: 'com.ink.app',
  hooks: {},
  clean: false,
  prebuild: false,
  bump: true,
  upload: false,
  push: true,
  store: true,
  numbers: [{ file: 'pubspec.yaml', kind: 'pubspec' }],
  marketing: '1.2.3',
  keychain: true,
  ...overrides,
});

describe.skipIf(!sh)("a Flutter app's script on the Mac", { timeout: 120_000 }, () => {
  it('is valid shell for both of its variants', () => {
    for (const variant of ['simulator', 'testflight'] as const) {
      const file = join(dir, `${variant}.sh`);

      writeFileSync(file, iosScript(plan({ variant }), { highest: 100 }, { checkout: '/x', jobDir: '/tmp/j', exitFile: '/tmp/j/exit', path: '' }));
      expect(spawnSync('sh', ['-n', posix(file)]).status).toBe(0);
    }
  });

  it('raises the pubspec past the store, configures with Flutter, archives that build and pushes the pubspec to main', () => {
    const origin = join(dir, 'origin.git');
    const checkout = join(dir, 'mac');
    const bin = join(dir, 'bin');
    const job = join(dir, 'job');

    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['init', '--quiet', '-b', 'main', checkout]);
    git(checkout, 'config', 'user.email', 'test@example.com');
    git(checkout, 'config', 'user.name', 'Test');
    git(checkout, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(checkout, 'pubspec.yaml'), Pubspec('1.2.3+45'));
    mkdirSync(join(checkout, 'ios', 'Runner.xcworkspace'), { recursive: true });
    writeFileSync(join(checkout, 'ios', 'Runner.xcworkspace', 'contents.xcworkspacedata'), '');
    git(checkout, 'add', '.');
    git(checkout, 'commit', '--quiet', '-m', 'Start');
    git(checkout, 'remote', 'add', 'origin', posix(origin));
    git(checkout, 'push', '--quiet', '-u', 'origin', 'main');
    standIns(bin);
    mkdirSync(job, { recursive: true });
    writeFileSync(
      join(job, 'run.sh'),
      iosScript(plan(), { highest: 100, checked: '1.2.3' }, { checkout: posix(checkout), jobDir: posix(job), exitFile: posix(join(job, 'exit')), path: `export PATH="${pathEntry(bin)}:$PATH";` }),
    );

    const done = spawnSync('sh', [posix(join(job, 'run.sh'))], { encoding: 'utf8', env: { ...process.env, FLUXON_PLISTBUDDY: posix(join(bin, 'plistbuddy')) } });
    const out = `${done.stdout}${done.stderr}`;

    expect(out).toContain('build number 45 -> 101');
    expect(done.status, out).toBe(0);
    expect(out).toContain('flutter build ios --config-only --release');
    expect(out).toContain('archived 1.2.3 (101)');
    expect(existsSync(join(checkout, 'ios', 'build', 'fluxon', 'export', 'ink-1.2.3-101.ipa'))).toBe(true);
    expect(readFileSync(join(checkout, 'pubspec.yaml'), 'utf8')).toBe(Pubspec('1.2.3+101'));
    expect(execFileSync('git', ['--git-dir', origin, 'show', 'main:pubspec.yaml'], { encoding: 'utf8' })).toBe(Pubspec('1.2.3+101'));
  });
});
