import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { jsDepsInstall, macJsDeps } from '../src/project/jsDeps.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-deps-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const posix = (path: string) => path.replace(/\\/g, '/');
const age = (path: string, seconds: number) => {
  const when = new Date(Date.now() + seconds * 1000);

  utimesSync(path, when, when);
};

/** The Mac's lines, run in `sh` with an `npm` that records its call and installs nothing but npm's own record. */
function runMac(): { code: number; out: string; npm: string } {
  const script = [
    `A=${JSON.stringify(posix(dir))}`,
    `say() { printf '\\nfluxon: %s\\n' "$*"; }`,
    `fail() { printf 'fluxon: %s\\n' "$*" >&2; exit 1; }`,
    `npm() { echo "npm $*" >> "$A/npm.log"; mkdir -p node_modules && touch node_modules/.package-lock.json; }`,
    macJsDeps,
  ].join('\n');
  const done = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
  const log = join(dir, 'npm.log');

  return { code: done.status ?? -1, out: done.stdout + done.stderr, npm: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

describe("a JavaScript app's packages", () => {
  it('are left alone for an app with no package.json', () => {
    expect(jsDepsInstall(dir)).toBeUndefined();
    expect(runMac().npm).toBe('');
  });

  it('are installed when node_modules is missing, and the Mac says why', () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'package-lock.json'), '{}');

    expect(jsDepsInstall(dir)).toEqual({ command: 'npm ci', reason: 'node_modules is missing' });

    const mac = runMac();

    expect(mac.code).toBe(0);
    expect(mac.out).toContain('fluxon: npm ci (node_modules is missing)');
    expect(mac.npm).toBe('npm ci\n');
  });

  it('are reinstalled when package-lock.json is newer than the last install, and not when it is current', () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
    age(join(dir, 'node_modules', '.package-lock.json'), -60);

    expect(jsDepsInstall(dir)?.reason).toBe('package-lock.json changed since the last install');
    expect(runMac().out).toContain('fluxon: npm ci (package-lock.json changed since the last install)');

    age(join(dir, 'node_modules', '.package-lock.json'), 60);
    rmSync(join(dir, 'npm.log'));

    expect(jsDepsInstall(dir)).toBeUndefined();
    expect(runMac()).toMatchObject({ code: 0, npm: '' });
  });

  it('use npm install with no lockfile, only when node_modules is missing', () => {
    writeFileSync(join(dir, 'package.json'), '{}');

    expect(jsDepsInstall(dir)).toEqual({ command: 'npm install', reason: 'node_modules is missing' });
    expect(runMac().npm).toBe('npm install\n');
    expect(jsDepsInstall(dir)).toBeUndefined();
  });

  it('stop the Mac build when the install fails', () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'package-lock.json'), '{}');

    const script = [`A=${JSON.stringify(posix(dir))}`, `say() { :; }`, `fail() { printf 'fluxon: %s\\n' "$*" >&2; exit 1; }`, 'npm() { return 1; }', macJsDeps, 'echo after'].join('\n');
    const done = spawnSync('sh', ['-c', script], { encoding: 'utf8' });

    expect(done.status).toBe(1);
    expect(done.stderr).toContain('fluxon: npm ci failed');
    expect(done.stdout).not.toContain('after');
  });
});
