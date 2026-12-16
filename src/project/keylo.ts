/**
 * Keylo, the secrets vault a project's signing and store keys are kept in.
 *
 * Fluxon calls the `keylo` command and never handles Keylo's own data. Keylo 2 keeps
 * secrets in a vault that syncs between the user's machines through a folder they
 * already share, so a key saved here on the PC is on the Mac and a Linux box too, and a
 * build there reads it with `keylo run`, which hands the value to the build alone.
 *
 * What Fluxon itself does with Keylo is narrow: find a Keylo new enough, list names
 * (which never decrypts a value), and save a value it was given (from a file Keylo
 * reads itself, or on stdin; never in an argument, which `ps` and shell history show).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { run } from '../engine/exec.ts';

/**
 * Sync and the vault came with 2.0, and `keylo run --file` with 2.3; 2.4.32 is the first
 * whose `--file` hands over a binary value (a keystore, a .p12) rather than refusing it.
 */
export const KeyloMinimum = [2, 4, 32] as const;

/** Whether `a.b.c` is at least the minimum. */
export function keyloNewEnough(version: string): boolean {
  const parts = version.split('.').map(Number);

  for (let index = 0; index < KeyloMinimum.length; index++) {
    const have = parts[index] ?? 0;
    const need = KeyloMinimum[index] ?? 0;

    if (have !== need) {
      return have > need;
    }
  }

  return true;
}

export type KeyloFound = { readonly ok: true; readonly path: string; readonly version: string } | { readonly ok: false; readonly old?: { readonly path: string; readonly version: string } };

/** `keylo 2.3.31 · built …`, read down to its number. */
export const keyloVersionOf = (output: string): string | undefined => /keylo (\d+\.\d+\.\d+)/.exec(output)?.[1];

/**
 * Where Keylo may be, newest install locations first: an old 1.x can still sit earlier
 * on the PATH after an update moved the program (Windows: `Programs\Keylo` to `Keylo`).
 */
export function keyloCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  const local = env.LOCALAPPDATA;
  const places =
    platform === 'win32'
      ? [local && join(local, 'Keylo', 'keylo.exe'), local && join(local, 'Programs', 'Keylo', 'keylo.exe')]
      : platform === 'darwin'
        ? [join(home, '.local', 'bin', 'keylo'), join(home, 'Applications', 'Keylo.app', 'Contents', 'MacOS', 'keylo')]
        : [join(home, '.local', 'bin', 'keylo')];

  // KEYLO_EXE: the Keylo that started this Fluxon (`keylo launch` sets it), whose launch key
  // the reads should ride.
  return [env.FLUXON_KEYLO, env.KEYLO_EXE, ...places.filter((place): place is string => Boolean(place) && existsSync(place as string)), 'keylo'].filter(
    (candidate, index, all): candidate is string => Boolean(candidate) && all.indexOf(candidate) === index,
  );
}

let found: Promise<KeyloFound> | undefined;

/**
 * The first Keylo new enough (`KeyloMinimum`); cached for the process. `fresh` looks
 * again, as Doctor does, so installing or updating Keylo shows without a restart.
 */
export function findKeylo(fresh = false): Promise<KeyloFound> {
  if (fresh) {
    found = undefined;
  }

  found ??= (async () => {
    let old: { path: string; version: string } | undefined;

    for (const path of keyloCandidates()) {
      const result = await run(path, ['version'], { timeoutMs: 15_000 });
      const version = result.code === 0 ? keyloVersionOf(result.stdout.toString('utf8')) : undefined;

      if (!version) {
        continue;
      }

      if (keyloNewEnough(version)) {
        return { ok: true, path, version };
      }

      old ??= { path, version };
    }

    return old ? { ok: false, old } : { ok: false };
  })();

  return found;
}

/**
 * Every secret's name, with its folder. Listing never decrypts a value, so it asks for no
 * identity check. Only the name matters to Fluxon: since Keylo 2.5 (folders, 2026-12-01) a
 * secret's folder is its name's path, `orbit/android-signing` for
 * `orbit/android-signing/keystore`, so the name fluxon.yaml gives says where it is.
 */
export async function keyloItems(path: string): Promise<Map<string, string | undefined>> {
  const result = await run(path, ['list', '--json'], { timeoutMs: 60_000 });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `keylo list exited with ${result.code}`);
  }

  const items = JSON.parse(result.stdout.toString('utf8')) as readonly { name?: unknown; category?: unknown }[];

  return new Map(
    items.filter((item): item is { name: string; category?: unknown } => typeof item.name === 'string').map((item) => [item.name, typeof item.category === 'string' ? item.category : undefined]),
  );
}

/**
 * One secret's value as text, for the rare value Fluxon itself must hand on (the Mac's
 * keychain password, to an ssh session's stdin). `keylo get` asks for the identity
 * check; a refusal, or no such secret, is undefined.
 */
export async function keyloReadText(path: string, name: string): Promise<string | undefined> {
  const result = await run(path, ['get', name], { timeoutMs: 120_000 });

  if (result.code !== 0) {
    return undefined;
  }

  const value = result.stdout.toString('utf8').replace(/\r?\n$/, '');

  return value.length > 0 ? value : undefined;
}

