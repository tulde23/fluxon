/**
 * One Keylo read for an iOS build (2026-12-16): `keyloReadAll` asks `keylo get A B C --json` once,
 * and a Keylo too old for several names gets a `keylo get` each. No Keylo here: `fakeKeylo`
 * answers as Keylo would, from a fake vault.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { run, RunResult } from '../src/engine/exec.ts';
import { type KeySource, readIosSecrets } from '../src/project/iosBuild.ts';
import { keyloCandidates, keyloReadAll } from '../src/project/keylo.ts';
import { keyloRestart, keyloStart, Swap } from '../src/modules/settings/update.ts';
import { swapCommandLine } from '../src/modules/settings/outliveApp.ts';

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

type Keylo = 'new' | 'old' | 'refuses' | 'garbled';

const answer = (code: number, stdout: string, stderr = ''): Promise<RunResult> => Promise.resolve({ code, stdout: Buffer.from(stdout), stderr });

/** `keylo get NAME… [--json]` from `vault`: today's Keylo, one from before several names, one that declines, one that prints nonsense. */
function fakeKeylo(calls: (readonly string[])[], kind: Keylo = 'new') {
  return (_path: string, args: readonly string[]): Promise<RunResult> => {
    calls.push(args);

    const json = args.includes('--json');
    const names = args.slice(1).filter((arg) => arg !== '--json');

    if (kind === 'refuses') {
      return answer(1, '', "\u001b[31mError\u001b[0m\nYou declined the check for 'orbit/asc/key'.\n");
    }

    if (kind === 'garbled') {
      return answer(0, 'not json, but maybe a value');
    }

    if (kind === 'old' && json) {
      return answer(2, '', 'Unknown option --json.\n');
    }

    if (names.some((name) => vault[name] === undefined)) {
      return answer(1, '', 'no such secret');
    }

    return json ? answer(0, `${JSON.stringify(Object.fromEntries(names.map((name) => [name, vault[name]])))}\n`) : answer(0, `${vault[names[0]!]}\n`);
  };
}

const names = ['orbit/asc/key', 'orbit/asc/keyId', 'mac/keychain'];

describe('reading several secrets with one keylo get', () => {
  it('asks once, with every name and --json, and takes the values from its JSON', async () => {
    const calls: (readonly string[])[] = [];

    expect(await keyloReadAll('keylo', names, fakeKeylo(calls))).toEqual({ values: new Map(names.map((name) => [name, vault[name]!])) });
    expect(calls).toEqual([['get', 'orbit/asc/key', 'orbit/asc/keyId', 'mac/keychain', '--json']]);
  });

  it('reads one at a time from a Keylo that knows no --json, so nothing breaks before it is updated', async () => {
    const calls: (readonly string[])[] = [];
    const read = await keyloReadAll('keylo', names, fakeKeylo(calls, 'old'));

    // `keylo get` prints a newline after the value, which the old path takes off, as it always did.
    expect(read).toEqual({ values: new Map(names.map((name) => [name, vault[name]!])) });
    expect(calls).toEqual([['get', ...names, '--json'], ...names.map((name) => ['get', name])]);
  });

  it("says Keylo's refusal, its last line without colours, and asks no more", async () => {
    const calls: (readonly string[])[] = [];

    expect(await keyloReadAll('keylo', names, fakeKeylo(calls, 'refuses'))).toEqual({ error: "You declined the check for 'orbit/asc/key'." });
    expect(calls).toHaveLength(1);
  });

  it('never repeats an answer that isn’t JSON', async () => {
    const read = await keyloReadAll('keylo', names, fakeKeylo([], 'garbled'));

    expect(read).toEqual({ error: "Keylo's answer wasn't JSON" });
    expect(JSON.stringify(read)).not.toContain('maybe a value');
  });

  it('asks nothing for nothing', async () => {
    const calls: (readonly string[])[] = [];

    expect(await keyloReadAll('keylo', [], fakeKeylo(calls))).toEqual({ values: new Map() });
    expect(calls).toHaveLength(0);
  });
});

describe("an iOS build's secrets", () => {
  const source: KeySource = { key: { keylo: 'orbit/asc/key' }, keyId: { keylo: 'orbit/asc/keyId' }, issuer: { keylo: 'orbit/asc/issuer' } };
  const keylo = { ok: true, path: 'keylo', version: '2.6.0' } as const;

  it('reads the key and the Mac password in one call', async () => {
    const calls: (readonly string[])[] = [];
    const read = await readIosSecrets(source, keylo, ['mac/keychain'], (path, wanted) => keyloReadAll(path, wanted, fakeKeylo(calls)));

    expect(calls).toEqual([['get', 'orbit/asc/key', 'orbit/asc/keyId', 'orbit/asc/issuer', 'mac/keychain', '--json']]);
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

  it('offers a restart only when Keylo lists this copy and did not start it', async () => {
    const exe = String.raw`C:\Users\x\AppData\Local\Programs\Fluxon\Fluxon.exe`;
    const found = () => Promise.resolve({ ok: true, path: 'keylo', version: '2.6.0' } as const);
    const asked: string[][] = [];
    const says = (stdout: string, code = 0) =>
      ((_command: string, args: readonly string[]) => {
        asked.push([...args]);

        return Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: '' });
      }) as unknown as typeof run;
    const listed = JSON.stringify([
      { name: 'Other', program: String.raw`C:\other.exe` },
      { name: 'My Fluxon', program: String.raw`c:/users/x/AppData/Local/Programs/Fluxon/fluxon.exe` },
    ]);

    expect(await keyloStart({}, exe, found, says(listed))).toEqual({ app: 'My Fluxon', path: 'keylo' });
    expect(asked).toEqual([['apps', '--json']]);

    // Keylo started it, or it runs inside an app Keylo started: nothing to offer, and Keylo isn't asked.
    expect(await keyloStart({ KEYLO_APP: 'My Fluxon' }, exe, found, says(listed))).toBeNull();
    expect(await keyloStart({ KEYLO_ACCESS_KEY: 'k' }, exe, found, says(listed))).toBeNull();
    // From the source.
    expect(await keyloStart({}, '', found, says(listed))).toBeNull();
    expect(asked).toHaveLength(1);

    expect(await keyloStart({}, exe, () => Promise.resolve({ ok: false } as const), says(listed))).toBeNull();
    expect(await keyloStart({}, String.raw`C:\portable\fluxon.exe`, found, says(listed))).toBeNull();
    expect(await keyloStart({}, exe, found, says('', 2))).toBeNull();
    expect(await keyloStart({}, exe, found, says('No apps yet.'))).toBeNull();
    expect(await keyloStart({}, exe, found, says(JSON.stringify([null, 3, { name: 'Flu"xon', program: exe }])))).toBeNull();
  });

  it('restarts without touching the .exe', () => {
    expect(Swap).toContain("} elseif ($Mode -eq 'portable') {");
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
