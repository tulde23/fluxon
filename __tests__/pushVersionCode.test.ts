import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const Script = join(import.meta.dirname, '..', 'src', 'modules', 'builds', 'push-build-number.cjs');
const release = createRequire(import.meta.url)('../src/project/play-release.cjs') as {
  writeCode: (text: string, kind: 'expo' | 'gradle', value: number) => string;
};

const Env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: Env }).trim();

/** InkStat's app.json as it was: no versionCode, and a plugin with an "android" of its own. */
const AppJson = [
  '{',
  '  "expo": {',
  '    "name": "InkStat",',
  '    "android": {',
  '      "package": "com.inkstat.app"',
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

describe('pushing a version code main has never had (push-build-number.cjs file)', { timeout: 60_000 }, () => {
  let root: string;
  let origin: string;
  let pc: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fluxon-push-code-'));
    origin = join(root, 'origin.git');
    pc = join(root, 'pc');

    git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '--quiet', origin, pc);
    git(pc, 'checkout', '--quiet', '-b', 'main');
    git(pc, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(pc, 'app.json'), AppJson);
    git(pc, 'add', '.');
    git(pc, 'commit', '--quiet', '-m', 'Start');
    git(pc, 'push', '--quiet', '-u', 'origin', 'main');

    // What the build's version-code step left: versionCode 3, added, not committed.
    writeFileSync(join(pc, 'app.json'), release.writeCode(AppJson, 'expo', 3));
  }, 60_000);

  afterEach(() => rmSync(root, { recursive: true, force: true }), 60_000);

  it('adds it to main in expo.android, and leaves this checkout clean on main', () => {
    const result = spawnSync('node', [Script, 'file', pc, 'app.json', 'expo'], { cwd: pc, env: Env, encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('pushed build 3 to main');

    const onMain = JSON.parse(git(pc, 'show', 'origin/main:app.json'));

    expect(onMain.expo.android.versionCode).toBe(3);
    expect(onMain.expo.plugins[0][1].android.versionCode).toBeUndefined();
    expect(git(pc, 'status', '--porcelain')).toBe('');
    expect(git(pc, 'rev-parse', 'HEAD')).toBe(git(pc, 'rev-parse', 'origin/main'));
    expect(readFileSync(join(pc, 'app.json'), 'utf8')).toContain('"versionCode": 3,');
  });

  it('discards the bump and catches up with main though a hook changed another file (Keylo, 2026-12-09)', () => {
    // A generated file the build hook rewrites, and main moved on since this checkout pulled.
    writeFileSync(join(pc, 'generated.h'), 'one\n');
    git(pc, 'add', 'generated.h');
    git(pc, 'commit', '--quiet', '-m', 'Generated');
    git(pc, 'push', '--quiet', 'origin', 'main');
    const other = join(root, 'other');
    git(root, 'clone', '--quiet', origin, other);
    writeFileSync(join(other, 'later.txt'), 'later\n');
    git(other, 'add', 'later.txt');
    git(other, 'commit', '--quiet', '-m', 'Later');
    git(other, 'push', '--quiet', 'origin', 'main');
    writeFileSync(join(pc, 'generated.h'), 'two\n');

    const result = spawnSync('node', [Script, 'file', pc, 'app.json', 'expo'], { cwd: pc, env: Env, encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(git(pc, 'rev-parse', 'HEAD')).toBe(git(pc, 'rev-parse', 'origin/main'));
    expect(git(pc, 'status', '--porcelain', '--untracked-files=no')).toBe('M generated.h');
    expect(JSON.parse(readFileSync(join(pc, 'app.json'), 'utf8')).expo.android.versionCode).toBe(3);
  });

  it('says there is nothing to push when main already has that number', () => {
    expect(spawnSync('node', [Script, 'file', pc, 'app.json', 'expo'], { cwd: pc, env: Env, encoding: 'utf8' }).status).toBe(0);

    const again = spawnSync('node', [Script, 'file', pc, 'app.json', 'expo'], { cwd: pc, env: Env, encoding: 'utf8' });

    expect(again.stdout).toContain('main already has build 3');
  });
});
