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
import { type AdbDevice, isPng, isSafeName, parseAdbDevices, parseAvdList, parseAvdName } from './parse.ts';
import { localAdb, localEmulator } from './sdk.ts';

const adb = (machine: MachineId) => (machine === 'local' ? localAdb() : 'adb');
const emulator = (machine: MachineId) => (machine === 'local' ? localEmulator() : 'emulator');

export interface RunningAndroid extends AdbDevice {
  /** For an emulator, the AVD it was started from. */
  readonly avd?: string;
}

export async function listAndroid(machine: MachineId): Promise<RunningAndroid[]> {
  const result = await runOn(machine, adb(machine), ['devices', '-l'], { timeoutMs: 15_000 });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'adb devices failed');
  }

  const devices = parseAdbDevices(text(result));

  // An emulator's AVD name is what matches it to the list of AVDs, so a running one
  // is shown once, as itself, rather than again as something that could be booted.
  return Promise.all(
    devices.map(async (device) => {
      if (device.kind !== 'emulator' || device.state !== 'running') {
        return device;
      }

      const name = await runOn(machine, adb(machine), ['-s', device.serial, 'emu', 'avd', 'name'], {
        timeoutMs: 10_000,
      });

      return { ...device, avd: parseAvdName(text(name)) };
    }),
  );
}

export async function listAvds(machine: MachineId): Promise<string[]> {
  const result = await runOn(machine, emulator(machine), ['-list-avds'], { timeoutMs: 15_000 });

  return result.code === 0 ? parseAvdList(text(result)) : [];
}

/**
 * Starts an AVD and waits until Android says it has booted, returning its serial.
 *
 * The emulator process is left running on its own: it is the device, and it should
 * outlive this app. "Booted" is `sys.boot_completed`, not adb seeing the serial, which
 * happens long before anything can be installed on it.
 */
export async function bootAvd(machine: MachineId, avd: string, timeoutMs = 240_000): Promise<string> {
  if (!isSafeName(avd)) {
    throw new Error(`Not an AVD name: ${avd}`);
  }

  if (machine === 'local') {
    spawn(localEmulator(), ['-avd', avd, '-no-snapshot-save'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } else {
    await runShellOnMac(
      `nohup emulator -avd ${shellQuote(avd)} -no-snapshot-save >/tmp/orb-insights-emulator.log 2>&1 &`,
    );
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
