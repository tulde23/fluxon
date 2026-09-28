/**
 * One list of every device on both machines, and the actions on it, by device id.
 *
 * The id is the only thing the window sends back, and it is parsed and validated here
 * before anything is run: `local:serial:emulator-5554`, `local:avd:Pixel_10_Pro`,
 * `mac:serial:…`, `mac:avd:…`, `mac:sim:<udid>`.
 */
import type { Device, DeviceList, MachineId, MachineStatus } from '../../shared/types.ts';
import { androidScreenshot, bootAvd, listAndroid, listAvds, type RunningAndroid } from '../../engine/android.ts';
import { bootSimulator, listSimulators, simulatorScreenshot } from '../../engine/ios.ts';
import { isSafeName, isUdid } from '../../engine/parse.ts';

export type DeviceRef =
  | { readonly machine: MachineId; readonly type: 'serial'; readonly value: string }
  | { readonly machine: MachineId; readonly type: 'avd'; readonly value: string }
  | { readonly machine: 'mac'; readonly type: 'sim'; readonly value: string };

export function parseDeviceId(id: string): DeviceRef {
  const match = /^(local|mac):(serial|avd|sim):(.+)$/.exec(id);

  if (!match) {
    throw new Error(`Not a device id: ${id}`);
  }

  const machine = match[1] as MachineId;
  const type = match[2] as DeviceRef['type'];
  const value = match[3] as string;

  if (type === 'sim') {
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

function androidDevices(machine: MachineId, running: RunningAndroid[], avds: string[]): Device[] {
  const shown: Device[] = running.map((device) => ({
    id: `${machine}:serial:${device.serial}`,
    machine,
    platform: 'android',
    kind: device.kind,
    name: device.avd ?? device.model ?? device.serial,
    state: device.state,
    address: device.serial,
    avd: device.avd,
    formFactor: /wear/i.test(`${device.product ?? ''} ${device.avd ?? ''}`) ? 'watch' : 'phone',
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
      formFactor: /wear/i.test(avd) ? 'watch' : 'phone',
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
    const [running, avds] = await Promise.all([listAndroid('mac').catch(() => []), listAvds('mac')]);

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

    return { status: { id: 'mac', reachable: true }, devices: [...sims, ...androidDevices('mac', running, avds)] };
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
export async function bootById(id: string): Promise<{ address: string }> {
  const ref = parseDeviceId(id);

  switch (ref.type) {
    case 'serial':
      return { address: ref.value };
    case 'avd':
      return { address: await bootAvd(ref.machine, ref.value) };
    case 'sim':
      await bootSimulator(ref.value);

      return { address: ref.value };
  }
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
  }
}
