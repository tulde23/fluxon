/**
 * One list of every device on both machines, and the actions on it, by device id.
 *
 * The id is the only thing the window sends back, and it is parsed and validated here
 * before anything is run: `local:serial:emulator-5554`, `local:avd:Pixel_10_Pro`,
 * `mac:serial:…`, `mac:avd:…`, `mac:sim:<udid>`, and a physical iPhone or iPad on the Mac,
 * `mac:phone:<CoreDevice identifier>`.
 */
import { androidScreenshot, bootAvd, listAndroid, listAvds, type RunningAndroid } from '../../engine/android.ts';
import { runOn } from '../../engine/exec.ts';
import { bootSimulator, eraseSimulator, listSimulators, simulatorScreenshot } from '../../engine/ios.ts';
import { listPhysicalIos } from '../../engine/iosDevice.ts';
import { isSafeName, isUdid } from '../../engine/parse.ts';
import { localAdb } from '../../engine/sdk.ts';
import type { Device, DeviceList, MachineId, MachineStatus } from '../../shared/types.ts';
import { androidFormFactor } from './fit.ts';

export type DeviceRef =
  | { readonly machine: MachineId; readonly type: 'serial'; readonly value: string }
  | { readonly machine: MachineId; readonly type: 'avd'; readonly value: string }
  | { readonly machine: 'mac'; readonly type: 'sim'; readonly value: string }
  | { readonly machine: 'mac'; readonly type: 'phone'; readonly value: string };

export function parseDeviceId(id: string): DeviceRef {
  const match = /^(local|mac):(serial|avd|sim|phone):(.+)$/.exec(id);

  if (!match) {
    throw new Error(`Not a device id: ${id}`);
  }

  const machine = match[1] as MachineId;
  const type = match[2] as DeviceRef['type'];
  const value = match[3] as string;

  if (type === 'sim' || type === 'phone') {
    if (machine !== 'mac' || !isUdid(value)) {
      throw new Error(`Not a device id: ${id}`);
    }

    return { machine, type, value };
  }

  if (!isSafeName(value)) {
    throw new Error(`Not a device id: ${id}`);
  }

  return { machine, type, value };
}

/**
 * One row per device, whatever number of transports adb has to it. Where a device is
 * reachable twice, the name discovery gave it is kept: it carries the serial and does
 * not change when the watch's port does, which an `ip:port` does every time wireless
 * debugging is toggled.
 *
 * Only a physical device is matched by its hardware serial. Every emulator of one image
 * reports the same one (`EMULATOR37X1X11X0`), so three running emulators were folded
 * into one row and the other two listed as shut down (2026-10-22). An emulator has one
 * transport, its `emulator-NNNN`, and that is its key.
 */
export function oneTransportEach(running: readonly RunningAndroid[]): RunningAndroid[] {
  const kept = new Map<string, RunningAndroid>();
  const rank = (device: RunningAndroid) => (device.serial.includes('._adb-tls-connect.') ? 0 : 1);

  for (const device of running) {
    const key = device.kind === 'emulator' ? device.serial : (device.hardwareSerial ?? device.serial);
    const existing = kept.get(key);

    if (!existing || rank(device) < rank(existing)) {
      kept.set(key, device);
    }
  }

  return [...kept.values()];
}

function androidDevices(machine: MachineId, all: RunningAndroid[], avds: string[]): Device[] {
  const running = oneTransportEach(all);
  const shown: Device[] = running.map((device) => ({
    id: `${machine}:serial:${device.serial}`,
    machine,
    platform: 'android',
    kind: device.kind,
    name: device.avd ?? device.model ?? device.serial,
    state: device.state,
    address: device.serial,
    avd: device.avd,
    hardwareSerial: device.hardwareSerial,
    formFactor: androidFormFactor(device),
  }));

  // An AVD that is already running appears once, as its serial.
  const runningAvds = new Set(running.map((device) => device.avd).filter(Boolean));

  for (const avd of avds.filter((name) => !runningAvds.has(name))) {
    shown.push({
      id: `${machine}:avd:${avd}`,
      machine,
      platform: 'android',
      kind: 'emulator',
      name: avd,
      state: 'shutdown',
      avd,
      formFactor: androidFormFactor({ avd }),
    });
  }

  return shown;
}

async function listLocal(): Promise<{ status: MachineStatus; devices: Device[] }> {
  const [running, avds] = await Promise.all([
    listAndroid('local').then(
      (list) => ({ list, error: undefined }),
      (error: unknown) => ({ list: [] as RunningAndroid[], error: String((error as Error).message ?? error) }),
    ),
    listAvds('local'),
  ]);

  // This PC is always reachable; an adb failure is reported beside it, and the doctor
  // says what to install.
  return {
    status: { id: 'local', reachable: true, error: running.error },
    devices: androidDevices('local', running.list, avds),
  };
}

async function listMac(): Promise<{ status: MachineStatus; devices: Device[] }> {
  try {
    // simctl answers first: if ssh cannot reach the Mac, nothing else there will either.
    const simulators = await listSimulators();
    const [running, avds, phones] = await Promise.all([listAndroid('mac').catch(() => []), listAvds('mac'), listPhysicalIos()]);

    const sims: Device[] = simulators.map((sim) => ({
      id: `mac:sim:${sim.udid}`,
      machine: 'mac',
      platform: 'ios',
      kind: 'simulator',
      name: sim.name,
      state: sim.state,
      address: sim.udid,
      os: sim.os,
      formFactor: sim.os.startsWith('watchOS') ? 'watch' : 'phone',
    }));

    // Physical iPhones and iPads (2026-12-22): addressed by CoreDevice's identifier, drawn as
    // physical like an Android phone, and never booted, shut down or wiped from here.
    const iphones: Device[] = phones.map((phone) => ({
      id: `mac:phone:${phone.identifier}`,
      machine: 'mac',
      platform: 'ios',
      kind: 'physical',
      name: phone.name,
      state: phone.state,
      address: phone.identifier,
      os: phone.os,
      formFactor: 'phone',
    }));

    return { status: { id: 'mac', reachable: true }, devices: [...sims, ...iphones, ...androidDevices('mac', running, avds)] };
  } catch (error) {
    return { status: { id: 'mac', reachable: false, error: (error as Error).message }, devices: [] };
  }
}

