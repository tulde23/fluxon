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

/** A physical iPhone or iPad, as `devicectl` sees it from the Mac. */
export interface PhysicalIos {
  /** CoreDevice's identifier (a UUID, like a simulator's), which every devicectl command takes. */
  readonly identifier: string;
  readonly name: string;

  /** "iPhone 16", "iPad Pro (12.9-inch) (6th generation)". */
  readonly model?: string;
  readonly os?: string;
  readonly state: DeviceState;
}

/**
 * `xcrun devicectl list devices --json-output -` (2026-12-22): the Mac's paired iPhones and
 * iPads. devicectl lists simulators too, and those come from simctl, so only `fidelity`
 * (formerly `reality`) `physical` is kept, and only phones and tablets: a watch is reached
 * through its phone. Reads the `properties` dictionary first and the deprecated
 * `deviceProperties`/`connectionProperties` after, since devicectl says it will drop those.
 *
 * Reachable means devicectl can find it now: a transport (`localNetwork`, `wired`) and a state
 * other than `unavailable`. **`disconnected` is reachable**: it means no tunnel is open at the
 * moment, and devicectl opens one on the next command (checked 2026-12-22: a phone on the Wi-Fi
 * showed connected while in use, disconnected a few minutes later). Reachable with Developer
 * Mode on is `running`; without it, `unauthorized`, since nothing can be installed or started
 * on it; not reachable is `offline`.
 */
export function parseDevicectlDevices(json: string): PhysicalIos[] {
  type Raw = {
    identifier?: string;
    properties?: {
      connection?: { state?: string; pairingState?: string; transportType?: string };
      hardware?: { fidelity?: string; reality?: string; productFamily?: string; deviceType?: string; marketingName?: string };
      software?: { osVersionNumber?: string; osVersion?: { stringValue?: string } };
    };
    deviceProperties?: { name?: string; osVersionNumber?: string; developerModeStatus?: string };
    connectionProperties?: { tunnelState?: string; pairingState?: string; transportType?: string };
  };
  const parsed = JSON.parse(json) as { result?: { devices?: Raw[] } };

  return (parsed.result?.devices ?? []).flatMap((raw): PhysicalIos[] => {
    const hardware = raw.properties?.hardware;
    const fidelity = hardware?.fidelity ?? hardware?.reality;
    const family = hardware?.productFamily ?? hardware?.deviceType;

    if (!raw.identifier || !isUdid(raw.identifier) || fidelity !== 'physical' || (family !== 'iPhone' && family !== 'iPad')) {
      return [];
    }

    const connection = raw.properties?.connection?.state ?? raw.connectionProperties?.tunnelState;
    const paired = (raw.properties?.connection?.pairingState ?? raw.connectionProperties?.pairingState) === 'paired';
    const developer = raw.deviceProperties?.developerModeStatus;
    const version = raw.deviceProperties?.osVersionNumber ?? raw.properties?.software?.osVersionNumber;
    const transport = raw.properties?.connection?.transportType ?? raw.connectionProperties?.transportType;
    const reachable = transport !== undefined && connection !== undefined && connection !== 'unavailable';
    const state: DeviceState = !reachable ? 'offline' : !paired || developer === 'disabled' ? 'unauthorized' : 'running';

    return [
      {
        identifier: raw.identifier,
        name: raw.deviceProperties?.name ?? hardware?.marketingName ?? family,
        model: hardware?.marketingName,
        os: version ? `iOS ${version}` : undefined,
        state,
      },
    ];
  });
}

/** The app's own process in `devicectl device info processes`: its bundle's executable, never an extension's. */
export function appProcessId(json: string, bundleUrl: string): number | undefined {
  const base = bundleUrl.endsWith('/') ? bundleUrl : `${bundleUrl}/`;
  const parsed = JSON.parse(json) as { result?: { runningProcesses?: { executable?: string; processIdentifier?: number }[] } };

  return parsed.result?.runningProcesses?.find(
    (process) => process.executable?.startsWith(base) === true && !process.executable.slice(base.length).includes('/') && Number.isInteger(process.processIdentifier),
  )?.processIdentifier;
}

