/**
 * A device's screen, recorded for as long as a test run lasts (2026-12-10), so a run can be
 * watched afterwards beside its steps, and made into a walkthrough.
 *
 * ANDROID
 *   `screenrecord` stops itself at three minutes, so a loop on the device starts it again
 *   until a stop file appears: one MP4 per part, `/sdcard/fluxon-run-<n>.mp4`, each announced
 *   on the loop's output as it starts. Each part's start is stamped with this PC's clock as the
 *   announcement arrives, which is the clock Maestro's step times use when it runs here. Taps
 *   are drawn into the video by Android itself (`show_touches`), put back as they were after.
 *   Stopping is SIGINT, never a kill: a killed screenrecord leaves a file with no index.
 *
 * iOS SIMULATOR
 *   `simctl io recordVideo` on the Mac, detached and stopped with SIGINT as capture.ts does,
 *   in H.264 so the window can play it. Its start is stamped with the Mac's clock, which is the
 *   clock Maestro's step times use there, since Maestro runs on the Mac for a simulator.
 *
 * What a recording is, `recording.json` in its folder: the parts in order, each with when it
 * started. Node built-ins only: the CLI runs this too.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { adbPath, adbShell, runAdb } from './android.ts';
import { onLines, runShellOnMac, shellQuote, spawnOn } from './exec.ts';
import { simulatorTurn } from './ios.ts';
import { rotateMp4 } from './mp4Rotate.ts';
import type { MachineId } from '../shared/types.ts';

/** One file of a recording, and when (ms since 1970) its first frame was asked for. */
export interface RecordingPart {
  readonly file: string;
  readonly startedAt: number;
}

/** A recording's `recording.json`: its parts, and whose clock their times are on. */
export interface Recording {
  readonly platform: 'android' | 'ios';
  readonly parts: readonly RecordingPart[];
}

export const RecordingFile = 'recording.json';

/** A UDID or adb serial; the same rule the run's plan already held it to. */
const Safe = /^[A-Za-z0-9._:-]{1,64}$/;

export interface RunRecorder {
  /** Stops, brings the parts into the folder, and writes recording.json; undefined when nothing was recorded. */
  stop(): Promise<Recording | undefined>;
}

const Stop = '/sdcard/fluxon-run.stop';
const Part = (index: number | string) => `/sdcard/fluxon-run-${index}.mp4`;

/**
 * Starts recording a device into `folder`. A failure to start is thrown, before the run
 * begins, so a run asked to record never runs unrecorded without saying so.
 */
export async function startRunRecording(device: { readonly machine: MachineId; readonly platform: 'android' | 'ios'; readonly serial: string }, folder: string): Promise<RunRecorder> {
  if (!Safe.test(device.serial)) {
    throw new Error('Not a device that can be recorded');
  }

  mkdirSync(folder, { recursive: true });

  return device.platform === 'android' ? startAndroid(device.machine, device.serial, folder) : startSimulator(device.serial, folder);
}

async function startAndroid(machine: MachineId, serial: string, folder: string): Promise<RunRecorder> {
  const touches = (await adbShell(machine, serial, 'settings get system show_touches')).stdout.toString('utf8').trim();

  await adbShell(machine, serial, 'settings put system show_touches 1');

  const loop = [
    `rm -f ${Stop} /sdcard/fluxon-run-*.mp4;`,
    'i=0;',
    `while [ ! -e ${Stop} ]; do echo "PART $i"; screenrecord --time-limit 180 /sdcard/fluxon-run-$i.mp4; i=$((i+1)); done;`,
    'echo DONE',
  ].join(' ');
  const child = spawnOn(machine, adbPath(machine), ['-s', serial, 'shell', loop]);
  const starts = new Map<string, number>();
  const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));

  if (child.stdout) {
    onLines(child.stdout, (line) => {
      const index = /^PART (\d+)$/.exec(line.trim())?.[1];

      if (index !== undefined) {
        starts.set(index, Date.now());
      }
    });
  }

  return {
    async stop() {
      // The stop file first, so the loop doesn't start another part when this one ends.
      await adbShell(machine, serial, `touch ${Stop}; pkill -INT screenrecord`);
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
      // The file settles a moment after screenrecord exits (capture.ts).
      await new Promise((resolve) => setTimeout(resolve, 600));

      const parts: RecordingPart[] = [];

      for (const [index, startedAt] of [...starts.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))) {
        const file = `part-${index}.mp4`;
        const pulled = await runAdb(machine, serial, ['pull', Part(index), join(folder, file)], { timeoutMs: 180_000 });

        if (pulled.code === 0) {
          parts.push({ file, startedAt });
        }
      }

      await adbShell(machine, serial, `rm -f ${Stop} /sdcard/fluxon-run-*.mp4; settings put system show_touches ${touches === '1' ? '1' : '0'}`);

      return written(folder, { platform: 'android', parts });
    },
  };
}

async function startSimulator(udid: string, folder: string): Promise<RunRecorder> {
  const base = `/tmp/fluxon-run-${udid}`;
  // A sideways simulator's recording is saved turned, as it stood when the run began (capture.ts).
  const turn = await simulatorTurn(udid).catch(() => 0);
  // The Mac's time in ms as recording starts (perl ships with macOS; `date` has no milliseconds there).
  const started = await runShellOnMac(
    `rm -f ${base}.mp4; perl -MTime::HiRes=time -e 'printf "%d\\n", time*1000'; `
      + `nohup xcrun simctl io ${shellQuote(udid)} recordVideo --codec=h264 --force ${base}.mp4 >/dev/null 2>&1 & echo $! > ${base}.pid`,
  );
  const startedAt = Number(started.stdout.toString('utf8').trim().split(/\s+/)[0]);

  if (started.code !== 0 || !Number.isFinite(startedAt)) {
    throw new Error(started.stderr.trim() || 'Could not start recording the simulator');
  }

  return {
    async stop() {
      await runShellOnMac(`P=$(cat ${base}.pid) && kill -INT $P; for i in $(seq 1 40); do kill -0 $P 2>/dev/null || break; sleep 0.25; done`, { timeoutMs: 20_000 });

      const video = await runShellOnMac(`cat ${base}.mp4 && rm -f ${base}.mp4 ${base}.pid`, { timeoutMs: 180_000 });

      if (video.code !== 0 || video.stdout.length === 0) {
        return undefined;
      }

      writeFileSync(join(folder, 'part-0.mp4'), (turn ? rotateMp4(video.stdout, turn) : undefined) ?? video.stdout);

      return written(folder, { platform: 'ios', parts: [{ file: 'part-0.mp4', startedAt }] });
    },
  };
}

function written(folder: string, recording: Recording): Recording | undefined {
  if (recording.parts.length === 0) {
    return undefined;
  }

  writeFileSync(join(folder, RecordingFile), JSON.stringify(recording, null, 2));

  return recording;
}

/** Forgets a recording: a run asked to keep video only on failure, that passed. */
export function dropRecording(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
}
