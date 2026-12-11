/**
 * The captures library (2026-12-10): every screenshot, recording and walkthrough Fluxon has
 * made, by hand on Devices or by a test run, in one list that both tabs open.
 *
 * WHERE THINGS ARE
 *   What Devices saves (a screenshot, a recording, a walkthrough, a Diagnostics capture) stays
 *   where it always went, the user's Downloads/Fluxon, and is listed in `captures.json` beside
 *   the settings file. A test run's recording stays in that run's folder (Fluxon's own
 *   `tests/`), and is listed from the run's `run.json`, never copied.
 *
 * WHAT IS EVER DELETED
 *   Only on asking (Delete), and only a file this library lists inside one of those two
 *   folders. A test recording older than `KeepDays` goes by itself unless kept, since it is in
 *   Fluxon's folder and nobody chose to save it; nothing in Downloads ever goes by itself.
 *
 * Node built-ins only, as the rest of engine/: the CLI may list captures too.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { publish } from './events.ts';
import { settingsFile } from './settings.ts';

export const CaptureKinds = ['video', 'screenshot', 'walkthrough', 'folder'] as const;
export type CaptureKind = (typeof CaptureKinds)[number];

/** A step of a recording, by its time in it: a test's step, or something done through Fluxon's screen. */
export interface CaptureStep {
  /** Milliseconds from the recording's start. */
  readonly ms: number;
  readonly label: string;
  readonly status?: 'passed' | 'failed' | 'skipped' | 'warned' | 'other';

  /** Where a tap landed, in the device's screen pixels: the player draws a ring there. */
  readonly x?: number;
  readonly y?: number;
}

export interface Capture {
  readonly id: string;
  readonly kind: CaptureKind;
  readonly source: 'hand' | 'test';
  readonly name: string;
  readonly file: string;
  readonly at: string;
  readonly deviceName?: string;
  readonly platform?: 'android' | 'ios';
  readonly project?: string;
  readonly kept?: boolean;
  readonly steps?: readonly CaptureStep[];

  /** For a test's recording: its run's folder name, which the Tests tab knows it by. */
  readonly run?: string;

  /** A walkthrough: what it was made from. */
  readonly from?: string;

  /** A test run's recording: how its flows came out. */
  readonly result?: 'passed' | 'failed' | 'flaky';
}

/** The scheme a page plays a recording or shows a saved picture through (main/media.ts). */
export const MediaScheme = 'fluxon-media';

/** A page's URL for a file, which main answers only for one inside Fluxon's own folders. */
export const mediaUrl = (file: string): string => `${MediaScheme}://file/${encodeURIComponent(resolve(file))}`;

/** What the scheme serves, by extension: nothing else, whatever folder it's in. */
export const MediaTypes: Readonly<Record<string, string>> = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif' };

/** The file a media URL names, if it's one a page may read. */
export function mediaFile(url: string, roots: readonly string[]): string | undefined {
  try {
    const parsed = new URL(url);

    if (parsed.protocol !== `${MediaScheme}:` || parsed.hostname !== 'file') {
      return undefined;
    }

    const file = resolve(decodeURIComponent(parsed.pathname.slice(1)));

    return roots.some((root) => isInside(root, file)) && MediaTypes[extname(file).toLowerCase()] ? file : undefined;
  } catch {
    return undefined;
  }
}

/** How long a test run's recording stays unless kept. */
export const KeepDays = 14;

/** The folder test runs keep their files in (maestro.ts `testsFolder`). */
export const testsRoot = (): string => join(dirname(settingsFile()), 'tests');

const indexFile = (): string => join(dirname(settingsFile()), 'captures.json');

