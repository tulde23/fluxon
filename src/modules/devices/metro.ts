/**
 * Metro, for the phone's debug build: the dev server its JavaScript comes from, which
 * is what makes hot reload work on the emulator.
 *
 * Run as a long-lived process of its own, not a build job, so it does not hold this
 * PC's one build slot for as long as somebody is editing. One at a time, on 8081, the
 * port the debug build and `adb reverse` both assume; something else already serving
 * there (a Metro started by hand in a terminal) is reported rather than fought.
 *
 * The emulator reaches it through `adb reverse tcp:8081 tcp:8081`, which makes the
 * emulator's own 127.0.0.1:8081 this PC's. Steadier than the LAN address Expo prints,
 * and it needs no firewall rule (CLAUDE.md, "Layout work belongs on the emulator").
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

import { adbShell, runAdb } from '../../engine/android.ts';
import { onLines, run, shellQuote, text } from '../../engine/exec.ts';
import { appForDevice, type DeviceApp, type DeviceKind } from './deviceApps.ts';
import { appOn, projectApps } from './projectApps.ts';
import type { Device } from '../../shared/types.ts';

export const MetroPort = 8081;

/** Kept for the window to show when it opens; Metro is chatty and only the tail matters. */
const KeptLines = 400;

let metro: { child: ChildProcess; lines: string[] } | undefined;

