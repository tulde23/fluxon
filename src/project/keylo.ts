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
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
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

  return [env.FLUXON_KEYLO, ...places.filter((place): place is string => Boolean(place) && existsSync(place as string)), 'keylo'].filter(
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
