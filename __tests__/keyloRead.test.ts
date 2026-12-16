/**
 * One Keylo read for an iOS build (2026-12-16): `keyloReadAll` runs `keylo run … -- node
 * keylo-read.cjs` once and takes the values back over a private pipe. No Keylo here: a fake
 * `keylo run` (`fakeKeylo`) does what Keylo would, from a fake vault, and starts the real helper.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RunOptions, RunResult } from '../src/engine/exec.ts';
import { type KeySource, readIosSecrets } from '../src/project/iosBuild.ts';
import { keyloCandidates, keyloReadAll, keyloReadAllOrEach, type KeyloWanted } from '../src/project/keylo.ts';
import { keyloRestart, Swap } from '../src/modules/settings/update.ts';
import { swapCommandLine } from '../src/modules/settings/outliveApp.ts';

const helper = join(import.meta.dirname, '..', 'src', 'project', 'keylo-read.cjs');
const pem = '-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\n-----END PRIVATE KEY-----\n';
const vault: Record<string, string> = {
  'orbit/asc/key': pem,
  'orbit/asc/keyId': 'ABC123DEF4',
  'orbit/asc/issuer': '11111111-2222-3333-4444-555555555555',
  'mac/keychain': 'correct horse battery staple',
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-keylo-read-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Call {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** `keylo run --file|--env VAR=name … -- cmd args` as Keylo runs it, from `vault`; `get` too. */
function fakeKeylo(calls: Call[], refuse = false) {
  return (_path: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> => {
    calls.push({ args, env: options.env ?? {} });

    if (args[0] === 'get') {
      const value = vault[args[1]!];

      return Promise.resolve(value ? { code: 0, stdout: Buffer.from(`${value}\n`), stderr: '' } : { code: 1, stdout: Buffer.alloc(0), stderr: 'no such secret' });
    }

    if (refuse) {
      return Promise.resolve({ code: 2, stdout: Buffer.alloc(0), stderr: "\u001b[33mNote\u001b[0m\n'orbit/asc/key' may only be run with: fluxon. The command 'node' isn't allowed\n" });
    }

    const split = args.indexOf('--');
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ...options.env };

    for (let index = 1; index < split; index += 2) {
      const [variable, name] = args[index + 1]!.split('=') as [string, string];

      if (args[index] === '--file') {
        const file = join(dir, `${variable}.secret`);

        writeFileSync(file, vault[name]!);
        env[variable] = file;
      } else {
        env[variable] = vault[name]!;
      }
    }

    return new Promise((resolve) => {
      const child = spawn(process.execPath, args.slice(split + 2), { env });
      const out: Buffer[] = [];
      let err = '';

      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
      child.on('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }));
    });
  };
}

const wanted: KeyloWanted[] = [{ name: 'orbit/asc/key', file: true }, { name: 'orbit/asc/keyId' }, { name: 'mac/keychain' }];

describe('reading several secrets in one keylo run', () => {
  it('hands every value back over the pipe, in one run, with names alone on the command line', async () => {
    const calls: Call[] = [];
    const read = await keyloReadAll('keylo', wanted, helper, fakeKeylo(calls));

    expect(read).toEqual({
      values: new Map([
        ['orbit/asc/key', pem],
        ['orbit/asc/keyId', 'ABC123DEF4'],
        ['mac/keychain', 'correct horse battery staple'],
      ]),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual([
      'run',
      '--file',
      'FLUXON_READ_0=orbit/asc/key',
      '--env',
      'FLUXON_READ_1=orbit/asc/keyId',
      '--env',
      'FLUXON_READ_2=mac/keychain',
      '--',
      'node',
      helper,
    ]);
    expect(calls[0]!.env.FLUXON_SECRETS).toBe('FLUXON_READ_0,FLUXON_READ_1,FLUXON_READ_2');
    expect(calls[0]!.env.FLUXON_FILES).toBe('FLUXON_READ_0');

    for (const value of Object.values(vault)) {
      expect(JSON.stringify(calls)).not.toContain(value.trim());
    }
  });

  it("says Keylo's refusal, its last line without colours, and never a value", async () => {
    const read = await keyloReadAll('keylo', wanted, helper, fakeKeylo([], true));

    expect(read).toEqual({ error: "'orbit/asc/key' may only be run with: fluxon. The command 'node' isn't allowed" });
  });

  it('takes nothing from a caller without the run’s nonce', async () => {
    const read = await keyloReadAll('keylo', [{ name: 'mac/keychain' }], helper, async (_path, _args, options = {}) => {
      // Something else on the machine answers first, without the nonce, and the run then fails.
      await new Promise<void>((resolve) => {
        const socket = createConnection(options.env!.FLUXON_KEYLO_RETURN!, () => socket.end(JSON.stringify({ nonce: 'guess', values: { FLUXON_READ_0: 'eA==' } })));

        socket.on('close', () => resolve());
        socket.on('error', () => resolve());
      });

      return { code: 0, stdout: Buffer.alloc(0), stderr: '' };
    });

    expect('error' in read).toBe(true);
  });

  it('asks nothing for nothing', async () => {
    const calls: Call[] = [];

    expect(await keyloReadAll('keylo', [], helper, fakeKeylo(calls))).toEqual({ values: new Map() });
    expect(calls).toHaveLength(0);
  });

  it('falls back to a keylo get each only in an app Keylo started, where they ask nothing', async () => {
    const outside: Call[] = [];

    expect('error' in (await keyloReadAllOrEach('keylo', wanted, helper, {}, fakeKeylo(outside, true)))).toBe(true);
    expect(outside.map((call) => call.args[0])).toEqual(['run']);

    const launched: Call[] = [];
    const read = await keyloReadAllOrEach('keylo', wanted, helper, { KEYLO_APP: 'Fluxon' }, fakeKeylo(launched, true));

    expect(read).toEqual({ values: new Map(wanted.map((want) => [want.name, vault[want.name]!])) });
    expect(launched.map((call) => call.args[0])).toEqual(['run', 'get', 'get', 'get']);
  });
});

describe("an iOS build's secrets", () => {
  const source: KeySource = { key: { keylo: 'orbit/asc/key' }, keyId: { keylo: 'orbit/asc/keyId' }, issuer: { keylo: 'orbit/asc/issuer' } };
  const keylo = { ok: true, path: 'keylo', version: '2.6.0' } as const;

  it('reads the key and the Mac password in one call, the .p8 as a file', async () => {
    const asked: KeyloWanted[][] = [];
    const read = await readIosSecrets(source, keylo, ['mac/keychain'], (_path, want) => {
      asked.push([...want]);

      return Promise.resolve({ values: new Map(want.map((one) => [one.name, vault[one.name]!])) });
    });

    expect(asked).toEqual([[{ name: 'orbit/asc/key', file: true }, { name: 'orbit/asc/keyId' }, { name: 'orbit/asc/issuer' }, { name: 'mac/keychain' }]]);
    expect(read.credentials).toEqual({ key: pem, keyId: 'ABC123DEF4', issuer: '11111111-2222-3333-4444-555555555555' });
    expect(read.values.get('mac/keychain')).toBe('correct horse battery staple');
  });

  it('asks Keylo for nothing when the key is on this PC, as before', async () => {
    const file = join(dir, 'AuthKey.p8');

    writeFileSync(file, pem);

    const read = await readIosSecrets({ key: { file }, keyId: { text: 'ABC123DEF4' }, issuer: { text: '11111111-2222-3333-4444-555555555555' } }, keylo, [], () => {
      throw new Error('Keylo was asked');
    });

    expect(read.credentials).toEqual({ key: pem, keyId: 'ABC123DEF4', issuer: '11111111-2222-3333-4444-555555555555' });
  });

  it('names the missing part and Keylo’s reason, never a value', async () => {
    const read = await readIosSecrets(source, keylo, [], () => Promise.resolve({ error: 'declined' }));

    expect(read).toEqual({ credentials: { missing: 'key' }, values: new Map(), problem: 'declined' });
  });
});

describe('the Keylo that started Fluxon', () => {
  it('is looked for first, after FLUXON_KEYLO', () => {
    expect(keyloCandidates({ FLUXON_KEYLO: '/opt/a', KEYLO_EXE: '/opt/b' }, 'linux', dir)).toEqual(['/opt/a', '/opt/b', 'keylo']);
  });

  it('restarts an updated Fluxon only when Keylo started it, through that Keylo', async () => {
    const own = join(dir, 'keylo.exe');
    const none = () => Promise.resolve({ ok: false } as const);

    writeFileSync(own, '');
    expect(existsSync(own)).toBe(true);

    expect(await keyloRestart({}, none)).toBeUndefined();
    expect(await keyloRestart({ KEYLO_APP: 'Fluxon', KEYLO_EXE: own }, none)).toEqual({ path: own, app: 'Fluxon' });
    expect(await keyloRestart({ KEYLO_APP: 'Flu"xon', KEYLO_EXE: own }, none)).toBeUndefined();
    expect(await keyloRestart({ KEYLO_APP: 'Fluxon' }, none)).toBeUndefined();
    expect(await keyloRestart({ KEYLO_APP: 'Fluxon' }, () => Promise.resolve({ ok: true, path: '/usr/bin/keylo', version: '2.6.0' }))).toEqual({ path: '/usr/bin/keylo', app: 'Fluxon' });
  });

  it("gives the step Keylo and the app's name, and the step falls back to starting Fluxon itself", () => {
    const base = { script: 's', mode: 'installed', source: 'a', target: 'b', waits: [1], reopen: '', message: 'm' } as const;

    expect(swapCommandLine(base)).toContain('-Keylo "none" -KeyloApp "none"');
    expect(swapCommandLine({ ...base, keylo: { path: String.raw`C:\Users\x\AppData\Local\Keylo\keylo.exe`, app: 'My Fluxon' } })).toContain(
      String.raw`-Keylo "C:\Users\x\AppData\Local\Keylo\keylo.exe" -KeyloApp "My Fluxon"`,
    );
    expect(Swap).toContain("$launch = @('launch', ('\"' + $KeyloApp + '\"'))");
    expect(Swap).toContain("'KEYLO_ACCESS_KEY'");
    expect(Swap).toContain('if (-not $started) {');
    expect(Swap).toContain('Start-Process -FilePath $Target');
  });
});