/** The last list, for the tools to look a device up by id without asking both machines. */
let last: { at: number; list: DeviceList } | undefined;

const FreshMs = 15_000;

export async function listAll(): Promise<DeviceList> {
  const [local, mac] = await Promise.all([listLocal(), listMac()]);
  const list = { machines: [local.status, mac.status], devices: [...local.devices, ...mac.devices] };

  last = { at: Date.now(), list };

  return list;
}

/**
 * The device an id names, as the engine last saw it, re-listed when that is old or the
 * id is unknown (a device booted since). The tools check capabilities against this,
 * so the answer to "is it running" is never older than a few seconds of a refresh.
 */
export async function resolveDevice(id: string): Promise<Device> {
  parseDeviceId(id);

  const fresh = last && Date.now() - last.at < FreshMs ? last.list : undefined;
  const found = fresh?.devices.find((device) => device.id === id) ?? (await listAll()).devices.find((device) => device.id === id);

  if (!found) {
    throw new Error(`No such device: ${id}`);
  }

  return found;
}

/** Boots an AVD or a simulator and waits; a running device answers at once. */
export async function bootById(id: string): Promise<{ address: string; ready?: boolean }> {
  const ref = parseDeviceId(id);

  switch (ref.type) {
    case 'serial':
      return { address: ref.value };
    case 'avd':
      return { address: await bootAvd(ref.machine, ref.value) };
    case 'sim':
      return { address: ref.value, ...(await bootSimulator(ref.value)) };
    case 'phone': {
      // A phone is on or it isn't: nothing to boot, so a connected one answers as a serial does.
      const device = await resolveDevice(id);

      if (device.state !== 'running') {
        throw new Error(`${device.name} is not connected to the Mac with Developer Mode on`);
      }

      return { address: ref.value };
    }
  }
}

/**
 * Turns off an emulator or a simulator. Never a physical device: there is nothing to
 * turn off that adb should be touching, and the parse refuses before the device is even
 * looked up. An emulator is asked to exit through its console (`emu kill`), which lets
 * it close cleanly rather than leaving a locked AVD behind.
 */
export async function shutdownById(id: string): Promise<void> {
  const ref = parseDeviceId(id);
  const device = await resolveDevice(id);

  if (device.kind === 'physical' || device.state !== 'running') {
    throw new Error(`${device.name} is not a running emulator or simulator`);
  }

  const result =
    ref.type === 'sim'
      ? await runOn('mac', 'xcrun', ['simctl', 'shutdown', ref.value], { timeoutMs: 60_000 })
      : await runOn(ref.machine, ref.machine === 'local' ? localAdb() : 'adb', ['-s', ref.value, 'emu', 'kill'], { timeoutMs: 30_000 });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'Could not shut it down');
  }

  last = undefined;
}

/** How long a shut-down emulator may take to leave adb's list, and the pause after for its lock. */
const EmulatorExitMs = 60_000;
const AvdLockMs = 3_000;

/**
 * Wipe and boot (2026-12-11): an emulator or a simulator back to factory state, then
 * started, answering as `bootById` does. A running one is shut down first: the emulator
 * can't wipe an AVD in use, and simctl won't erase a booted simulator. Never a physical
 * device, refused before anything happens.
 */
export async function wipeById(id: string): Promise<{ address: string; ready?: boolean }> {
  const ref = parseDeviceId(id);
  const device = await resolveDevice(id);

  if (device.kind === 'physical' || ref.type === 'serial' && !device.avd) {
    throw new Error(`${device.name} is not an emulator or simulator Fluxon can wipe`);
  }

  if (device.state === 'running') {
    await shutdownById(id);
  }

  if (ref.type === 'sim') {
    await eraseSimulator(ref.value);
    last = undefined;

    return { address: ref.value, ...(await bootSimulator(ref.value)) };
  }

  const avd = ref.type === 'avd' ? ref.value : device.avd!;

  if (ref.type === 'serial') {
    await waitForEmulatorExit(ref.machine, avd);
  }

  last = undefined;

  return { address: await bootAvd(ref.machine, avd, undefined, { wipe: true }) };
}

/** Until no emulator of that AVD is in adb's list, then a moment more for its lock to go. */
async function waitForEmulatorExit(machine: MachineId, avd: string): Promise<void> {
  const deadline = Date.now() + EmulatorExitMs;

  while (Date.now() < deadline) {
    const running = await listAndroid(machine).catch(() => []);

    if (!running.some((each) => each.kind === 'emulator' && each.avd === avd)) {
      await new Promise((resolve) => setTimeout(resolve, AvdLockMs));

      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(`${avd} did not shut down within ${EmulatorExitMs / 1000} s`);
}

export async function screenshotById(id: string): Promise<Buffer> {
  const ref = parseDeviceId(id);

  switch (ref.type) {
    case 'serial':
      return androidScreenshot(ref.machine, ref.value);
    case 'sim':
      return simulatorScreenshot(ref.value);
    case 'avd':
      throw new Error(`${ref.value} is not running`);
    case 'phone':
      throw new Error('A physical iPhone\'s screen is not available yet');
  }
}
