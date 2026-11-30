/**
 * How to start the Fluxon app, for `fluxon open`: recorded by the app each time it
 * starts, since the CLI can't know where it lives (a portable .exe kept anywhere, or a
 * dev build run by Electron from a checkout).
 *
 * Starting it again with `--project=<folder>` either starts it on that project or, when
 * it's running already, hands the folder to the running app, whose single-instance lock
 * turns it into a window (src/main/windows.ts). Kept beside the settings file.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { settingsFile } from './settings.ts';

export interface AppLaunch {
  /** The executable: the packaged .exe, or Electron for a dev build. */
  readonly exe: string;

  /** What goes before Fluxon's own arguments: the app's folder, for a dev build. */
  readonly args: readonly string[];
  readonly version: string;
  readonly recordedAt: string;
}

export const appLaunchFile = (): string => join(dirname(settingsFile()), 'app.json');

export function recordAppLaunch(launch: Omit<AppLaunch, 'recordedAt'>): void {
  const file = appLaunchFile();
  const temp = `${file}.${process.pid}.tmp`;

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temp, `${JSON.stringify({ ...launch, recordedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

/** The last launch the app recorded, if its executable is still there. */
export function readAppLaunch(): AppLaunch | undefined {
  try {
    const raw = JSON.parse(readFileSync(appLaunchFile(), 'utf8')) as Partial<AppLaunch>;

    if (typeof raw.exe !== 'string' || !Array.isArray(raw.args) || !raw.args.every((arg) => typeof arg === 'string') || !existsSync(raw.exe)) {
      return undefined;
    }

    return { exe: raw.exe, args: raw.args, version: String(raw.version ?? ''), recordedAt: String(raw.recordedAt ?? '') };
  } catch {
    return undefined;
  }
}

/** The arguments that open `folder`: the launch's own, then the project. */
export const openArguments = (launch: AppLaunch, folder: string): string[] => [...launch.args, `--project=${folder}`];

/** Every folder a launch names with `--project=<folder>`, in order: an update reopens them all. */
export const projectFlags = (argv: readonly string[]): string[] =>
  argv.filter((arg) => arg.startsWith('--project=')).map((arg) => arg.slice('--project='.length)).filter((folder) => folder.length > 0);

/** The arguments that reopen these projects, one window each. */
export const reopenArguments = (roots: readonly string[]): string[] => roots.map((root) => `--project=${root}`);

/**
 * The environment a window starts with: this one, without `ELECTRON_RUN_AS_NODE`. The
 * installed `fluxon` command runs the CLI on the app's own runtime with that set
 * (2026-11-30), and a window started with it inherited would run as plain Node, not open.
 */
export function windowEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _asNode, ...rest } = env;

  return rest;
}

/** Starts the app on `folder` (or on its last projects, without one), detached, so the terminal is free at once. */
export function launchApp(launch: AppLaunch, folder?: string): void {
  const args = folder === undefined ? [...launch.args] : openArguments(launch, folder);
  const child = spawn(launch.exe, args, { detached: true, stdio: 'ignore', windowsHide: false, env: windowEnv() });

  child.unref();
}

/**
 * How to start the window from here: this very runtime when the CLI runs inside the
 * installed app (the app is its own executable), else the launch the app last recorded.
 */
export function ownLaunch(): AppLaunch | undefined {
  if (process.versions['electron'] && process.env['ELECTRON_RUN_AS_NODE']) {
    return { exe: process.execPath, args: [], version: '', recordedAt: '' };
  }

  return readAppLaunch();
}