/** A secret `keyloReadAll` reads: `file` hands it over as a file (a private key), as `keylo run --file` does. */
export interface KeyloWanted {
  readonly name: string;
  readonly file?: boolean;
}

export type KeyloReadAll = { readonly values: ReadonlyMap<string, string> } | { readonly error: string };

/** The longest answer `keyloReadAll` takes: a few keys and passwords, never this much. */
const ReadLimit = 1024 * 1024;

/**
 * Several secrets' values as text, in ONE `keylo run` (2026-12-16), so one identity check
 * where a `keylo get` each asked once each (an iOS build's App Store Connect key, key id and
 * issuer, and the Mac's keychain password: four Windows Hello prompts). The keyloSteps.ts
 * pattern: `keylo run --file … --env … -- node keylo-read.cjs`, which sends the values back
 * over a pipe this process listens on for the length of the run (Keylo redacts stdout).
 *
 * Every name must be in Keylo (check with `keyloItems` first): Keylo refuses the whole run for
 * one it can't find. An error is Keylo's or the helper's message, names only: never a value.
 * `runner` is for tests.
 */
export async function keyloReadAll(path: string, wanted: readonly KeyloWanted[], helper: string, runner: typeof run = run): Promise<KeyloReadAll> {
  if (wanted.length === 0) {
    return { values: new Map() };
  }

  const variables = wanted.map((_, index) => `FLUXON_READ_${index}`);
  const nonce = randomBytes(32).toString('hex');
  const folder = process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'fluxon-keylo-'));
  const address = folder ? join(folder, 'return.sock') : `\\\\.\\pipe\\fluxon-keylo-${randomBytes(16).toString('hex')}`;
  let answer: Record<string, unknown> | undefined;

  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;

    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;

      if (size > ReadLimit) {
        socket.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    socket.on('end', () => {
      try {
        const sent = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { nonce?: unknown; values?: unknown };

        if (answer === undefined && sent.nonce === nonce && typeof sent.values === 'object' && sent.values !== null) {
          answer = sent.values as Record<string, unknown>;
        }
      } catch {
        // Not the helper's: ignored, and the run's own answer still counts.
      }

      socket.end();
    });
    socket.on('error', () => undefined);
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => resolve());
    });

    const args = ['run', ...wanted.flatMap((want, index) => [want.file ? '--file' : '--env', `${variables[index]}=${want.name}`]), '--', 'node', helper];
    const result = await runner(path, args, {
      timeoutMs: 180_000,
      env: {
        FLUXON_KEYLO_RETURN: address,
        FLUXON_KEYLO_NONCE: nonce,
        FLUXON_SECRETS: variables.join(','),
        FLUXON_FILES: variables.filter((_, index) => wanted[index]!.file).join(','),
      },
    });

    if (result.code !== 0 || !answer) {
      // Keylo's own refusal (names only), or the helper's fixed text; values Keylo redacts anyway.
      const said = result.stderr.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1);

      return { error: (said ?? `keylo run exited with ${result.code}`).slice(0, 400) };
    }

    const values = new Map<string, string>();

    for (const [index, want] of wanted.entries()) {
      const sent = answer[variables[index]!];

      if (typeof sent !== 'string') {
        return { error: `Keylo didn't hand over ${want.name}` };
      }

      values.set(want.name, Buffer.from(sent, 'base64').toString('utf8'));
    }

    return { values };
  } catch (error) {
    return { error: `Keylo couldn't be asked (${(error as NodeJS.ErrnoException).code ?? 'error'})` };
  } finally {
    server.close();

    if (folder) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

/**
 * `keyloReadAll`, and when that is refused in an app Keylo started (`KEYLO_APP`), a `keylo get`
 * each, which there ride Keylo's unlock without a prompt. A secret whose command rule lists
 * Fluxon but not `node` is read that way: `keylo get` is checked against Fluxon's own program,
 * `keylo run -- node` against node. Outside such an app each `get` would ask again, so not there.
 */
export async function keyloReadAllOrEach(path: string, wanted: readonly KeyloWanted[], helper: string, env: NodeJS.ProcessEnv = process.env, runner: typeof run = run): Promise<KeyloReadAll> {
  const all = await keyloReadAll(path, wanted, helper, runner);

  if ('values' in all || !env.KEYLO_APP) {
    return all;
  }

  const values = new Map<string, string>();

  for (const want of wanted) {
    const result = await runner(path, ['get', want.name], { timeoutMs: 120_000 });
    const value = result.code === 0 ? result.stdout.toString('utf8').replace(/\r?\n$/, '') : '';

    if (value.length === 0) {
      return all;
    }

    values.set(want.name, value);
  }

  return { values };
}

export type KeyloValue = { readonly file: string } | { readonly text: string };

/**
 * Saves one secret. A file is read by Keylo itself, so its bytes never pass through
 * Fluxon; text goes on stdin. Either way the value is never an argument. No `--category`:
 * the name's path is its folder, and Keylo 2.5 ignores the flag for a name with a `/`.
 */
export async function keyloSave(path: string, name: string, value: KeyloValue, notes: string): Promise<void> {
  const args = ['set', name, '--notes', notes, ...('file' in value ? ['--file', value.file] : [])];
  const result = await run(path, args, { timeoutMs: 120_000, ...('text' in value ? { input: value.text } : {}) });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `keylo set exited with ${result.code}`);
  }
}
