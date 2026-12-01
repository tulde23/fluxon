import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compareAppVersions, isAppVersion, nextAppVersion } from '../src/modules/builds/recipes.ts';
import { parseProject } from '../src/project/project.ts';
import { currentVersion, LegacyEdits, type VersionEdit, versionEdits, versionIn } from '../src/project/versionFiles.ts';

const Script = join(__dirname, '..', 'src', 'modules', 'builds', 'set-version.cjs');

const Env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@orbit.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@orbit.test',
};

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: Env, encoding: 'utf8' }).trim();

const AppJson = (version: string, build: string) =>
  `{\n  "expo": {\n    "name": "Orbit",\n    "version": "${version}",\n    "ios": {\n      "buildNumber": "${build}"\n    },\n    "android": {\n      "versionCode": 68\n    }\n  }\n}\n`;
const PackageJson = (version: string) => `{\n  "name": "client",\n  "version": "${version}",\n  "main": "index.ts"\n}\n`;
const Gradle = (version: string) =>
  `android {\n    defaultConfig {\n        versionCode = 100025\n        versionName = "${version}"\n    }\n}\n`;
const Lock = (version: string) =>
  `{\n  "name": "client",\n  "version": "${version}",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "client",\n      "version": "${version}",\n      "dependencies": {}\n    },\n    "node_modules/x": {\n      "version": "9.9.9"\n    }\n  }\n}\n`;

describe('app versions', () => {
  it('are three numbers, compared as numbers', () => {
    expect(isAppVersion('1.0.2')).toBe(true);
    expect(isAppVersion('1.0')).toBe(false);
    expect(isAppVersion('v1.0.2')).toBe(false);
    expect(isAppVersion('1.0.2; rm -rf ~')).toBe(false);
    expect(compareAppVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareAppVersions('1.0.1', '1.0.1')).toBe(0);
    expect(nextAppVersion('1.0.1')).toBe('1.0.2');
    expect(nextAppVersion('latest')).toBeUndefined();
  });
});

/*
 * The script against real repositories: a bare origin, this PC's clone and the Mac's,
 * with the Mac holding the unpushed bump to 89 that 2026-10-31's refused upload left.
 */
// Real git repositories and a dozen git commands per test: well under a second here, but
// past vitest's 5 s default on GitHub's Windows runner, where it failed a release
// (2026-11-25). Generous rather than tight: a slow runner isn't a broken script.
const GitTimeout = 60_000;

