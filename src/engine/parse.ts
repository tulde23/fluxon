/**
 * The output of adb, emulator and simctl, turned into data.
 *
 * Pure and dependency-free so it is tested on its own (`__tests__/parse.test.ts`)
 * against real captured output, which is where tools like these change between
 * versions without saying so.
 */
import type { DeviceKind, DeviceState } from '../shared/types.ts';

export interface AdbDevice {
  readonly serial: string;
  readonly state: DeviceState;
  readonly kind: DeviceKind;
  readonly model?: string;
  readonly product?: string;
}

/**
 * `adb devices -l`.
 *
 * The kind comes from the serial, never the model: `emulator-NNNN` is an emulator and
 * anything else is hardware (a USB serial, or `ip:port` for wireless debugging). The
 * model string is exactly what collided in issue #75, so it is display-only here.
 */
export function parseAdbDevices(stdout: string): AdbDevice[] {
  const devices: AdbDevice[] = [];

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();

    if (line.length === 0 || line.startsWith('List of devices') || line.startsWith('*')) {
      continue;
    }

    const [serial, adbState, ...rest] = line.split(/\s+/);

    if (!serial || !adbState) {
      continue;
    }

    const props = Object.fromEntries(
      rest.filter((part) => part.includes(':')).map((part) => {
        const at = part.indexOf(':');

        return [part.slice(0, at), part.slice(at + 1)];
      }),
    );

    devices.push({
      serial,
      state: adbState === 'device' ? 'running' : adbState === 'unauthorized' ? 'unauthorized' : 'offline',
      kind: serial.startsWith('emulator-') ? 'emulator' : 'physical',
      model: props['model']?.replace(/_/g, ' '),
      product: props['product'],
    });
  }

  return devices;
}

/** `emulator -list-avds`: one name a line, with the odd INFO line mixed in. */
export function parseAvdList(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(INFO|WARNING|ERROR)\b/.test(line));
}

/** `adb -s emulator-5554 emu avd name`: the name, then a line saying OK. */
export function parseAvdName(stdout: string): string | undefined {
  const first = stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);

  return first && first !== 'OK' ? first : undefined;
}

export interface Simulator {
  readonly udid: string;
  readonly name: string;
  readonly state: DeviceState;
  readonly os: string;
}

/**
 * `xcrun simctl list devices available -j`.
 *
 * The runtime is a key like `com.apple.CoreSimulator.SimRuntime.iOS-26-5`, turned into
 * "iOS 26.5". Watch and TV simulators are listed too; the window shows the OS so they
 * can be told apart.
 */
export function parseSimctlDevices(json: string): Simulator[] {
  const parsed = JSON.parse(json) as {
    devices?: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean }[]>;
  };

  return Object.entries(parsed.devices ?? {}).flatMap(([runtime, list]) => {
    const match = /SimRuntime\.([A-Za-z]+)-(\d+)-(\d+)/.exec(runtime);
    const os = match ? `${match[1]} ${match[2]}.${match[3]}` : runtime;

    return list
      .filter((sim) => sim.isAvailable !== false)
      .map((sim) => ({
        udid: sim.udid,
        name: sim.name,
        os,
        state: sim.state === 'Booted' ? 'running' : sim.state === 'Booting' ? 'booting' : 'shutdown',
      }));
  });
}

/** A simulator UDID, which is the only form a remote command will interpolate. */
export function isUdid(value: string): boolean {
  return /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(value);
}

const PngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Whether bytes are a PNG. A tool that fails often exits 0 and prints its complaint to
 * stdout, so the signature is the real success check rather than the exit code.
 */
export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > PngSignature.length && PngSignature.every((byte, index) => bytes[index] === byte);
}

/** An adb serial or AVD name: letters, digits and the few punctuation marks they use. */
export function isSafeName(value: string): boolean {
  return /^[A-Za-z0-9._:-]{1,120}$/.test(value);
}

/** `pm list packages -U app.stayorbit`: `package:app.stayorbit uid:10229`. */
export function parsePackageUid(stdout: string, pkg: string): number | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^package:(\S+)\s+uid:(\d+)/.exec(line.trim());

    if (match && match[1] === pkg) {
      return Number(match[2]);
    }
  }

  return undefined;
}

