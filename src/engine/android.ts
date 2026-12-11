/**
 * Android emulators and phones, on either machine, always addressed by adb serial.
 *
 * CLAUDE.md, "Android releases": address a device by its serial, never its name. Two
 * rows of `adb devices -l` can carry one name, and `ANDROID_SERIAL` does not override
 * Expo's own picker. Everything here takes and returns serials; names are for reading.
 */
import { spawn } from 'node:child_process';

import type { MachineId } from '../shared/types.ts';
import { run, runOn, runShellOnMac, shellQuote, text } from './exec.ts';
import {
  type AdbDevice,
  isPng,
  isSafeName,
  isWatchCharacteristics,
  type MdnsService,
  parseAdbDevices,
  parseAvdList,
  parseAvdName,
  parseMdnsServices,
} from './parse.ts';
import { localAdb, localEmulator } from './sdk.ts';

const adb = (machine: MachineId) => (machine === 'local' ? localAdb() : 'adb');

/*
 * adb's built-in network discovery, so a watch with wireless debugging on can be found
 * rather than typed in. On Windows adb ships without a working mDNS daemon ("mdns
 * daemon unavailable") and this switch turns its own on. It only takes effect in an
 * adb server started with it set, so it is set for every adb this process runs, and a
 * server started elsewhere without it is what "Restart adb" is for.
 */
process.env['ADB_MDNS_OPENSCREEN'] ??= '1';
const emulator = (machine: MachineId) => (machine === 'local' ? localEmulator() : 'emulator');

export interface RunningAndroid extends AdbDevice {
  /** For an emulator, the AVD it was started from. */
  readonly avd?: string;

  /** From the device itself, so a physical watch is known as one whatever its name. */
  readonly watch?: boolean;

  /**
   * The device's own serial number, which is what says two adb transports are one
   * device: a paired watch is reached both by the `ip:port` it was connected with and
   * by the name discovery connects it under.
   */
  readonly hardwareSerial?: string;
}

export async function listAndroid(machine: MachineId): Promise<RunningAndroid[]> {
  const result = await runOn(machine, adb(machine), ['devices', '-l'], { timeoutMs: 15_000 });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'adb devices failed');
  }

  const devices = parseAdbDevices(text(result));

  // An emulator's AVD name is what matches it to the list of AVDs, so a running one
  // is shown once, as itself, rather than again as something that could be booted.
  // Every running device is also asked whether it is a watch: its own answer is the one
  // that holds whatever the device happens to be called.
  return Promise.all(
    devices.map(async (device) => {
      if (device.state !== 'running') {
        return device;
      }

      const [name, props] = await Promise.all([
        device.kind === 'emulator'
          ? runOn(machine, adb(machine), ['-s', device.serial, 'emu', 'avd', 'name'], { timeoutMs: 10_000 })
          : undefined,
        runOn(machine, adb(machine), ['-s', device.serial, 'shell', 'getprop ro.build.characteristics; getprop ro.serialno'], {
          timeoutMs: 10_000,
        }),
      ]);
      const [characteristics = '', hardwareSerial] = text(props).split(/\r?\n/).map((line) => line.trim());

      return {
        ...device,
        avd: name ? parseAvdName(text(name)) : undefined,
        // Unknown rather than "not a watch" when getprop did not answer, which over a
        // watch's Wi-Fi is a timeout: the names then decide (devices/fit.ts), where a
        // `false` here offered a Pixel Watch the phone's builds.
        watch: props.code === 0 && characteristics ? isWatchCharacteristics(characteristics) : undefined,
        hardwareSerial: hardwareSerial || undefined,
      };
    }),
  );
}

export async function listAvds(machine: MachineId): Promise<string[]> {
  const result = await runOn(machine, emulator(machine), ['-list-avds'], { timeoutMs: 15_000 });

  return result.code === 0 ? parseAvdList(text(result)) : [];
}

/**
 * The emulator's arguments. A wipe (2026-12-11) is `-wipe-data`, back to the AVD's factory
 * state, and `-no-snapshot-load`, a cold boot: the Quick Boot snapshot holds the old data.
 * Never `-no-snapshot`, which would stop later boots saving one too.
 */
export function emulatorArgs(avd: string, wipe: boolean): string[] {
  return ['-avd', avd, ...(wipe ? ['-wipe-data', '-no-snapshot-load'] : []), '-no-snapshot-save'];
}

/**
 * Starts an AVD and waits until Android says it has booted, returning its serial.
 *
 * The emulator process is left running on its own: it is the device, and it should
 * outlive this app. "Booted" is `sys.boot_completed`, not adb seeing the serial, which
 * happens long before anything can be installed on it.
 */
export async function bootAvd(machine: MachineId, avd: string, timeoutMs = 240_000, options: { readonly wipe?: boolean } = {}): Promise<string> {
  if (!isSafeName(avd)) {
    throw new Error(`Not an AVD name: ${avd}`);
  }

  const args = emulatorArgs(avd, options.wipe === true);

  if (machine === 'local') {
    spawn(localEmulator(), args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } else {
    await runShellOnMac(`nohup emulator ${args.map(shellQuote).join(' ')} >/tmp/fluxon-emulator.log 2>&1 &`);
  }

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const running = await listAndroid(machine).catch(() => []);
    const mine = running.find((device) => device.kind === 'emulator' && device.avd === avd);

    if (mine && (await bootCompleted(machine, mine.serial))) {
      return mine.serial;
    }

    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }

  throw new Error(`${avd} did not finish booting within ${Math.round(timeoutMs / 1000)} s`);
}

