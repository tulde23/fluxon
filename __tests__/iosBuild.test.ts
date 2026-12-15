import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { iosCommand, type IosPlan, iosScript, planIosBuild } from '../src/project/iosBuild.ts';
import { parseProject } from '../src/project/project.ts';

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-ios-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noKeylo = { ok: false } as const;

function project(yaml: string) {
  const read = parseProject(yaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

/** An Expo app at the root whose App Store key is in files on this PC. */
const Expo = (ios: string, versions = '') =>
  [
    'fluxon: 1',
    'name: Ink',
    'apps:',
    '  ink:',
    '    framework: expo',
    '    root: .',
    '    ios:',
    '      scheme: Ink',
    '      id: com.ink.app',
    '      team: ABCDE12345',
    ...ios.split('\n').filter(Boolean).map((line) => `      ${line}`),
    ...(versions ? [versions] : []),
    '',
  ].join('\n');

const AppJson = (version: string, build: string) => `{\r\n  "expo": {\r\n    "version": "${version}",\r\n    "ios": {\r\n      "buildNumber": "${build}"\r\n    }\r\n  }\r\n}\r\n`;

const withKey = () => {
  put('keys/AuthKey.p8', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');

  return `appStore:\n  key: file:${join(dir, 'keys', 'AuthKey.p8').replace(/\\/g, '/')}\n  keyId: ABC123DEF4\n  issuer: 11111111-2222-3333-4444-555555555555`;
};

describe('planning an iOS build', () => {
  it('a TestFlight build of an Expo app: numbered from app.json, asks the store, signs with the key', async () => {
    put('app.json', AppJson('1.0.5', '96'));

    const plan = (await planIosBuild(project(Expo(withKey())), dir, undefined, 'testflight', { keylo: noKeylo, bump: true, upload: true, push: true })) as IosPlan;

    expect(plan.numbers).toEqual([{ file: 'app.json', kind: 'expo' }]);
    expect(plan.store).toBe(true);
    expect(plan.marketing).toBe('1.0.5');
    expect(plan.keychain).toBe(true);
    expect(plan.key?.keyId).toEqual({ text: 'ABC123DEF4' });
    expect('file' in (plan.key?.key ?? {})).toBe(true);
    expect([plan.bump, plan.upload, plan.push]).toEqual([true, true, true]);
  });

  it('a Simulator build needs no number, no key and no keychain', async () => {
    const plan = (await planIosBuild(project(Expo('')), dir, 'ink', 'simulator', { keylo: noKeylo, upload: true })) as IosPlan;

    expect(plan.numbers).toEqual([]);
    expect(plan.key).toBeUndefined();
    expect([plan.keychain, plan.upload]).toEqual([false, false]);
  });

  it('refuses what it cannot do: no build number, an upload with no key, an app without iOS', async () => {
    put('app.json', '{ "expo": { "version": "1.0.0" } }');

    expect(await planIosBuild(project(Expo(withKey())), dir, undefined, 'testflight', { keylo: noKeylo, bump: true })).toEqual({ problem: 'noBuildNumber', app: 'ink' });

    put('app.json', AppJson('1.0.0', '1'));
    expect(await planIosBuild(project(Expo('')), dir, undefined, 'testflight', { keylo: noKeylo, upload: true })).toEqual({ problem: 'noAppStoreKey', app: 'ink' });

    const android = ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: android', '    root: .', '    android:', '      id: com.ink.app', ''].join('\n');

    put('app/build.gradle', '');
    expect(await planIosBuild(project(android), dir, 'ink', 'simulator', { keylo: noKeylo })).toEqual({ problem: 'noIos', app: 'ink' });
  });

  it("a native app's number is the Xcode project's, and its Info.plist's when that holds one", async () => {
    put('ios/Ink.xcodeproj/project.pbxproj', 'CURRENT_PROJECT_VERSION = 7;\nMARKETING_VERSION = 2.1;\nCURRENT_PROJECT_VERSION = 7;\n');
    put('ios/Ink/Info.plist', '<dict>\n<key>CFBundleVersion</key>\n<string>7</string>\n</dict>');

    const yaml = ['fluxon: 1', 'name: Ink', 'apps:', '  ink:', '    framework: ios', '    root: ios', '    ios:', '      scheme: Ink', '      id: com.ink.app', ''].join('\n');
    const plan = (await planIosBuild(project(yaml), dir, undefined, 'testflight', { keylo: noKeylo, bump: true })) as IosPlan;

    expect(plan.numbers).toEqual([
      { file: 'ios/Ink.xcodeproj/project.pbxproj', kind: 'pbxproj' },
      { file: 'ios/Ink/Info.plist', kind: 'plist' },
    ]);
    expect(plan.marketing).toBe('2.1');
    expect(plan.store).toBe(false);
  });

  it('names a job as the command line would run it', () => {
    expect(iosCommand('phone', 'testflight', { bump: true, upload: true, push: true })).toBe('fluxon build phone ios testflight --bump --upload --push');
  });
});

// ---------------------------------------------------------------------------------------
// The script itself, run with stand-ins for Xcode, Expo, CocoaPods and PlistBuddy, in a
// real git repository with a real (bare) origin: the build number, the archive check, the
// export and the push to main are exercised, not just looked at.

const sh = (() => {
  const found = spawnSync('sh', ['-c', 'command -v perl && command -v git'], { encoding: 'utf8' });

  return found.status === 0 ? 'sh' : undefined;
})();

const posix = (path: string) => path.replace(/\\/g, '/');

/** A folder for a shell PATH: Git Bash on Windows splits `C:/…` at the colon, so `/c/…`. */
const pathEntry = (path: string) => posix(path).replace(/^([A-Za-z]):/, (_match, drive: string) => `/${drive.toLowerCase()}`);

/** Writes an executable stand-in for a tool into `bin`. */
function tool(bin: string, name: string, body: string): void {
  const file = join(bin, name);

  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

function standIns(bin: string): void {
  mkdirSync(bin, { recursive: true });

  // PlistBuddy: `-c "Print :Key" file` reads <key>Key</key><string>…</string>.
  tool(bin, 'plistbuddy', `key=$(printf %s "$2" | sed 's/^Print ://'); perl -0ne "print \\$1 if /<key>$key<\\/key>\\s*<string>([^<]*)<\\/string>/" "$3"`);

  // expo prebuild: the generated project takes app.json's version and build number.
  tool(
    bin,
    'npx',
    `v=$(node -p "require('./app.json').expo.version"); b=$(node -p "require('./app.json').expo.ios.buildNumber")
mkdir -p ios/Ink ios/Ink.xcworkspace
printf '<dict><key>CFBundleShortVersionString</key><string>%s</string><key>CFBundleVersion</key><string>%s</string></dict>' "$v" "$b" > ios/Ink/Info.plist
echo "prebuilt $*"`,
  );

  // xcodebuild: an archive copies the generated Info.plist into the app and its watch app;
  // an export or an upload leaves an .ipa where it was told.
  tool(
    bin,
    'xcodebuild',
    `case "$1" in
archive) while [ $# -gt 0 ]; do [ "$1" = -archivePath ] && A=$2; shift; done
  mkdir -p "$A/Products/Applications/Ink.app/Watch/InkWatch.app"
  cp Ink/Info.plist "$A/Products/Applications/Ink.app/Info.plist"
  cp Ink/Info.plist "$A/Products/Applications/Ink.app/Watch/InkWatch.app/Info.plist"
  echo archived ;;
-exportArchive) while [ $# -gt 0 ]; do [ "$1" = -exportPath ] && E=$2; [ "$1" = -exportOptionsPlist ] && O=$2; shift; done
  mkdir -p "$E"; : > "$E/Ink.ipa"; grep -q '<string>upload</string>' "$O" && echo "uploaded (stand-in)"; true ;;
build) echo built ;;
esac`,
  );
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A repository with an Expo app at build 96 on main, pushed to a bare origin. */
function repository(): { checkout: string; origin: string } {
  const origin = join(dir, 'origin.git');
  const checkout = join(dir, 'mac');

  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '--quiet', '-b', 'main', checkout]);
  git(checkout, 'config', 'user.email', 'test@example.com');
  git(checkout, 'config', 'user.name', 'Test');
  git(checkout, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(checkout, 'app.json'), AppJson('1.0.5', '96'));
  git(checkout, 'add', '.');
  git(checkout, 'commit', '--quiet', '-m', 'Start');
  git(checkout, 'remote', 'add', 'origin', posix(origin));
  git(checkout, 'push', '--quiet', '-u', 'origin', 'main');

  return { checkout, origin };
}

function runScript(plan: IosPlan, prepared: Parameters<typeof iosScript>[1], checkout: string): { code: number; out: string } {
  const bin = join(dir, 'bin');
  const job = join(dir, 'job');

  standIns(bin);
  mkdirSync(job, { recursive: true });

  const script = iosScript(plan, prepared, { checkout: posix(checkout), jobDir: posix(job), exitFile: posix(join(job, 'exit')), path: `export PATH="${pathEntry(bin)}:$PATH";` });
  const file = join(job, 'run.sh');

  writeFileSync(file, script);

  const done = spawnSync('sh', [posix(file)], { encoding: 'utf8', env: { ...process.env, FLUXON_PLISTBUDDY: posix(join(bin, 'plistbuddy')) } });

  return { code: done.status ?? -1, out: `${done.stdout}${done.stderr}` };
}

const plan = (overrides: Partial<IosPlan> = {}): IosPlan => ({
  app: 'ink',
  variant: 'testflight',
  framework: 'expo',
  appRoot: '.',
  iosRoot: 'ios',
  scheme: 'Ink',
  bundleId: 'com.ink.app',
  team: 'ABCDE12345',
  hooks: {},
  clean: false,
  prebuild: false,
  bump: true,
  upload: true,
  push: true,
  store: true,
  numbers: [{ file: 'app.json', kind: 'expo' }],
  marketing: '1.0.5',
  keychain: true,
  ...overrides,
});

describe.skipIf(!sh)('the script on the Mac', { timeout: 120_000 }, () => {
  it("runs the hooks in the app's root, before the prebuild", () => {
    const script = iosScript(plan({ appRoot: 'mobile', iosRoot: 'mobile/ios', hooks: { beforeBuild: 'node scripts/before.mjs', afterBuild: 'node scripts/after.mjs' } }), { highest: 100 }, { checkout: '/x', jobDir: '/tmp/j', exitFile: '/tmp/j/exit', path: '' });

    expect(script).toMatch(/A="\$P"\/'?mobile'?$/m);
    expect(script).toContain(`(export FLUXON_PLATFORM='ios' FLUXON_VARIANT='testflight' FLUXON_RELEASE='1'; cd "$A" && node scripts/before.mjs) || fail "the beforeBuild hook failed"`);
    expect(script).toContain(`(export FLUXON_PLATFORM='ios' FLUXON_VARIANT='testflight' FLUXON_RELEASE='1'; cd "$A" && node scripts/after.mjs) || fail "the afterBuild hook failed"`);
    expect(script.indexOf('scripts/before.mjs')).toBeLessThan(script.indexOf('expo prebuild'));
  });

  it('is valid shell for every variant', () => {
    for (const variant of ['simulator', 'simulator-release', 'testflight'] as const) {
      const file = join(dir, `${variant}.sh`);

      writeFileSync(file, iosScript(plan({ variant }), { highest: 100 }, { checkout: '/x', jobDir: '/tmp/j', exitFile: '/tmp/j/exit', path: '' }));
      expect(spawnSync('sh', ['-n', posix(file)]).status).toBe(0);
    }
  });

  it('takes the number past the store, archives, checks, uploads and pushes it to main as its own commit', () => {
    const { checkout, origin } = repository();
    const run = runScript(plan(), { highest: 100, checked: '1.0.5' }, checkout);

    expect(run.out).toContain('build number 96 -> 101');
    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('archived 1.0.5 (101)');
    expect(run.out).toContain('uploaded 1.0.5 (101)');
    expect(run.out).toContain('pushed build 101 to main, as the commit this build made');
    expect(existsSync(join(checkout, 'ios', 'build', 'fluxon', 'export', 'ink-1.0.5-101.ipa'))).toBe(true);

    // One line changed, CRLF kept, on origin's main.
    const onMain = execFileSync('git', ['--git-dir', origin, 'show', 'main:app.json'], { encoding: 'utf8' });

    expect(onMain).toBe(AppJson('1.0.5', '101'));
    expect(execFileSync('git', ['--git-dir', origin, 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim()).toBe('Bump the iOS build number to 101');
  });

  it("raises the file's number by one when the store is behind, and never lowers it", () => {
    const { checkout } = repository();
    const run = runScript(plan({ upload: false, push: false }), { highest: 50 }, checkout);

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('build number 96 -> 97');
    expect(readFileSync(join(checkout, 'app.json'), 'utf8')).toContain('"buildNumber": "97"');
    expect(run.out).not.toContain('upload to App Store Connect');
  });

  it('on a branch, puts only the number on main, as one commit on the latest main', () => {
    const { checkout, origin } = repository();

    git(checkout, 'checkout', '--quiet', '-b', 'feature');
    writeFileSync(join(checkout, 'other.txt'), 'work in progress');
    git(checkout, 'add', 'other.txt');
    git(checkout, 'commit', '--quiet', '-m', 'Work');

    const run = runScript(plan(), { highest: 100 }, checkout);

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('pushed build 101 to main as one commit');
    expect(execFileSync('git', ['--git-dir', origin, 'show', 'main:app.json'], { encoding: 'utf8' })).toContain('"buildNumber": "101"');
    expect(execFileSync('git', ['--git-dir', origin, 'ls-tree', '--name-only', 'main'], { encoding: 'utf8' })).not.toContain('other.txt');
  });

  /** From now on origin's main takes only pull requests, refused in GitHub's words (GH013). */
  const protect = (origin: string) => {
    const hook = join(origin, 'hooks', 'pre-receive');

    writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do if [ "$ref" = refs/heads/main ]; then echo "remote: error: GH013: Repository rule violations found for refs/heads/main." >&2; exit 1; fi; done\nexit 0\n');
    chmodSync(hook, 0o755);
  };

  it('where main takes only pull requests, puts the number on a branch and asks for one (2026-12-15)', () => {
    const { checkout, origin } = repository();

    protect(origin);

    const run = runScript(plan(), { highest: 100 }, checkout);

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('fluxon: pull-request fluxon/ios-build-number-101 :: Bump the iOS build number to 101');
    expect(run.out).toContain('merge it before the next upload');
    expect(execFileSync('git', ['--git-dir', origin, 'show', 'main:app.json'], { encoding: 'utf8' })).toContain('"buildNumber": "96"');
    expect(execFileSync('git', ['--git-dir', origin, 'show', 'fluxon/ios-build-number-101:app.json'], { encoding: 'utf8' })).toContain('"buildNumber": "101"');
  });

  it('on a branch where main takes only pull requests, the one commit goes to a branch too', () => {
    const { checkout, origin } = repository();

    git(checkout, 'checkout', '--quiet', '-b', 'feature');
    writeFileSync(join(checkout, 'other.txt'), 'work in progress');
    git(checkout, 'add', 'other.txt');
    git(checkout, 'commit', '--quiet', '-m', 'Work');
    protect(origin);

    const run = runScript(plan(), { highest: 100 }, checkout);

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('fluxon: pull-request fluxon/ios-build-number-101 ::');
    expect(execFileSync('git', ['--git-dir', origin, 'ls-tree', '--name-only', 'fluxon/ios-build-number-101'], { encoding: 'utf8' })).not.toContain('other.txt');
  });

  it('stops before building when the Mac builds another version than the store was asked about', () => {
    const { checkout } = repository();
    const run = runScript(plan(), { highest: 100, checked: '1.0.6' }, checkout);

    expect(run.code).not.toBe(0);
    expect(run.out).toContain('this Mac builds version 1.0.5, but App Store Connect was asked about 1.0.6');
    expect(run.out).not.toContain('archived');
  });

  it("refuses an archive whose watch app doesn't match the phone's build", () => {
    const { checkout } = repository();
    const bin = join(dir, 'bin');

    standIns(bin);
    // An xcodebuild whose watch app keeps build 1, as Orbit's once did.
    tool(
      bin,
      'xcodebuild',
      `case "$1" in archive) while [ $# -gt 0 ]; do [ "$1" = -archivePath ] && A=$2; shift; done
  mkdir -p "$A/Products/Applications/Ink.app/Watch/InkWatch.app"
  cp Ink/Info.plist "$A/Products/Applications/Ink.app/Info.plist"
  sed 's/<key>CFBundleVersion<\\/key><string>[0-9]*</<key>CFBundleVersion<\\/key><string>1</' Ink/Info.plist > "$A/Products/Applications/Ink.app/Watch/InkWatch.app/Info.plist" ;;
esac`,
    );

    const job = join(dir, 'job');

    mkdirSync(job, { recursive: true });

    const file = join(job, 'run.sh');

    writeFileSync(file, iosScript(plan({ upload: false, push: false }), { highest: 100 }, { checkout: posix(checkout), jobDir: posix(job), exitFile: posix(join(job, 'exit')), path: `export PATH="${pathEntry(bin)}:$PATH";` }));

    const done = spawnSync('sh', [posix(file)], { encoding: 'utf8', env: { ...process.env, FLUXON_PLISTBUDDY: posix(join(bin, 'plistbuddy')) } });
    const out = `${done.stdout}${done.stderr}`;

    expect(done.status).not.toBe(0);
    expect(out).toContain('InkWatch.app says 1.0.5 (1), not 1.0.5 (101)');
    expect(out).not.toContain('fluxon: built');
  });
});

describe('folders on the Mac', () => {
  it('expands a leading ~/ to the home folder and quotes the rest', async () => {
    const { macFolder } = await import('../src/project/iosBuild.ts');

    expect(macFolder('~/development/app')).toBe(`"$HOME"/'development/app'`);
    expect(macFolder('~')).toBe('"$HOME"');
    expect(macFolder('/Users/me/My Apps')).toBe(`'/Users/me/My Apps'`);
  });
});
