import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BuildStep } from '../src/project/androidBuild.ts';
import { encodeSteps, readKeyloRun, shareKeylo } from '../src/project/keyloSteps.ts';

const keylo = 'C:/keylo/keylo.exe';
const helper = 'C:/fluxon/keylo-steps.cjs';
const step = (label: string, extra: Partial<BuildStep> = {}): BuildStep => ({ label, command: 'node', args: [`${label}.cjs`], cwd: 'C:/app', ...extra });
const keyed = (label: string, secrets: string[], extra: Partial<BuildStep> = {}): BuildStep => ({ label, command: keylo, args: ['run', ...secrets, '--', 'node', `${label}.cjs`], cwd: 'C:/app', ...extra });

const decode = (encoded: string) => JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as { label: string; command: string; args: string[]; keep?: string[] }[];

describe('one keylo run for a build', () => {
  it('reads a keylo run step into its secrets and command', () => {
    expect(readKeyloRun(keyed('upload', ['--file', 'FLUXON_PLAY_KEY=GooglePlay/sa']), keylo)).toEqual({
      secrets: [{ flag: '--file', variable: 'FLUXON_PLAY_KEY', name: 'GooglePlay/sa' }],
      command: 'node',
      args: ['upload.cjs'],
    });
    expect(readKeyloRun(step('prebuild'), keylo)).toBeUndefined();
  });

  it('folds every step from the first keyed one to the last into one, each keeping only its own secrets', () => {
    const steps = [
      step('hook beforeBuild'),
      keyed('version code', ['--file', 'FLUXON_PLAY_KEY=GooglePlay/sa']),
      step('prebuild', { shell: true }),
      keyed('gradle', ['--file', 'ANDROID_KEYSTORE=app/keystore', '--env', 'ANDROID_STORE_PASSWORD=app/store'], { env: { ANDROID_KEY_ALIAS: 'secret-alias-7731' } }),
      step('signer'),
      keyed('upload', ['--file', 'FLUXON_PLAY_KEY=GooglePlay/sa']),
      step('push'),
    ];
    const shared = shareKeylo(steps, keylo, helper);

    expect(shared.map((each) => each.label)).toEqual(['hook beforeBuild', 'keys', 'push']);

    const group = shared[1]!;
    const split = group.args.indexOf('--');

    expect(group.args.slice(0, split)).toEqual(['run', '--file', 'FLUXON_PLAY_KEY=GooglePlay/sa', '--file', 'ANDROID_KEYSTORE=app/keystore', '--env', 'ANDROID_STORE_PASSWORD=app/store']);
    expect(group.args.slice(split + 1, split + 3)).toEqual(['node', helper]);
    // A local part's value rides the group's environment, never its arguments.
    expect(group.env).toEqual({ ANDROID_KEY_ALIAS: 'secret-alias-7731', FLUXON_SECRETS: 'FLUXON_PLAY_KEY,ANDROID_KEYSTORE,ANDROID_STORE_PASSWORD,ANDROID_KEY_ALIAS' });
    expect(group.args.join(' ')).not.toContain('secret-alias-7731');
    expect(Buffer.from(group.args.at(-1)!, 'base64').toString('utf8')).not.toContain('secret-alias-7731');

    const inner = decode(group.args.at(-1)!);

    expect(inner.map((each) => [each.label, each.command, each.keep ?? []])).toEqual([
      ['version code', 'node', ['FLUXON_PLAY_KEY']],
      ['prebuild', 'node', []],
      ['gradle', 'node', ['ANDROID_KEYSTORE', 'ANDROID_STORE_PASSWORD', 'ANDROID_KEY_ALIAS']],
      ['signer', 'node', []],
      ['upload', 'node', ['FLUXON_PLAY_KEY']],
    ]);
  });

  it('leaves a build with one keyed step, or two that disagree about a variable, as it was', () => {
    const one = [step('prebuild'), keyed('gradle', ['--env', 'A=x'])];
    const clash = [keyed('a', ['--env', 'A=x']), keyed('b', ['--env', 'A=y'])];

    expect(shareKeylo(one, keylo, helper)).toEqual(one);
    expect(shareKeylo(clash, keylo, helper)).toEqual(clash);
  });
});

describe('keylo-steps.cjs', () => {
  const script = join(import.meta.dirname, '..', 'src', 'project', 'keylo-steps.cjs');
  const show = (name: string) => ({ label: `show ${name}`, command: process.execPath, args: ['-e', `console.log('${name}=' + (process.env.${name} ?? '-'))`], cwd: process.cwd() });

  it('gives each step only its own secrets and stops at the first failure', () => {
    const steps = [
      { ...show('PLAY'), keep: ['PLAY'] },
      show('PLAY'),
      { ...show('STORE'), keep: ['STORE'] },
      { label: 'fail', command: process.execPath, args: ['-e', 'process.exit(3)'], cwd: process.cwd() },
      show('PLAY'),
    ];
    const ran = spawnSync(process.execPath, [script, encodeSteps(steps)], { env: { ...process.env, PLAY: 'p', STORE: 's', FLUXON_SECRETS: 'PLAY,STORE' }, encoding: 'utf8' });

    expect(ran.status).toBe(3);
    expect(ran.stdout.trim().split(/\r?\n/)).toEqual(['fluxon: show PLAY', 'PLAY=p', 'fluxon: show PLAY', 'PLAY=-', 'fluxon: show STORE', 'STORE=s', 'fluxon: fail']);
  });
});