async function bootCompleted(machine: MachineId, serial: string): Promise<boolean> {
  const result = await runOn(machine, adb(machine), ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], {
    timeoutMs: 10_000,
  });

  return text(result).trim() === '1';
}

/** A PNG of the screen, straight from `screencap`, over ssh when on the Mac. */
export async function androidScreenshot(machine: MachineId, serial: string): Promise<Buffer> {
  if (!isSafeName(serial)) {
    throw new Error(`Not an adb serial: ${serial}`);
  }

  const result = await runOn(machine, adb(machine), ['-s', serial, 'exec-out', 'screencap', '-p'], {
    timeoutMs: 20_000,
  });

  if (result.code !== 0 || !isPng(result.stdout)) {
    throw new Error(result.stderr.trim() || 'screencap returned no image');
  }

  return result.stdout;
}

/** For the doctor: the adb version line, or null when adb is not there. */
export async function adbVersion(machine: MachineId): Promise<string | null> {
  const result = machine === 'local' ? await run(localAdb(), ['version']) : await runOn(machine, 'adb', ['version']);
  const first = text(result).split(/\r?\n/)[0]?.trim();

  return result.code === 0 && first ? first.replace(/^Android Debug Bridge version\s*/, '') : null;
}

/** `adb -s <serial> …` on the machine the device is attached to. */
export function runAdb(machine: MachineId, serial: string, args: readonly string[], options: { timeoutMs?: number } = {}) {
  if (!isSafeName(serial)) {
    throw new Error(`Not an adb serial: ${serial}`);
  }

  return runOn(machine, adb(machine), ['-s', serial, ...args], options);
}

/**
 * A command in the device's own shell.
 *
 * `adb shell` joins its arguments into one string and hands it to `sh` on the device,
 * so quoting on this side protects nothing there: a URL holding `;` would run what
 * follows. `line` is therefore built by the caller with `shellQuote` around every
 * value, and passed as a single argument. On the Mac that one argument is quoted again
 * by `runOn` for the Mac's shell, which is the second layer and not a substitute for
 * this one.
 */
export function adbShell(machine: MachineId, serial: string, line: string, options: { timeoutMs?: number } = {}) {
  return runAdb(machine, serial, ['shell', line], options);
}

export { adb as adbPath };

/** Whether this PC's adb server can discover devices on the network. */
export async function discoveryAvailable(): Promise<boolean> {
  const result = await run(localAdb(), ['mdns', 'check'], { timeoutMs: 10_000 });

  return result.code === 0 && /mdns daemon version/i.test(text(result));
}

/** Devices advertising wireless debugging on this PC's network. */
export async function discover(): Promise<MdnsService[]> {
  return parseMdnsServices(text(await run(localAdb(), ['mdns', 'services'], { timeoutMs: 10_000 })));
}

/**
 * Restarts this PC's adb server with discovery on. Every device drops and comes back;
 * an emulator and a USB phone reconnect on their own, a wireless one reconnects when
 * adb rediscovers it.
 */
export async function restartAdb(): Promise<void> {
  await run(localAdb(), ['kill-server'], { timeoutMs: 15_000 });

  const started = await run(localAdb(), ['start-server'], { timeoutMs: 30_000 });

  if (started.code !== 0) {
    throw new Error(started.stderr.trim() || 'adb did not start');
  }
}

const isAddress = (value: string) => /^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(value);

/**
 * Pairs with a device showing its "Pair new device" screen: the pairing port from that
 * screen and its six-digit code. Once per device per PC; after it, connecting needs no
 * code. adb answers on stdout and exits 0 either way, so the text is the answer.
 */
export async function pair(address: string, code: string): Promise<void> {
  if (!isAddress(address) || !/^\d{6}$/.test(code)) {
    throw new Error('Pairing needs the address shown under Pair new device and its six-digit code');
  }

  const result = await run(localAdb(), ['pair', address, code], { timeoutMs: 30_000 });

  if (!/Successfully paired/i.test(text(result))) {
    throw new Error(text(result).trim() || result.stderr.trim() || 'Pairing failed');
  }
}

/**
 * Connects to a paired device. Refused unless paired first, which adb reports as a
 * bare "failed to connect", the same words as a device that is off; the caller says
 * which it probably is.
 */
export async function connect(address: string): Promise<void> {
  if (!isAddress(address)) {
    throw new Error('Not an ip:port');
  }

  const result = await run(localAdb(), ['connect', address], { timeoutMs: 20_000 });

  if (!/connected to/i.test(text(result)) || /cannot|failed|refused/i.test(text(result))) {
    throw new Error(text(result).trim() || 'Could not connect');
  }
}

export async function disconnect(serial: string): Promise<void> {
  if (!isSafeName(serial)) {
    throw new Error(`Not an adb serial: ${serial}`);
  }

  await run(localAdb(), ['disconnect', serial], { timeoutMs: 15_000 });
}