export interface InstalledApp {
  readonly version?: string;
  readonly build?: string;
  readonly updated?: string;
}

/** `dumpsys package <pkg>`: the first versionName, versionCode and lastUpdateTime. */
export function parsePackageInfo(stdout: string): InstalledApp | undefined {
  const version = /versionName=(\S+)/.exec(stdout)?.[1];
  const build = /versionCode=(\d+)/.exec(stdout)?.[1];
  const updated = /lastUpdateTime=([\d-]+ [\d:]+)/.exec(stdout)?.[1];

  return version || build ? { version, build, updated } : undefined;
}

export interface ExitRecord {
  readonly timestamp: string;
  readonly pid?: number;
  readonly process?: string;

  /** Android's own label, as it prints it: `LOW MEMORY`, `USER REQUESTED`, `CRASH`. */
  readonly reason: string;
  readonly subreason?: string;
  readonly importance?: number;
  readonly rss?: string;
  readonly pss?: string;
  readonly description?: string;
}

/**
 * `dumpsys activity exit-info <pkg>`: why each recent process of the app ended.
 *
 * This is how the overnight gaps of 2026-09-25 were explained (CLAUDE.md, "Except
 * after a memory kill"): two SIGKILLs at 285–400 MB. The reason is kept as Android
 * labels it rather than mapped to an enum, because the list grows between releases
 * and an unknown label is still worth showing verbatim.
 */
export function parseExitInfo(stdout: string): ExitRecord[] {
  const blocks = stdout.split(/ApplicationExitInfo #\d+:/).slice(1);

  return blocks.map((block) => {
    const field = (name: string) => new RegExp(String.raw`\b${name}=(\S+)`).exec(block)?.[1];
    const reason = /\breason=\d+ \(([^)]*)\)/.exec(block)?.[1] ?? 'UNKNOWN';
    const subreason = /\bsubreason=\d+ \(([^)]*)\)/.exec(block)?.[1];
    const description = /\bdescription=(.*)/.exec(block)?.[1]?.trim();
    const pid = field('pid');
    const importance = field('importance');
    const pss = field('pss');
    const rss = field('rss');

    return {
      timestamp: /\btimestamp=([\d-]+ [\d:.]+)/.exec(block)?.[1] ?? '',
      pid: pid ? Number(pid) : undefined,
      process: field('process'),
      reason,
      subreason: subreason && subreason !== 'UNKNOWN' ? subreason : undefined,
      importance: importance ? Number(importance) : undefined,
      pss: pss && pss !== '0.00' ? pss : undefined,
      rss: rss && rss !== '0.00' ? rss : undefined,
      description: description && description !== 'null' ? description : undefined,
    };
  });
}

export interface MdnsService {
  /** adb's instance name: `adb-<serial>-<suffix>`. */
  readonly name: string;

  /** The serial inside the name, which is how a pairing and a connect service match. */
  readonly serial?: string;

  /**
   * `connect`: a device with wireless debugging on, reachable once paired. `pairing`:
   * a device showing its "Pair new device" screen, whose code pairs it.
   */
  readonly kind: 'connect' | 'pairing';
  readonly address: string;
}

/**
 * `adb mdns services`: one tab-separated line per service. Only the two adb services
 * matter; anything else a network advertises is dropped.
 */
export function parseMdnsServices(stdout: string): MdnsService[] {
  const services: MdnsService[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const [name, type, address] = line.trim().split(/\s+/);
    const kind = type === '_adb-tls-connect._tcp' ? 'connect' : type === '_adb-tls-pairing._tcp' ? 'pairing' : undefined;

    if (!name || !kind || !address || !/^[\d.]+:\d+$/.test(address)) {
      continue;
    }

    services.push({ name, kind, address, serial: /^adb-([A-Za-z0-9]+)-/.exec(name)?.[1] });
  }

  return services;
}

/** `getprop ro.build.characteristics`: `nosdcard,watch` on Wear OS. */
export const isWatchCharacteristics = (stdout: string) => stdout.split(',').map((part) => part.trim()).includes('watch');