/** The app on a physical device, from `devicectl device info apps --bundle-id`. */
export function parseDeviceApp(
  json: string,
  bundleId: string,
): { readonly version: string; readonly build?: string; readonly url: string; readonly developer: boolean } | undefined {
  const parsed = JSON.parse(json) as {
    result?: { apps?: { bundleIdentifier?: string; version?: string; bundleVersion?: string; url?: string; builtByDeveloper?: boolean }[] };
  };
  const app = parsed.result?.apps?.find((each) => each.bundleIdentifier === bundleId);

  return app?.version && app.url ? { version: app.version, build: app.bundleVersion, url: app.url, developer: app.builtByDeveloper === true } : undefined;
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

/**
 * Where the installed copy came from. Identifiers, not text: the window words each.
 *
 * Asked because "which Orbit is this" was answered by a version and a build number
 * alone, and the same number can be a Play download or a sideloaded debug build signed
 * with another key, which pair with nothing (2026-10-14: a Play phone, a sideloaded
 * watch). On a physical iPhone (2026-12-22), devicectl says only whether a developer built it
 * (`builtByDeveloper`): `developer` for Xcode or Fluxon, `store` for the App Store or TestFlight.
 */
export type InstallSource = 'play' | 'adbDebug' | 'adbRelease' | 'other' | 'simulator' | 'developer' | 'store' | 'unknown';

export interface InstalledApp {
  readonly version?: string;
  readonly build?: string;
  readonly updated?: string;
  readonly source?: InstallSource;

  /** The installing package when it is neither Play nor adb, so the window can name it. */
  readonly installer?: string;
}

/** Play's store, and the shell `adb install` runs as. */
const PlayStore = 'com.android.vending';
const AdbShell = 'com.android.shell';

/**
 * `dumpsys package <pkg>`: the first versionName, versionCode and lastUpdateTime, and
 * the source from the installer fields. Play answers as `installerPackageName`; `adb
 * install` leaves that null and names the shell as `initiatingPackageName`, and a debug
 * build carries `DEBUGGABLE` in its flags.
 */
export function parsePackageInfo(stdout: string): InstalledApp | undefined {
  const version = /versionName=(\S+)/.exec(stdout)?.[1];
  const build = /versionCode=(\d+)/.exec(stdout)?.[1];
  const updated = /lastUpdateTime=([\d-]+ [\d:]+)/.exec(stdout)?.[1];

  if (!version && !build) {
    return undefined;
  }

  const installer = /installerPackageName=(\S+)/.exec(stdout)?.[1];
  const initiator = /initiatingPackageName=(\S+)/.exec(stdout)?.[1];
  const debuggable = /pkgFlags=\[[^\]]*\bDEBUGGABLE\b/.test(stdout);
  const named = (value: string | undefined) => (value && value !== 'null' ? value : undefined);
  const by = named(installer) ?? named(initiator);
  const source: InstallSource =
    by === undefined
      ? 'unknown'
      : by === PlayStore
        ? 'play'
        : by === AdbShell
          ? debuggable
            ? 'adbDebug'
            : 'adbRelease'
          : 'other';

  return { version, build, updated, source, installer: source === 'other' ? by : undefined };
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

export interface LogBuffer {
  /** `main`, `system`, `crash`, `kernel`: whichever `logcat -g` reports. */
  readonly name: string;
  readonly sizeBytes: number;
  readonly consumedBytes: number;
}

const Units: Record<string, number> = { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };

/** "256 KiB", "16 MiB", "61Kb", "0 B": logd's two spellings, by Android version. */
function bytes(amount: string, unit: string): number {
  return Math.round(Number(amount) * (Units[unit.charAt(0).toLowerCase()] ?? 1));
}

/**
 * `logcat -g`, one line per buffer:
 * `main: ring buffer is 64 KiB (61 KiB consumed, 154 KiB readable), max entry is …`.
 * Older Android writes `256Kb (227Kb consumed)`. A line in neither shape is skipped
 * rather than guessed at.
 */
export function parseLogBuffers(stdout: string): LogBuffer[] {
  const buffers: LogBuffer[] = [];
  const amount = String.raw`([\d.]+)\s*([KMG]i?B|[KMG]b|B|b)`;
  const pattern = new RegExp(String.raw`^(\w+): ring buffer is ${amount} \(${amount} consumed`);

  for (const raw of stdout.split(/\r?\n/)) {
    const match = pattern.exec(raw.trim());

    if (match) {
      buffers.push({
        name: match[1] ?? '',
        sizeBytes: bytes(match[2] ?? '0', match[3] ?? 'B'),
        consumedBytes: bytes(match[4] ?? '0', match[5] ?? 'B'),
      });
    }
  }

  return buffers;
}

/** A logd size property: bytes, or a number with K or M, as `logcat -G` takes them. */
export function parseLogSize(value: string): number | undefined {
  const match = /^(\d+)([KM]?)$/i.exec(value.trim());

  if (!match) {
    return undefined;
  }

  return Number(match[1]) * ({ '': 1, k: 1024, m: 1024 ** 2 } as Record<string, number>)[(match[2] ?? '').toLowerCase()]!;
}

/**
 * The size logd starts with, which is what Reset goes back to: `persist.logd.size`,
 * then `ro.logd.size`, then 64 KiB on a low-RAM device and 256 KiB on any other
 * (logd's own order). Per-buffer properties (`ro.logd.size.main`) are not consulted:
 * no device here sets one, and `logcat -G` sets every buffer to one size anyway.
 */
export function defaultLogBufferBytes(props: { persist: string; ro: string; lowRam: string }): number {
  return parseLogSize(props.persist) ?? parseLogSize(props.ro) ?? (props.lowRam.trim() === 'true' ? 64 * 1024 : 256 * 1024);
}

/**
 * The time of the oldest line in `logcat -v epoch` output, in milliseconds: how far
 * back a buffer actually reaches, which its "consumed" figure does not say (logd
 * counts that in chunks of a quarter of the buffer, so it jumps rather than grows).
 */
/**
 * Which way an Android screen is turned, in quarter turns from its natural way up (0 to 3),
 * from `dumpsys input` or `dumpsys window displays` (2026-12-15). Android has printed it as
 * `SurfaceOrientation: 1` (input, to 11), `orientation=1` on the display's viewport (input,
 * 12 on), `mCurrentRotation=ROTATION_90` or `=1`, and `mRotation=1` (window). Undefined when
 * none is there.
 */
export function parseRotation(stdout: string): 0 | 1 | 2 | 3 | undefined {
  const found =
    /SurfaceOrientation:\s*([0-3])\b/.exec(stdout) ??
    /Viewport[^\n]*\borientation=([0-3])\b/.exec(stdout) ??
    /mCurrentRotation=(?:ROTATION_)?(0|90|180|270|[0-3])\b/.exec(stdout) ??
    /\bmRotation=(?:ROTATION_)?(0|90|180|270|[0-3])\b/.exec(stdout);

  if (!found) {
    return undefined;
  }

  const value = Number(found[1]);

  return (value >= 90 ? value / 90 : value) as 0 | 1 | 2 | 3;
}

/**
 * A simulator's turn, in quarter turns clockwise (0 to 3), from Simulator's saved
 * `DevicePreferences` (`defaults read com.apple.iphonesimulator DevicePreferences`): its
 * window's `SimulatorWindowRotationAngle` is counter-clockwise (LandscapeRight is -90). The
 * simulator's screenshot never turns (checked 2026-12-15: an iPad in LandscapeRight still
 * gave 2064 x 2752, sideways), so this is also how far the window turns the picture. 0 when
 * Simulator has nothing saved for it.
 */
export function parseSimulatorTurn(stdout: string, udid: string): 0 | 1 | 2 | 3 {
  const at = stdout.toUpperCase().indexOf(udid.toUpperCase());

  if (at < 0) {
    return 0;
  }

  const end = stdout.indexOf('};', at);
  const block = stdout.slice(at, end < 0 ? undefined : end);
  const angle = /SimulatorWindowRotationAngle\s*=\s*"?(-?\d+(?:\.\d+)?)"?/.exec(block);

  if (!angle) {
    return 0;
  }

  const quarters = Math.round(-Number(angle[1]) / 90);

  return ((((quarters % 4) + 4) % 4) as 0 | 1 | 2 | 3);
}

export function parseOldestEpoch(stdout: string): number | undefined {
  for (const raw of stdout.split(/\r?\n/)) {
    const match = /^\s*(\d+)\.(\d{3})\s/.exec(raw);

    if (match) {
      return Number(match[1]) * 1000 + Number(match[2]);
    }
  }

  return undefined;
}

/** One host an app claims, and what Android's verifier decided about it. */
export interface AppLinkState {
  readonly host: string;

  /** `verified`, `none`, `approved`, … or a number from 1024 up, which is the verifier's own. */
  readonly state: string;
  readonly verified: boolean;
}

/**
 * `pm get-app-links <pkg>`: the hosts under "Domain verification state". The
 * signatures above them are left where they are: nothing here needs them.
 *
 * Only `verified` (and `approved`, a person's choice in Settings) opens the app; the
 * codes from 1024 up are what Google's verifier records when the site's
 * `assetlinks.json` does not list the installed copy's key (2026-10-14, a Play phone).
 */
export function parseAppLinks(stdout: string): AppLinkState[] {
  const states: AppLinkState[] = [];
  let inside = false;

  for (const line of stdout.split(/\r?\n/)) {
    if (/Domain verification state:/.test(line)) {
      inside = true;
    } else if (inside) {
      const match = /^\s+([a-z0-9.-]+\.[a-z]{2,}):\s*(\S+)\s*$/i.exec(line);

      if (!match) {
        inside = /^\s{6,}/.test(line);
        continue;
      }

      const state = match[2]!;

      states.push({ host: match[1]!, state, verified: state === 'verified' || state === 'approved' });
    }
  }

  return states;
}
