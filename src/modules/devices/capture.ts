/**
 * Keeping what a device showed: the screenshot on screen, and a recording. (Its logs
 * and dumps are `dump.ts`, which registers its manifest here.)
 *
 * Files go to one folder the caller names (the window uses Downloads/fluxon),
 * named after the device and the moment. Only files saved here can be revealed, so
 * "show in folder" cannot be pointed at anything else on the disk.
 */
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { adbPath, adbShell, runAdb } from '../../engine/android.ts';
import { runShellOnMac, shellQuote, spawnOn } from '../../engine/exec.ts';
import { simulatorTurn } from '../../engine/ios.ts';
import { rotateMp4 } from '../../engine/mp4Rotate.ts';
import { isPng } from '../../engine/parse.ts';
import type { Device } from '../../shared/types.ts';

const saved = new Set<string>();

export const wasSaved = (file: string) => saved.has(file);

/** For a file saved elsewhere in this module (a capture's manifest), so it can be revealed. */
export const markSaved = (file: string) => void saved.add(file);

function fileFor(dir: string, device: Device, extension: string): string {
  mkdirSync(dir, { recursive: true });

  const name = device.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = join(dir, `${name}-${stamp}.${extension}`);

  saved.add(file);

  return file;
}

/** Log lines the window is showing, as text; capped so a bad call cannot fill a disk. */
export function saveLog(dir: string, device: Device, lines: string): string {
  if (lines.length > 20 * 1024 * 1024) {
    throw new Error('Too much to save');
  }

  const file = fileFor(dir, device, 'log');

  writeFileSync(file, lines, 'utf8');

  return file;
}

/** The PNG the window is showing, those exact bytes, rather than a fresh capture. */
export function downloadScreenshot(dir: string, device: Device, base64: string): string {
  const bytes = Buffer.from(base64, 'base64');

  if (!isPng(bytes) || bytes.length > 40 * 1024 * 1024) {
    throw new Error('Not a screenshot');
  }

  const file = fileFor(dir, device, 'png');

  writeFileSync(file, bytes);

  return file;
}

/** Android's `screenrecord` stops itself at three minutes; this is its own limit. */
export const AndroidRecordLimitSeconds = 180;

const DeviceFile = '/sdcard/fluxon.mp4';

const recordings = new Map<string, { stop: () => Promise<Buffer | void>; child?: ChildProcess }>();

export const isRecording = (device: Device) => recordings.has(device.id);

export async function startRecording(device: Device): Promise<void> {
  if (recordings.has(device.id)) {
    throw new Error('Already recording this device');
  }

  const serial = device.address ?? '';

  if (device.platform === 'android') {
    const child = spawnOn(device.machine, adbPath(device.machine), [
      '-s',
      serial,
      'shell',
      `screenrecord --time-limit ${AndroidRecordLimitSeconds} ${DeviceFile}`,
    ]);
    const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));

    recordings.set(device.id, {
      child,
      stop: async () => {
        // SIGINT lets screenrecord finish the file; killing adb would leave it unreadable.
        await adbShell(device.machine, serial, 'pkill -INT screenrecord');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 8_000))]);
      },
    });

    return;
  }

  // simctl records until interrupted, and closing ssh does not interrupt a process that
  // writes nothing to it, so it runs detached on the Mac with its pid kept to stop it.
  const base = `/tmp/fluxon-${serial}`;
  // Simulator records its screen never turned: a sideways one is saved turned (2026-12-15),
  // by its MP4's display matrix, as it stood when recording began.
  const turn = await simulatorTurn(serial).catch(() => 0);
  const started = await runShellOnMac(
    `rm -f ${base}.mp4; nohup xcrun simctl io ${shellQuote(serial)} recordVideo --codec=h264 --force ${base}.mp4 `
      + `>/dev/null 2>&1 & echo $! > ${base}.pid`,
  );

  if (started.code !== 0) {
    throw new Error(started.stderr.trim() || 'Could not start recording');
  }

  recordings.set(device.id, {
    stop: async () => {
      await runShellOnMac(
        `P=$(cat ${base}.pid) && kill -INT $P; for i in $(seq 1 40); do kill -0 $P 2>/dev/null || break; sleep 0.25; done`,
        { timeoutMs: 20_000 },
      );

      const video = await runShellOnMac(`cat ${base}.mp4 && rm -f ${base}.mp4 ${base}.pid`, { timeoutMs: 120_000 });

      return (turn ? rotateMp4(video.stdout, turn) : undefined) ?? video.stdout;
    },
  });
}

export async function stopRecording(dir: string, device: Device): Promise<string> {
  const recording = recordings.get(device.id);

  if (!recording) {
    throw new Error('Not recording this device');
  }

  recordings.delete(device.id);

  const bytes = await recording.stop();
  const file = fileFor(dir, device, 'mp4');

  if (device.platform === 'android') {
    // The file settles a moment after screenrecord exits.
    await new Promise((resolve) => setTimeout(resolve, 600));

    const pulled = await runAdb(device.machine, device.address ?? '', ['pull', DeviceFile, file], { timeoutMs: 120_000 });

    await adbShell(device.machine, device.address ?? '', `rm -f ${DeviceFile}`);

    if (pulled.code !== 0) {
      saved.delete(file);
      throw new Error(pulled.stderr.trim() || 'Could not copy the recording off the device');
    }
  } else {
    if (!bytes || bytes.length === 0) {
      saved.delete(file);
      throw new Error('The recording came back empty');
    }

    writeFileSync(file, bytes);
  }

  return file;
}