/** Whether anything answers on the Metro port, ours or not. */
export function metroListening(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(MetroPort, '127.0.0.1');

    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

export interface MetroStatus {
  /** Something is serving on 8081. */
  readonly running: boolean;

  /** fluxon started it, so it can stop it. */
  readonly ours: boolean;
  readonly lines: readonly string[];
}

export async function metroStatus(): Promise<MetroStatus> {
  return { running: await metroListening(), ours: metro !== undefined, lines: metro?.lines.slice(-KeptLines) ?? [] };
}

export interface MetroSink {
  lines(lines: string[]): void;
  end(code: number | null): void;
}

/**
 * Where Metro runs: the folder of the app whose JavaScript it serves, its `root:` in
 * fluxon.yaml (`mobile` for Keylo, `client` for Orbit). Until 2026-12-04 it was always
 * `client`, Orbit's, so in any other project Metro died at once and nothing served 8081.
 * The device's app when one is named, else the project's only app with JavaScript.
 */
export function metroFolder(apps: readonly DeviceApp[], dir: string, device?: DeviceKind): string {
  const served = (app: DeviceApp | undefined) => app !== undefined && (app.android?.metro === true || app.ios?.metro === true);
  const chosen = device ? appForDevice(apps, device) : undefined;
  const candidates = apps.filter(served);
  const app = served(chosen) ? chosen : candidates.length === 1 ? candidates[0] : undefined;

  if (!app) {
    throw new Error(
      candidates.length === 0
        ? "None of this project's apps loads its JavaScript from Metro (only Expo and React Native apps do)."
        : `This project has ${candidates.length} apps with JavaScript; run Metro from a device's App tab so Fluxon knows which.`,
    );
  }

  return join(dir, app.root);
}

export async function startMetro(sink: MetroSink, device?: DeviceKind): Promise<void> {
  if (metro) {
    return;
  }

  if (await metroListening()) {
    throw new Error(`Something is already serving on port ${MetroPort}; stop it first, or use it as it is`);
  }

  const { apps, dir } = projectApps();

  if (!dir) {
    throw new Error("This tab's project has no fluxon.yaml with apps in it, so Fluxon doesn't know where Metro should run.");
  }

  const cwd = metroFolder(apps, dir, device);

  if (!existsSync(cwd)) {
    throw new Error(`There is no ${cwd} for Metro to run in.`);
  }

  // `npx` is a .cmd on Windows, which Node will only start through a shell. The
  // arguments are fixed here, so the shell has nothing to interpret.
  const child = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['expo', 'start', '--dev-client', '--port', String(MetroPort)], {
    cwd,
    windowsHide: true,
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const session = { child, lines: [] as string[] };
  let batch: string[] = [];

  metro = session;

  const keep = (line: string) => {
    const clean = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

    session.lines.push(clean);
    batch.push(clean);

    if (session.lines.length > KeptLines) {
      session.lines.splice(0, session.lines.length - KeptLines);
    }
  };

  keep(`fluxon: starting Metro in ${cwd}`);

  const flush = setInterval(() => {
    if (batch.length > 0) {
      sink.lines(batch);
      batch = [];
    }
  }, 200);

  onLines(child.stdout!, keep);
  onLines(child.stderr!, keep);

  // A start that fails (no npx) says so in Metro's output, rather than vanishing.
  child.on('error', (error) => keep(`fluxon: Metro could not start: ${error.message}`));

  child.on('close', (code) => {
    clearInterval(flush);

    if (batch.length > 0) {
      sink.lines(batch);
    }

    if (metro === session) {
      metro = undefined;
    }

    sink.end(code);
  });
}

/** Stops the Metro fluxon started, and the node tree under it; never somebody else's. */
export async function stopMetro(): Promise<void> {
  const session = metro;

  if (!session?.child.pid) {
    return;
  }

  if (process.platform === 'win32') {
    await run('taskkill', ['/PID', String(session.child.pid), '/T', '/F']);
  } else {
    try {
      process.kill(-session.child.pid, 'SIGTERM');
    } catch {
      session.child.kill();
    }
  }
}

/**
 * The dev client's link to this PC's Metro, which skips its server picker: on the Expo
 * app's own dev client scheme, `exp+<slug>` (app.json), which was Orbit's until 2026-12-01.
 */
export const devClientUrl = (scheme: string): string => `${scheme}://expo-development-client/?url=${encodeURIComponent(`http://127.0.0.1:${MetroPort}`)}`;

/**
 * Points an Android device at this PC's Metro: `adb reverse` by serial, then opens the
 * debug build straight onto the server. By serial because a name is how a debug build
 * once went onto a physical phone that shared the emulator's name.
 */
export async function connectToMetro(device: Device, open: boolean): Promise<void> {
  const serial = device.address ?? '';
  const reversed = await runAdb(device.machine, serial, ['reverse', `tcp:${MetroPort}`, `tcp:${MetroPort}`]);

  if (reversed.code !== 0) {
    throw new Error(reversed.stderr.trim() || text(reversed).trim() || 'adb reverse failed');
  }

  if (open) {
    const { app, id } = appOn(device);

    if (!app.android?.metro) {
      throw new Error(`${app.name} is a ${app.framework} app, whose debug build doesn't load from Metro: install it and launch it as any build`);
    }

    // Expo's dev client opens straight onto this PC's server by its own link. A React Native
    // debug build has none and needs none: with the port reversed it loads from Metro itself.
    const started = app.devClientScheme
      ? await adbShell(device.machine, serial, `am start -a android.intent.action.VIEW -d ${shellQuote(devClientUrl(app.devClientScheme))}`)
      : await adbShell(device.machine, serial, `monkey -p ${shellQuote(id)} -c android.intent.category.LAUNCHER 1`);

    if (started.code !== 0 || /Error:/.test(text(started))) {
      throw new Error(openFailure(text(started), started.stderr));
    }

    // monkey says so in words, and still exits 0, when the package isn't installed.
    if (/monkey aborted|No activities found/i.test(text(started))) {
      throw new Error(`${app.name} isn't installed on this device as a debug build. Install the debug APK first.`);
    }
  }
}

/**
 * What went wrong, from `am start`'s output.
 *
 * It opens with "Starting: Intent { ... }" whether or not anything started, and the
 * reason is on a later line. Passing the whole output on showed only that first line,
 * so a debug build that was never installed read as "Failed: Starting: Intent", which
 * says nothing (2026-10-09). The common case is named in words: no app on the device
 * handles the dev client's link.
 */
export function openFailure(stdout: string, stderr: string): string {
  const all = `${stdout}\n${stderr}`;

  if (/unable to resolve Intent/i.test(all)) {
    return 'The app is not installed on this device as a debug build, so nothing opens the dev client link. Install the debug APK first.';
  }

  const error = all
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('Error'));

  return error ?? (all.trim() || 'Could not open the app on Metro');
}