function readIndex(): Capture[] {
  try {
    const found = JSON.parse(readFileSync(indexFile(), 'utf8')) as unknown;

    return Array.isArray(found) ? (found as Capture[]).filter((each) => typeof each?.id === 'string' && typeof each.file === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(list: readonly Capture[]): void {
  const file = indexFile();
  const temp = `${file}.${process.pid}.tmp`;

  writeFileSync(temp, JSON.stringify(list, null, 2));
  renameSync(temp, file);
}

/** Adds a capture Devices just saved; returns it with its id. */
export function addCapture(capture: Omit<Capture, 'id' | 'at'> & { readonly at?: string }): Capture {
  try {
    const added: Capture = { ...capture, id: randomUUID(), at: capture.at ?? new Date().toISOString() };

    writeIndex([...readIndex(), added]);

    return added;
  } finally {
    publish('captures.changed', { change: 'added' });
  }
}

/** A test run's folder as the library needs it: its run.json, and whether its recording is there. */
interface RunFolder {
  readonly folder: string;
  readonly name: string;
  readonly record: {
    readonly id?: string;
    readonly project?: string;
    readonly app?: string;
    readonly deviceName?: string;
    readonly serial?: string;
    readonly platform?: 'android' | 'ios';
    readonly startedAt?: string;
    readonly flows?: readonly string[];
    readonly cases?: readonly { readonly name: string; readonly ok: boolean; readonly flaky?: boolean }[];
    readonly recording?: boolean;
    readonly kept?: boolean;
  };
}

/** Every test run's folder with a run.json, newest first. */
export function runFolders(): RunFolder[] {
  const root = testsRoot();
  let names: string[];

  try {
    names = readdirSync(root);
  } catch {
    return [];
  }

  return names
    .flatMap((name) => {
      try {
        return [{ folder: join(root, name), name, record: JSON.parse(readFileSync(join(root, name, 'run.json'), 'utf8')) as RunFolder['record'] }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (b.record.startedAt ?? '').localeCompare(a.record.startedAt ?? ''));
}

/** The library for a project (or every project's, given none): what Devices saved, and each test run's recording. */
export function listCaptures(project?: string): Capture[] {
  const saved = readIndex().filter((each) => existsSync(each.file) && (!project || !each.project || each.project === project));
  const recorded = runFolders()
    .filter((run) => run.record.recording && existsSync(join(run.folder, 'recording')) && (!project || run.record.project === project))
    .map((run): Capture => {
      const failed = run.record.cases?.some((found) => !found.ok) ?? false;
      const flaky = run.record.cases?.some((found) => found.flaky) ?? false;

      return {
        id: `run:${run.name}`,
        kind: 'video',
        source: 'test',
        name: run.record.flows?.length === 1 ? run.record.flows[0]!.replace(/\.ya?ml$/i, '') : run.record.app ?? 'test run',
        file: join(run.folder, 'recording'),
        at: run.record.startedAt ?? '',
        run: run.name,
        ...(run.record.deviceName ?? run.record.serial ? { deviceName: run.record.deviceName ?? run.record.serial } : {}),
        ...(run.record.platform ? { platform: run.record.platform } : {}),
        ...(run.record.project ? { project: run.record.project } : {}),
        ...(run.record.kept ? { kept: true } : {}),
        result: failed ? 'failed' : flaky ? 'flaky' : 'passed',
      };
    });

  return [...saved, ...recorded].sort((a, b) => b.at.localeCompare(a.at));
}

/** Renames or keeps a capture; a test run's recording is kept in its run.json. */
export function updateCapture(id: string, change: { readonly name?: string; readonly kept?: boolean }): void {
  try {
    if (id.startsWith('run:')) {
      const run = runFolders().find((each) => `run:${each.name}` === id);

      if (run && change.kept !== undefined) {
        writeFileSync(join(run.folder, 'run.json'), JSON.stringify({ ...run.record, kept: change.kept }, null, 2));
      }

      return;
    }

    const name = change.name?.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);

    writeIndex(readIndex().map((each) => (each.id === id ? { ...each, ...(name ? { name } : {}), ...(change.kept !== undefined ? { kept: change.kept } : {}) } : each)));
  } finally {
    publish('captures.changed', { change: 'updated' });
  }
}

/** Whether a path is inside a folder (or is it). */
export function isInside(folder: string, path: string): boolean {
  const found = relative(folder, path);

  return found === '' || (!found.startsWith('..') && !isAbsolute(found) && !found.split(sep).includes('..'));
}

/**
 * Deletes a capture and its file, but only a file inside `allowed` (Downloads/Fluxon, or the
 * tests folder for a run's recording): the library never deletes anything it didn't make.
 */
export function deleteCapture(id: string, allowed: readonly string[]): void {
  try {
    const found = listCaptures().find((each) => each.id === id);

    if (!found || !allowed.some((folder) => isInside(folder, found.file))) {
      throw new Error('Not a capture Fluxon can delete');
    }

    rmSync(found.file, { recursive: true, force: true });

    if (!id.startsWith('run:')) {
      writeIndex(readIndex().filter((each) => each.id !== id));
    } else {
      const run = runFolders().find((each) => `run:${each.name}` === id);

      if (run) {
        writeFileSync(join(run.folder, 'run.json'), JSON.stringify({ ...run.record, recording: false }, null, 2));
      }
    }
  } finally {
    publish('captures.changed', { change: 'deleted' });
  }
}

/** Several captures at once (2026-12-11), each by `deleteCapture`'s rule; one that can't go is named, never thrown. */
export function deleteCaptures(ids: readonly string[], allowed: readonly string[]): { deleted: number; failed: string[] } {
  try {
    const failed: string[] = [];
    let deleted = 0;

    for (const id of ids) {
      try {
        deleteCapture(id, allowed);
        deleted += 1;
      } catch {
        failed.push(id);
      }
    }

    return { deleted, failed };
  } finally {
    publish('captures.changed', { change: 'deleted' });
  }
}

/** Removes test runs' recordings older than `KeepDays` that nobody kept; returns how many went. */
export function pruneRecordings(now: number = Date.now()): number {
  let gone = 0;

  for (const run of runFolders()) {
    const at = Date.parse(run.record.startedAt ?? '');
    const recording = join(run.folder, 'recording');

    if (run.record.recording && !run.record.kept && Number.isFinite(at) && now - at > KeepDays * 86_400_000 && existsSync(recording)) {
      rmSync(recording, { recursive: true, force: true });
      writeFileSync(join(run.folder, 'run.json'), JSON.stringify({ ...run.record, recording: false }, null, 2));
      gone += 1;
    }
  }

  return gone;
}

/** A file's size, or 0. */
export function sizeOf(path: string): number {
  try {
    const stat = statSync(path);

    return stat.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0) : stat.size;
  } catch {
    return 0;
  }
}