describe('set-version.cjs', { timeout: GitTimeout }, () => {
  let root: string;
  let origin: string;
  let pc: string;
  let mac: string;

  const run = (cwd: string, ...args: string[]) => spawnSync('node', [Script, ...args], { cwd, env: Env, encoding: 'utf8' });
  const onOrigin = (file: string) => git(pc, 'show', `origin/main:${file}`);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orb-set-version-'));
    origin = join(root, 'origin.git');
    pc = join(root, 'pc');
    mac = join(root, 'mac');

    git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '--quiet', origin, pc);
    git(pc, 'checkout', '--quiet', '-b', 'main');
    execFileSync('git', ['-C', pc, 'config', 'core.autocrlf', 'false']);
    execFileSync('node', ['-e', 'require("fs").mkdirSync(process.argv[1])', join(pc, 'client')]);
    writeFileSync(join(pc, 'client', 'app.json'), AppJson('1.0.1', '88'));
    writeFileSync(join(pc, 'client', 'package.json'), PackageJson('1.0.1'));
    writeFileSync(join(pc, 'client', 'package-lock.json'), Lock('1.0.1'));
    execFileSync('node', ['-e', 'require("fs").mkdirSync(process.argv[1], { recursive: true })', join(pc, 'watch', 'wear', 'app')]);
    writeFileSync(join(pc, 'watch', 'wear', 'app', 'build.gradle.kts'), Gradle('1.0.1'));
    git(pc, 'add', '.');
    git(pc, 'commit', '--quiet', '-m', 'Start');
    git(pc, 'push', '--quiet', '-u', 'origin', 'main');

    git(root, 'clone', '--quiet', origin, mac);
    writeFileSync(join(mac, 'client', 'app.json'), AppJson('1.0.1', '89'));
    git(mac, 'commit', '--quiet', '-am', 'Bump the iOS build number to 89');
  }, GitTimeout);

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('pushes the version in all four places, and both checkouts follow', () => {
    const pushed = run(pc, 'push', '1.0.2', pc);

    expect(pushed.status).toBe(0);
    expect(JSON.parse(onOrigin('client/app.json')).expo.version).toBe('1.0.2');
    expect(JSON.parse(onOrigin('client/package.json')).version).toBe('1.0.2');

    const lock = JSON.parse(onOrigin('client/package-lock.json'));

    expect([lock.version, lock.packages[''].version, lock.packages['node_modules/x'].version]).toEqual(['1.0.2', '1.0.2', '9.9.9']);
    expect(onOrigin('watch/wear/app/build.gradle.kts')).toBe(Gradle('1.0.2').trim());
    expect(git(pc, 'rev-parse', 'HEAD')).toBe(git(pc, 'rev-parse', 'origin/main'));

    // The Mac's own bump to 89 is dropped rather than left to diverge: a release asks again.
    const followed = run(mac, 'follow', '1.0.2');

    expect(followed.status).toBe(0);
    expect(followed.stdout).toContain('unpushed build number');
    expect(git(mac, 'rev-parse', 'HEAD')).toBe(git(mac, 'rev-parse', 'origin/main'));
    expect(JSON.parse(readFileSync(join(mac, 'client', 'app.json'), 'utf8')).expo.version).toBe('1.0.2');
  });

  it('refuses a version that is not higher, and changes nothing', () => {
    const before = git(pc, 'rev-parse', 'origin/main');
    const refused = run(pc, 'push', '1.0.1', pc);

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('already at 1.0.1');
    git(pc, 'fetch', '--quiet');
    expect(git(pc, 'rev-parse', 'origin/main')).toBe(before);
  });

  it('leaves a Mac whose main holds work of its own', () => {
    writeFileSync(join(mac, 'client', 'package.json'), PackageJson('1.0.1').replace('index.ts', 'other.ts'));
    git(mac, 'commit', '--quiet', '-am', 'Something real');
    expect(run(pc, 'push', '1.0.2', pc).status).toBe(0);

    const head = git(mac, 'rev-parse', 'HEAD');
    const followed = run(mac, 'follow', '1.0.2');

    expect(followed.status).toBe(2);
    expect(followed.stdout).toContain('work of its own');
    expect(git(mac, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('discards an uncommitted file that only repeats main', () => {
    git(mac, 'reset', '--quiet', '--hard', 'origin/main');
    expect(run(pc, 'push', '1.0.2', pc).status).toBe(0);
    git(mac, 'fetch', '--quiet');
    writeFileSync(join(mac, 'client', 'app.json'), git(mac, 'show', 'origin/main:client/app.json'));

    const followed = run(mac, 'follow', '1.0.2');

    expect(followed.status).toBe(0);
    expect(followed.stdout).toContain('discarded client/app.json');
    expect(git(mac, 'rev-parse', 'HEAD')).toBe(git(mac, 'rev-parse', 'origin/main'));
  });

  it('keeps an uncommitted edit of somebody\'s, and says it could not follow', () => {
    git(mac, 'reset', '--quiet', '--hard', 'origin/main');
    writeFileSync(join(mac, 'client', 'package.json'), PackageJson('0.0.0'));
    expect(run(pc, 'push', '1.0.2', pc).status).toBe(0);

    const followed = run(mac, 'follow', '1.0.2');

    expect(followed.status).toBe(2);
    expect(readFileSync(join(mac, 'client', 'package.json'), 'utf8')).toContain('0.0.0');
  });

  it('moves nothing on a branch other than main', () => {
    git(mac, 'checkout', '--quiet', '-b', 'feature');
    expect(run(pc, 'push', '1.0.2', pc).status).toBe(0);

    const followed = run(mac, 'follow', '1.0.2');

    expect(followed.status).toBe(0);
    expect(followed.stdout).toContain('not main');
    expect(git(mac, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');
  });
});

/*
 * Where the version is written, from fluxon.yaml (versionFiles.ts), and the script editing
 * those places: Orbit's own list must come out the same as the one it replaced, and a
 * Flutter or native project gets its own.
 */
describe('where a project writes its version', () => {
  let dir: string;

  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const edits = (yaml: string) => {
    const read = parseProject(yaml, dir);

    if (!read.project) {
      throw new Error(JSON.stringify(read.problems));
    }

    return versionEdits(read.project, dir);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fluxon-version-files-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is Orbit's four places for Orbit's fluxon.yaml, the marketing one first", () => {
    put('client/app.json', AppJson('1.0.5', '96'));
    put('client/package.json', PackageJson('1.0.5'));
    put('client/package-lock.json', Lock('1.0.5'));
    put('watch/wear/settings.gradle.kts', '');
    put('watch/wear/app/build.gradle.kts', Gradle('1.0.5'));

    const found = edits(
      [
        'fluxon: 1',
        'name: Orbit',
        'apps:',
        '  phone: { framework: expo, root: client, android: { id: app.stayorbit }, ios: { scheme: Orbit, id: app.stayorbit } }',
        '  wear: { framework: android, root: watch/wear, android: { id: app.stayorbit, versionCodeBase: 100000 } }',
        'versions: { marketing: client/app.json#expo.version }',
        '',
      ].join('\n'),
    );

    expect(found).toEqual(LegacyEdits);
    expect(currentVersion(found, dir)).toBe('1.0.5');
    expect(versionEdits(undefined, dir)).toEqual(LegacyEdits);
  });

  it("is a Flutter app's pubspec, and a native app's Gradle file and Xcode project", () => {
    put('ink/pubspec.yaml', 'name: ink\nversion: 2.1.0+40\ndependencies:\n  flutter:\n    sdk: flutter\n');
    put('ink/android/app/build.gradle.kts', 'versionName = flutter.versionName\n');
    put('ink/ios/Runner.xcodeproj/project.pbxproj', 'MARKETING_VERSION = "$(FLUTTER_BUILD_NAME)";\n');
    put('tool/android/settings.gradle', '');
    put('tool/android/app/build.gradle', 'versionName "3.0.0"\n');
    put('tool/ios/Tool.xcodeproj/project.pbxproj', 'MARKETING_VERSION = 3.0.0;\nMARKETING_VERSION = 3.0.0;\n');

    const found = edits(
      [
        'fluxon: 1',
        'name: Ink',
        'apps:',
        '  ink: { framework: flutter, root: ink, android: { id: com.ink.app }, ios: { scheme: Runner, id: com.ink.app } }',
        '  tool-android: { framework: android, root: tool/android, android: { id: com.ink.tool } }',
        '  tool-ios: { framework: ios, root: tool/ios, ios: { scheme: Tool, id: com.ink.tool } }',
        'versions: { marketing: ink/pubspec.yaml }',
        '',
      ].join('\n'),
    );

    expect(found).toEqual([
      { file: 'ink/pubspec.yaml', kind: 'pubspec' },
      { file: 'tool/android/app/build.gradle', kind: 'gradle' },
      { file: 'tool/ios/Tool.xcodeproj/project.pbxproj', kind: 'pbxproj' },
    ]);
    expect(currentVersion(found, dir)).toBe('2.1.0');
    expect(found.map((edit) => versionIn(readFileSync(join(dir, edit.file), 'utf8'), edit))).toEqual(['2.1.0', '3.0.0', '3.0.0']);
  });
});

describe('set-version.cjs with the places fluxon.yaml names', { timeout: GitTimeout }, () => {
  let root: string;
  let pc: string;
  let mac: string;

  const Pubspec = (version: string) => `name: ink\r\nversion: ${version}\r\ndependencies:\r\n  flutter:\r\n    sdk: flutter\r\n`;
  const Pbx = (version: string) => `buildSettings = {\n\tMARKETING_VERSION = ${version};\n};\nbuildSettings = {\n\tMARKETING_VERSION = ${version};\n};\n`;
  const ToolGradle = (version: string) => `android {\n  versionName '${version}'\n}\n`;
  const Edits: VersionEdit[] = [
    { file: 'pubspec.yaml', kind: 'pubspec' },
    { file: 'tool/app/build.gradle', kind: 'gradle' },
    { file: 'tool/Tool.xcodeproj/project.pbxproj', kind: 'pbxproj' },
  ];
  const run = (cwd: string, ...args: string[]) => spawnSync('node', [Script, ...args, '--edits', JSON.stringify(Edits)], { cwd, env: Env, encoding: 'utf8' });
  const onOrigin = (file: string) => execFileSync('git', ['-C', pc, 'show', `origin/main:${file}`], { encoding: 'utf8' });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fluxon-set-version-'));
    pc = join(root, 'pc');
    mac = join(root, 'mac');

    const origin = join(root, 'origin.git');

    git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '--quiet', origin, pc);
    git(pc, 'checkout', '--quiet', '-b', 'main');
    execFileSync('git', ['-C', pc, 'config', 'core.autocrlf', 'false']);
    mkdirSync(join(pc, 'tool', 'app'), { recursive: true });
    mkdirSync(join(pc, 'tool', 'Tool.xcodeproj'), { recursive: true });
    writeFileSync(join(pc, 'pubspec.yaml'), Pubspec('1.0.1+40'));
    writeFileSync(join(pc, 'tool', 'app', 'build.gradle'), ToolGradle('1.0.1'));
    writeFileSync(join(pc, 'tool', 'Tool.xcodeproj', 'project.pbxproj'), Pbx('1.0.1'));
    git(pc, 'add', '.');
    git(pc, 'commit', '--quiet', '-m', 'Start');
    git(pc, 'push', '--quiet', '-u', 'origin', 'main');

    // The Mac's own unpushed TestFlight number, in the pubspec beside the version.
    git(root, 'clone', '--quiet', '-c', 'core.autocrlf=false', origin, mac);
    writeFileSync(join(mac, 'pubspec.yaml'), Pubspec('1.0.1+41'));
    git(mac, 'commit', '--quiet', '-am', 'Bump the iOS build number to 41');
  }, GitTimeout);

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("raises each place, keeping the pubspec's build number and line endings, and the Mac follows", () => {
    const pushed = run(pc, 'push', '1.1.0', pc);

    expect(pushed.status, pushed.stderr).toBe(0);
    expect(pushed.stdout).toContain('pushed 1.1.0 to main (was 1.0.1)');
    expect(onOrigin('pubspec.yaml')).toBe(Pubspec('1.1.0+40'));
    expect(onOrigin('tool/app/build.gradle')).toBe(ToolGradle('1.1.0'));
    expect(onOrigin('tool/Tool.xcodeproj/project.pbxproj')).toBe(Pbx('1.1.0'));

    // Its only commit of its own moved the +N: a build number, so it's dropped.
    const followed = run(mac, 'follow', '1.1.0');

    expect(followed.stdout).toContain('unpushed build number');
    expect(followed.status).toBe(0);
    expect(readFileSync(join(mac, 'pubspec.yaml'), 'utf8')).toBe(Pubspec('1.1.0+40'));
  });

  it('keeps a Mac whose pubspec commit changed the version, not just the number', () => {
    writeFileSync(join(mac, 'pubspec.yaml'), Pubspec('1.0.9+41'));
    git(mac, 'commit', '--quiet', '-am', 'A version of its own');
    expect(run(pc, 'push', '1.1.0', pc).status).toBe(0);

    const head = git(mac, 'rev-parse', 'HEAD');
    const followed = run(mac, 'follow', '1.1.0');

    expect(followed.status).toBe(2);
    expect(followed.stdout).toContain('work of its own');
    expect(git(mac, 'rev-parse', 'HEAD')).toBe(head);
  });
});

describe("set-version.cjs's JSON edit", () => {
  const { writeVersion } = createRequire(import.meta.url)(Script) as { writeVersion: (text: string, edit: VersionEdit, version: string) => string };

  it('edits only the value at the key path, never a same-named key nested elsewhere', () => {
    const text = '{\n  "expo": {\n    "plugins": [["x", { "version": "9.9.9" }]],\n    "name": "A \\"quoted\\" name",\n    "version": "1.0.0"\n  }\n}\n';

    expect(writeVersion(text, { file: 'app.json', kind: 'json', key: 'expo.version' }, '1.0.1')).toBe(text.replace('"1.0.0"', '"1.0.1"'));
    expect(() => writeVersion('{ "expo": {} }', { file: 'app.json', kind: 'json', key: 'expo.version' }, '1.0.1')).toThrow(/no "expo.version"/);
  });
});
