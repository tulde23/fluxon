/**
 * Orbit's log, live, from either kind of device.
 *
 * Android filters logcat by the app's *uid* rather than its pid: the pid changes every
 * time the process restarts, and a restart (a crash, `am crash`, a memory kill) is
 * exactly when somebody is watching. The uid survives all of those.
 *
 * A simulator streams `log stream` for Orbit's own processes. Either way it is one
 * stream at a time: starting another stops the first.
 */
import type { ChildProcess } from 'node:child_process';

import { adbPath, adbShell } from '../../engine/android.ts';
import { onLines, spawnOn, shellQuote, text } from '../../engine/exec.ts';
import { parsePackageUid } from '../../engine/parse.ts';
import type { Device } from '../../shared/types.ts';
import { Bundles, type LogSource } from './api.ts';

/** Lines are sent in batches, so a chatty log is a few messages a second, not hundreds. */
const BatchMs = 150;

export interface LogSink {
  lines(deviceId: string, lines: string[]): void;
  end(deviceId: string, error?: string): void;
}

let current: { deviceId: string; child: ChildProcess; stopped: boolean } | undefined;

export function stopLogs(): void {
  if (current) {
    current.stopped = true;
    current.child.kill();
    current = undefined;
  }
}

/**
 * `source` is Orbit's own lines, or everything the device logs (2026-10-14), for what
 * Orbit's lines alone cannot show: Play services refusing a request, the system
 * killing the process, Doze. Lines are `-v threadtime`, which carries the process id,
 * so the window can mark the moment Orbit restarted.
 */
export async function startLogs(device: Device, sink: LogSink, source: LogSource = 'orbit'): Promise<void> {
  stopLogs();

  const serial = device.address ?? '';
  let child: ChildProcess;

  if (device.platform === 'android' && source === 'device') {
    child = spawnOn(device.machine, adbPath(device.machine), ['-s', serial, 'logcat', '-v', 'threadtime']);
  } else if (device.platform === 'android') {
    const listed = await adbShell(device.machine, serial, `pm list packages -U ${shellQuote(Bundles.android)}`);
    const uid = parsePackageUid(text(listed), Bundles.android);

    if (uid === undefined) {
      throw new Error('Orbit is not installed on this device');
    }

    // No `-T`: it counts lines *before* the uid filter, so `-T 300` means "of the last
    // 300 lines of everything, Orbit's", which for an idle app is none, and the log
    // opened blank. Without it logcat replays all it still holds for the uid (a few
    // hundred KB at most) and then follows, and the window keeps only the newest.
    child = spawnOn(device.machine, adbPath(device.machine), ['-s', serial, 'logcat', '-v', 'threadtime', `--uid=${uid}`]);
  } else {
    const executable = device.formFactor === 'watch' ? 'OrbitWatch' : 'Orbit';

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

  current = session;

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

    if (current === session) {
      current = undefined;
    }
  });
}
