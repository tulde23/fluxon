import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pullRequestAsked } from '../src/modules/builds/pullRequest.ts';

const Builds = join(import.meta.dirname, '..', 'src', 'modules', 'builds');
const SetVersion = join(Builds, 'set-version.cjs');
const PushNumber = join(Builds, 'push-build-number.cjs');
const Env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: Env }).trim();

/** What GitHub answers a push to a branch that takes only pull requests (2026-12-15, Keylo). */
const Refusal = 'remote: error: GH013: Repository rule violations found for refs/heads/main.\nremote: - Changes must be made through a pull request.';

describe('the line a pushing script asks for a pull request with', () => {
  it('names a branch of Fluxon\'s and a title, with or without a job\'s own prefix', () => {
    expect(pullRequestAsked('fluxon: pull-request fluxon/version-1.0.6 :: Raise the app version to 1.0.6')).toEqual({
      branch: 'fluxon/version-1.0.6',
      title: 'Raise the app version to 1.0.6',
    });
    expect(pullRequestAsked('fluxon: fluxon: pull-request fluxon/android-version-code-71 :: Bump the Android version code to 71')?.branch).toBe('fluxon/android-version-code-71');
  });

  it('is never another branch, a path out, or a line that merely mentions one', () => {
    expect(pullRequestAsked('fluxon: pull-request main :: x')).toBeUndefined();
    expect(pullRequestAsked('fluxon: pull-request fluxon/../main :: x')).toBeUndefined();
    expect(pullRequestAsked('fluxon: pull-request fluxon/a;rm :: x')).toBeUndefined();
    expect(pullRequestAsked('opened a pull-request fluxon/version-1 :: x')).toBeUndefined();
  });
});

describe('pushMain', () => {
  it('is the same function in both scripts, which run alone on the Mac', () => {
    const between = (file: string) => {
      const text = readFileSync(file, 'utf8');

      return text.slice(text.indexOf('// <push-main>'), text.indexOf('// </push-main>'));
    };

    expect(between(SetVersion).length).toBeGreaterThan(200);
    expect(between(PushNumber)).toBe(between(SetVersion));
  });
});

/*
 * Against a real origin whose main takes only pull requests: a pre-receive hook refusing
 * refs/heads/main with GitHub's own words, as a ruleset does.
 */
describe('a main that takes changes only by pull request', { timeout: 60_000 }, () => {
  let root: string;
  let origin: string;
  let pc: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fluxon-pr-fallback-'));
    origin = join(root, 'origin.git');
    pc = join(root, 'pc');

    git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '--quiet', origin, pc);
    git(pc, 'checkout', '--quiet', '-b', 'main');
    git(pc, 'config', 'core.autocrlf', 'false');
    mkdirSync(join(pc, 'client'));
    writeFileSync(join(pc, 'client', 'app.json'), '{\n  "expo": {\n    "version": "1.0.1",\n    "android": {\n      "versionCode": 70\n    }\n  }\n}\n');
    git(pc, 'add', '.');
    git(pc, 'commit', '--quiet', '-m', 'Start');
    git(pc, 'push', '--quiet', '-u', 'origin', 'main');

    // From now on main is protected.
    const hook = join(origin, 'hooks', 'pre-receive');

    writeFileSync(
      hook,
      `#!/bin/sh\nwhile read old new ref; do if [ "$ref" = refs/heads/main ]; then printf '%s\\n' ${JSON.stringify(Refusal)} >&2; exit 1; fi; done\nexit 0\n`,
    );
    chmodSync(hook, 0o755);
  }, 60_000);

  afterEach(() => rmSync(root, { recursive: true, force: true }), 60_000);

  it('puts a raised version on a branch, asks for its pull request, and moves no checkout', () => {
    const before = git(pc, 'rev-parse', 'HEAD');
    const edits = JSON.stringify([{ file: 'client/app.json', kind: 'json', key: 'expo.version' }]);
    const result = spawnSync('node', [SetVersion, 'push', '1.0.2', pc, '--edits', edits], { cwd: pc, env: Env, encoding: 'utf8' });

    expect(result.status).toBe(3);
    expect(pullRequestAsked(result.stdout.split('\n').find((line) => line.includes('pull-request')) ?? '')).toEqual({
      branch: 'fluxon/version-1.0.2',
      title: 'Raise the app version to 1.0.2',
    });
    expect(git(origin, 'show', 'main:client/app.json')).toContain('"version": "1.0.1"');
    expect(git(origin, 'show', 'fluxon/version-1.0.2:client/app.json')).toContain('"version": "1.0.2"');
    expect(git(pc, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('puts a build number on a branch too, and a retry replaces that branch', () => {
    const bump = () => writeFileSync(join(pc, 'client', 'app.json'), readFileSync(join(pc, 'client', 'app.json'), 'utf8').replace('"versionCode": 70', '"versionCode": 71'));
    const push = () => spawnSync('node', [PushNumber, 'file', pc, 'client/app.json', 'expo'], { cwd: pc, env: Env, encoding: 'utf8' });

    bump();

    const first = push();

    expect(first.status).toBe(0);

    const asked = pullRequestAsked(first.stdout.split('\n').find((line) => line.includes('pull-request')) ?? '');

    expect(asked?.branch).toBe('fluxon/android-version-code-71');
    expect(first.stdout).toContain('merge it before the next upload');
    expect(git(origin, 'show', 'main:client/app.json')).toContain('"versionCode": 70');
    expect(git(origin, 'show', `${asked?.branch}:client/app.json`)).toContain('"versionCode": 71');

    // The same number again (an upload retried) goes to the same branch, not a refusal.
    bump();
    expect(push().status).toBe(0);
  });

  it('still fails on any other refusal', () => {
    writeFileSync(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "remote: disk full" >&2\nexit 1\n');

    const edits = JSON.stringify([{ file: 'client/app.json', kind: 'json', key: 'expo.version' }]);
    const result = spawnSync('node', [SetVersion, 'push', '1.0.2', pc, '--edits', edits], { cwd: pc, env: Env, encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('pull-request');
    expect(() => git(origin, 'rev-parse', '--verify', 'fluxon/version-1.0.2')).toThrow();
  });
});
