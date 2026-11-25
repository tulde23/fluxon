import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compareAppVersions, isAppVersion, nextAppVersion } from '../src/modules/builds/recipes.ts';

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
