/**
 * Physical iPhones and iPads, on the Mac, through `xcrun devicectl` over ssh (2026-12-22).
 *
 * Addressed by CoreDevice's identifier, a UUID like a simulator's (`isUdid`), never by the
 * phone's name, which a person chose and which devicectl would also accept. devicectl
 * answers in JSON with `--json-output -`; its table output is for people and changes.
 *
 * Only what devicectl does without anything else installed lives here: the list, install,
 * launch, stop, uninstall and the installed version. A screen, logs, crash reports and a
 * simulated location need pymobiledevice3 and its tunnel, which is a step of its own.
 */
import { runOn, text } from './exec.ts';
import { appProcessId, isUdid, parseDeviceApp, parseDevicectlDevices, type PhysicalIos } from './parse.ts';

const fail = (what: string, result: { code: number; stdout: Buffer; stderr: string }) => {
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || text(result).trim() || `${what} failed`);
  }
};

const checked = (identifier: string): string => {
  if (!isUdid(identifier)) {
    throw new Error(`Not a device identifier: ${identifier}`);
  }

  return identifier;
};

/** devicectl with JSON on stdout and its own chatter off. */
const devicectl = (args: readonly string[], timeoutMs: number) =>
  runOn('mac', 'xcrun', ['devicectl', ...args, '--json-output', '-', '--quiet'], { timeoutMs });

/**
 * The Mac's paired iPhones and iPads. An empty list, not an error, when this Xcode has no
 * devicectl (before Xcode 15): a Mac with simulators only is a normal Mac.
 */
export async function listPhysicalIos(): Promise<PhysicalIos[]> {
  const result = await devicectl(['list', 'devices'], 30_000);

  if (result.code !== 0) {
    return [];
  }

  try {
    return parseDevicectlDevices(text(result));
  } catch {
    return [];
  }
}

/** Installs a device build (an `-iphoneos` .app) on the phone. */
export async function installOnDevice(identifier: string, appPath: string): Promise<void> {
  fail('Install', await devicectl(['device', 'install', 'app', '--device', checked(identifier), appPath], 300_000));
}

/** Starts the app, replacing a copy already running, as the simulator's Launch does. */
export async function launchOnDevice(identifier: string, bundleId: string): Promise<void> {
  fail('Launch', await devicectl(['device', 'process', 'launch', '--device', checked(identifier), '--terminate-existing', bundleId], 60_000));
}

export async function uninstallFromDevice(identifier: string, bundleId: string): Promise<void> {
  fail('Uninstall', await devicectl(['device', 'uninstall', 'app', '--device', checked(identifier), bundleId], 60_000));
}

/** The installed app's version, build and bundle path, or undefined when it isn't installed. */
export async function deviceApp(identifier: string, bundleId: string): Promise<ReturnType<typeof parseDeviceApp>> {
  const result = await devicectl(['device', 'info', 'apps', '--device', checked(identifier), '--bundle-id', bundleId], 60_000);

  fail('Reading the installed app', result);

  return parseDeviceApp(text(result), bundleId);
}

/**
 * Stops the app. devicectl terminates by pid only, so the app's own process is found by its
 * bundle's executable (`appProcessId`), never an extension's: Orbit's location push
 * extension runs from inside the same bundle. Not installed or not running has already
 * happened, as on a simulator.
 */
export async function stopOnDevice(identifier: string, bundleId: string): Promise<void> {
  const app = await deviceApp(identifier, bundleId);

  if (!app) {
    return;
  }

  const listed = await devicectl(['device', 'info', 'processes', '--device', checked(identifier)], 60_000);

  fail('Listing processes', listed);

  const pid = appProcessId(text(listed), app.url);

  if (pid === undefined) {
    return;
  }

  fail('Stop', await devicectl(['device', 'process', 'terminate', '--device', identifier, '--pid', String(pid)], 60_000));
}
