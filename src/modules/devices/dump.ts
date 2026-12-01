/**
 * Everything worth keeping from an Android device, in one folder, at one moment.
 *
 * The phone's log buffers are small enough to wrap in minutes (a Pixel's main log held
 * two, a Pixel Watch's about one, on 2026-10-14), so the state that explains a quiet
 * night is gone unless somebody saves it while it is still there. Doing that by hand
 * was nine adb commands per device, which is what this replaces.
 *
 * What is saved holds coordinates: `dumpsys location` and Play services' dump carry
 * the device's last fixes. It stays on this PC, in the folder the caller names, and
 * nothing here uploads it anywhere.
 *
 * Every part is read separately and one that fails is recorded in the manifest, not
 * thrown: a watch whose Play services dump times out still has a logcat worth reading.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { adbShell } from '../../engine/android.ts';
import { shellQuote, text } from '../../engine/exec.ts';
import { type InstalledApp, parsePackageInfo } from '../../engine/parse.ts';
import type { Device } from '../../shared/types.ts';
import type { DumpResult } from './api.ts';
import { markSaved } from './capture.ts';
import { appOn } from './projectApps.ts';

export interface DumpPart {
  /** The file it is saved as, inside the capture's folder. */
  readonly file: string;

  /** One line for the device's own shell. Constants only; nothing here comes from input. */
  readonly line: string;
  readonly timeoutMs: number;
}

/** What is saved for an app (its package), in the order a reader usually wants it. */
export const dumpParts = (appId: string): readonly DumpPart[] => {
  const app = shellQuote(appId);

  return [
  { file: 'logcat.txt', line: 'logcat -d -v threadtime -b all', timeoutMs: 120_000 },
  { file: 'logcat-buffers.txt', line: 'logcat -g', timeoutMs: 15_000 },
  { file: 'exit-info.txt', line: `dumpsys activity exit-info ${app}`, timeoutMs: 30_000 },
  { file: 'services.txt', line: `dumpsys activity services ${app}`, timeoutMs: 30_000 },
  { file: 'deviceidle.txt', line: 'dumpsys deviceidle', timeoutMs: 30_000 },
  { file: 'location.txt', line: 'dumpsys location', timeoutMs: 60_000 },

  // Play services' own record of who asked for location, at what accuracy and when: the
  // framework's dump shows only that Play services asked.
  {
    file: 'gms-location.txt',
    line: 'dumpsys activity service com.google.android.gms/com.google.android.location.internal.GoogleLocationManagerService',
    timeoutMs: 60_000,
  },
  { file: 'package.txt', line: `dumpsys package ${app}`, timeoutMs: 30_000 },

  // The device's own clock and uptime, because every timestamp above is the device's.
  { file: 'clock.txt', line: 'date; date +%s; cat /proc/uptime', timeoutMs: 15_000 },
  ];
};

export const ManifestFile = 'manifest.json';

/**
 * `<device>/<local date and time>`: one folder per device, sorted by when, so a morning's
 * phone and watch captures sit side by side by name. Local time, because the device's
 * own logs are in local time and this is what gets compared against them.
 */
export function dumpFolderName(device: Pick<Device, 'name' | 'hardwareSerial' | 'address'>, at: Date): string {
  // Dots are kept for "192.168.68.55", never two together, so no name can be `..`.
  const who = (device.name || device.hardwareSerial || device.address || 'device')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .slice(0, 60);
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp =
    `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}_`
    + `${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;

  return join(who, stamp);
}

export interface DumpPartResult {
  readonly file: string;
  readonly ok: boolean;
  readonly bytes: number;

  /** Why it failed, verbatim from adb, when it did. */
  readonly error?: string;
}

export interface DumpManifest {
  readonly deviceId: string;
  readonly name: string;
  readonly kind: Device['kind'];
  readonly formFactor: Device['formFactor'];
  readonly hardwareSerial?: string;
  readonly os?: string;
  readonly app: InstalledApp | null;
  readonly capturedAt: string;
  readonly parts: readonly DumpPartResult[];
  readonly failed: readonly string[];
}

export function dumpManifest(device: Device, capturedAt: Date, parts: readonly DumpPartResult[], packageText: string): DumpManifest {
  return {
    deviceId: device.id,
    name: device.name,
    kind: device.kind,
    formFactor: device.formFactor,
    hardwareSerial: device.hardwareSerial,
    os: device.os,
    app: parsePackageInfo(packageText) ?? null,
    capturedAt: capturedAt.toISOString(),
    parts,
    failed: parts.filter((part) => !part.ok).map((part) => part.file),
  };
}

/** Reads every part from the device and writes them, with the manifest, under `root`. */
export async function dumpDevice(root: string, device: Device): Promise<DumpResult> {
  const capturedAt = new Date();
  const folder = join(root, dumpFolderName(device, capturedAt));
  const serial = device.address ?? '';

  mkdirSync(folder, { recursive: true });

  let packageText = '';
  const parts = await Promise.all(
    dumpParts(appOn(device).id).map(async (part): Promise<DumpPartResult> => {
      try {
        const result = await adbShell(device.machine, serial, part.line, { timeoutMs: part.timeoutMs });

        // Whatever arrived is kept even when the command failed: half a logcat is
        // still most of one.
        writeFileSync(join(folder, part.file), result.stdout);

        if (part.file === 'package.txt') {
          packageText = text(result);
        }

        return result.code === 0
          ? { file: part.file, ok: true, bytes: result.stdout.length }
          : { file: part.file, ok: false, bytes: result.stdout.length, error: result.stderr.trim() || `exit ${result.code}` };
      } catch (error) {
        return { file: part.file, ok: false, bytes: 0, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );

  const manifest = dumpManifest(device, capturedAt, parts, packageText);
  const file = join(folder, ManifestFile);

  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  markSaved(file);

  return { folder, file, failed: manifest.failed };
}
