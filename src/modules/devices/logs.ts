/**
 * Orbit's log, live, from either kind of device.
 *
 * Android filters logcat by the app's *uid* rather than its pid: the pid changes every
 * time the process restarts, and a restart (a crash, `am crash`, a memory kill) is
 * exactly when somebody is watching. The uid survives all of those.
 *
 * A simulator streams `log stream` for Orbit's own processes. Either way it is one
 * stream at a time per tab (`owner`, its page's id): starting another stops that tab's first.
 * One for the whole app until 2026-12-11: with Orbit and Keylo open on the same simulator, each
 * tab's Logs stopped the other's stream, and both showed whichever app's filter started last.
 */
import type { ChildProcess } from 'node:child_process';

import { adbPath, adbShell } from '../../engine/android.ts';
import { onLines, spawnOn, shellQuote, text } from '../../engine/exec.ts';
import { parsePackageUid } from '../../engine/parse.ts';
import type { Device } from '../../shared/types.ts';
import type { LogSource } from './api.ts';
import { appOn, safeExecutable } from './projectApps.ts';

/** Lines are sent in batches, so a chatty log is a few messages a second, not hundreds. */
const BatchMs = 150;

export interface LogSink {
  lines(deviceId: string, lines: string[]): void;
  end(deviceId: string, error?: string): void;
}

/** Each tab's stream, by its page's id; the CLI is owner 0. */
const streams = new Map<number, { deviceId: string; child: ChildProcess; stopped: boolean }>();

/*
 * Which start is the latest. A start waits on the device (Orbit's uid) before it spawns,
 * and a stop or a newer start in that wait used to find nothing to stop, so the older
 * start spawned anyway, untracked, and streamed beside the next one forever: the tab
 * opens a stream on mount and closes it on unmount, so switching tabs quickly showed
 * every line two and three times (2026-10-14). Bumped by both; a start that is no
 * longer the latest when its wait ends spawns nothing.
 */
const generations = new Map<number, number>();

export function stopLogs(owner = 0): void {
  generations.set(owner, (generations.get(owner) ?? 0) + 1);

  const current = streams.get(owner);

  if (current) {
    current.stopped = true;
    current.child.kill();
    streams.delete(owner);
  }
}

/**
 * `source` is Orbit's own lines, or everything the device logs (2026-10-14), for what
 * Orbit's lines alone cannot show: Play services refusing a request, the system
 * killing the process, Doze. Lines are `-v threadtime`, which carries the process id,
 * so the window can mark the moment Orbit restarted.
 */
export async function startLogs(device: Device, sink: LogSink, source: LogSource = 'app', owner = 0): Promise<void> {
  stopLogs(owner);

  const mine = generations.get(owner);

  const serial = device.address ?? '';
  let child: ChildProcess;

  if (device.platform === 'android' && source === 'device') {
    child = spawnOn(device.machine, adbPath(device.machine), ['-s', serial, 'logcat', '-v', 'threadtime']);
  } else if (device.platform === 'android') {
    const { app, id } = appOn(device);
    const listed = await adbShell(device.machine, serial, `pm list packages -U ${shellQuote(id)}`);
    const uid = parsePackageUid(text(listed), id);

    if (uid === undefined) {
      throw new Error(`${app.name} is not installed on this device`);
    }

    if (mine !== generations.get(owner)) {
      return;
    }

    // No `-T`: it counts lines *before* the uid filter, so `-T 300` means "of the last
    // 300 lines of everything, the app's", which for an idle app is none, and the log
    // opened blank. Without it logcat replays all it still holds for the uid (a few
    // hundred KB at most) and then follows, and the window keeps only the newest.
    child = spawnOn(device.machine, adbPath(device.machine), ['-s', serial, 'logcat', '-v', 'threadtime', `--uid=${uid}`]);
  } else {
    const executable = source === 'device' ? '' : safeExecutable(appOn(device).app, device);

    child = spawnOn('mac', 'xcrun', [
      'simctl',
      'spawn',
      serial,
      'log',
      'stream',
      '--style',
      'compact',
      '--level',
      source === 'device' ? 'info' : 'debug',
      // The whole simulator at debug is thousands of lines a second; at info it reads.
      ...(source === 'device' ? [] : ['--predicate', `process == "${executable}"`]),
    ]);
  }

  const session = { deviceId: device.id, child, stopped: false };
  let batch: string[] = [];
  let errors = '';

  streams.set(owner, session);

  const flush = setInterval(() => {
    if (batch.length > 0) {
      sink.lines(device.id, batch);
      batch = [];
    }
  }, BatchMs);

  onLines(child.stdout!, (line) => batch.push(line));
  child.stderr!.on('data', (chunk: Buffer) => {
    errors = (errors + chunk.toString('utf8')).slice(-2000);
  });

  child.on('close', (code) => {
    clearInterval(flush);

    if (batch.length > 0) {
      sink.lines(device.id, batch);
    }

    // Stopping on purpose is not an error, whatever the exit code says.
    sink.end(device.id, session.stopped || code === 0 ? undefined : errors.trim() || `exited with ${code}`);

    if (streams.get(owner) === session) {
      streams.delete(owner);
    }
  });
}
