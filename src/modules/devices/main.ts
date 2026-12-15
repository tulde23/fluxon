/**
 * The devices module in the main process.
 *
 * Every handler does the same three things before anything runs: validates each
 * argument (validate.ts), resolves the device from its id, and checks the device can
 * do what is asked (`capabilities`). The window disables what a device cannot do, but
 * that is a courtesy; this is the rule.
 */
import { join } from 'node:path';

import { app, shell } from 'electron';

import { connect, disconnect, discover, discoveryAvailable, pair, restartAdb } from '../../engine/android.ts';
import devicesText from '../../../locales/en-US/devices.json';
import { addCapture, type CaptureStep } from '../../engine/captures.ts';
import { createT } from '../../shared/i18n.ts';
import { publish } from '../../engine/events.ts';
import { repoRoot } from '../../engine/repo.ts';
import type { MainModule } from '../../shared/module.ts';
import type { Device } from '../../shared/types.ts';
import {
  type AppAction,
  type Capabilities,
  capabilities,
  type Condition,
  DevicesChannels as C,
  DevicesEvents,
  type Key,
  LogBufferSizes,
  type LogSource,
} from './api.ts';
import { appAction, appInfo, compareSigning, diagnostics, install, listBuilds, locationUsers, readConfig, saveCrash, pushPreset } from './app.ts';
import { dumpDevice } from './dump.ts';
import { projectApps } from './projectApps.ts';
import { watchLink } from './watchLink.ts';
import { connectToMetro, metroStatus, startMetro, stopMetro } from './metro.ts';
import { downloadScreenshot, saveLog, startRecording, stopRecording, wasSaved } from './capture.ts';
import { appLinks, key, openLink, orientation, push, readLogBuffers, setCondition, swipe, tap, type } from './control.ts';
import { startRoute, setLocation, stopRoute } from './location.ts';
import { startLogs, stopLogs } from './logs.ts';
import { planDeviceTrip, startTrip, stopTrip } from './trip.ts';
import { CruiseOptionsMph, WaitOptionsMinutes } from '../../trip/trip';
import { bootById, listAll, resolveDevice, screenshotById, shutdownById, wipeById } from './service.ts';
import { coordinate, integerIn, link, point, pushPayload, typedText } from './validate.ts';

function deviceId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200) {
    throw new Error('Expected a device id');
  }

  return value;
}

/** Resolves the device and refuses unless it can do `need`. */
async function able(id: unknown, need: keyof Capabilities): Promise<Device> {
  const device = await resolveDevice(deviceId(id));

  if (!capabilities(device)[need]) {
    throw new Error(`${device.name} cannot do that (${need})`);
  }

  return device;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`Expected one of ${allowed.join(', ')}`);
  }

  return value as T;
}

function condition(value: unknown): Condition {
  const raw = (value ?? {}) as Record<string, unknown>;
  const kind = oneOf(raw['kind'], ['airplane', 'battery', 'batteryReset', 'dark', 'doze', 'logBuffers', 'logBuffersReset'] as const);

  switch (kind) {
    case 'battery':
      return { kind, level: integerIn(raw['level'], 0, 100) };
    case 'batteryReset':
    case 'logBuffersReset':
      return { kind };
    case 'logBuffers':
      // One of the presets and nothing else: it becomes part of a device command line.
      return { kind, size: oneOf(raw['size'], LogBufferSizes) };
    default:
      if (typeof raw['on'] !== 'boolean') {
        throw new Error('Expected on or off');
      }

      return { kind, on: raw['on'] };
  }
}

const coords = (value: unknown) => {
  const raw = (value ?? {}) as Record<string, unknown>;

  return coordinate(raw['latitude'], raw['longitude']);
};

/**
 * A recording made by hand, and what was done through Fluxon's screen while it ran (2026-12-10):
 * taps, keys and typing, each at its time from the start, so the player can show them as its
 * steps and a walkthrough can caption them. Only what Fluxon sent: a finger on a real phone
 * isn't seen (Android's show_touches draws those into the video instead). Typed text is kept
 * as its length, never its words: it may be a password.
 */
const words = createT(devicesText);

const handSteps = new Map<string, { readonly startedAt: number; readonly steps: CaptureStep[] }>();

const noteStep = (device: Device, label: string, at?: { readonly x: number; readonly y: number }) => {
  const recording = handSteps.get(device.id);

  if (recording && recording.steps.length < 2_000) {
    // A tap keeps where it landed, in screen pixels, so the player can draw its ring.
    recording.steps.push({ ms: Date.now() - recording.startedAt, label, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
  }
};

/** The tab's project, for the library: its captures are listed with it. */
function projectOf(): { readonly project?: string } {
  try {
    return { project: repoRoot() };
  } catch {
    return {};
  }
}

/** Where downloads, recordings and captures go: the user's Downloads, in a folder of its own. */
const outputDir = () => join(app.getPath('downloads'), 'Fluxon');

/** The pages that have started a log stream, so each one's ends when it closes. */
const logOwners = new Set<number>();

export const devicesMain: MainModule = {
  register(ipc, emit) {
    // Any window's listing that differs from the last tells every window (`devices.changed`).
    let lastSeen: string | undefined;

    ipc.handle(C.list, async () => {
      const list = await listAll();
      const seen = list.devices.map((device) => `${device.id}=${device.state}`).sort().join(',');

      if (lastSeen !== undefined && seen !== lastSeen) {
        publish('devices.changed', { running: list.devices.filter((device) => device.state === 'running').length, total: list.devices.length });
      }

      lastSeen = seen;

      return list;
    });
    ipc.handle(C.boot, (_event, id: unknown) => bootById(deviceId(id)));
    ipc.handle(C.shutdown, async (_event, id: unknown) => shutdownById((await able(id, 'shutdown')).id));
    ipc.handle(C.wipe, async (_event, id: unknown) => wipeById((await able(id, 'wipe')).id));
    ipc.handle(C.screenshot, async (_event, id: unknown) => (await screenshotById(deviceId(id))).toString('base64'));
    ipc.handle(C.config, () => readConfig());

    ipc.handle(C.builds, async (_event, id: unknown) => listBuilds(await resolveDevice(deviceId(id))));
    ipc.handle(C.install, async (_event, id: unknown, buildId: unknown) => {
      if (typeof buildId !== 'string') {
        throw new Error('Expected a build');
      }

      const device = await able(id, 'install');

      await install(device, buildId, (step) => emit(DevicesEvents.install, { deviceId: device.id, step }));
    });
    ipc.handle(C.app, async (_event, id: unknown, action: unknown) => {
      const chosen = oneOf<AppAction>(action, ['launch', 'stop', 'clear', 'uninstall', 'crash']);

      // Stopping is allowed wherever launching is; neither has a capability of its own.
      await appAction(await able(id, chosen === 'stop' ? 'launch' : chosen), chosen);
    });
    ipc.handle(C.appInfo, async (_event, id: unknown) => appInfo(await able(id, 'info')));
    ipc.handle(C.signing, async (_event, id: unknown, buildId: unknown) => {
      if (typeof buildId !== 'string') {
        throw new Error('Expected a build');
      }

      return compareSigning(await able(id, 'signing'), buildId);
    });
    ipc.handle(C.crashSave, async (_event, id: unknown, file: unknown) => {
      if (typeof file !== 'string') {
        throw new Error('Expected a report');
      }

      return { file: await saveCrash(join(outputDir(), 'crashes'), await able(id, 'crashReports'), file) };
    });
    ipc.handle(C.diagnostics, async (_event, id: unknown) => {
      const device = await resolveDevice(deviceId(id));

      return diagnostics(await able(id, device.platform === 'android' ? 'exits' : 'crashReports'));
    });
    ipc.handle(C.locationUsers, async (_event, id: unknown) => locationUsers(await able(id, 'locationUsers')));
    ipc.handle(C.watchLink, async (_event, id: unknown) => watchLink(await able(id, 'watchLink')));

    // Holds coordinates (the location dumps), so it goes to this PC's disk and nowhere else.
    ipc.handle(C.dump, async (_event, id: unknown) => dumpDevice(join(outputDir(), 'captures'), await able(id, 'dump')));

    // A stream is the asking tab's: its lines go to that tab only, and end when it closes.
    ipc.handle(C.logsStart, async (event, id: unknown, source: unknown) => {
      const page = event.sender;
      const owner = page.id;

      if (!logOwners.has(owner)) {
        logOwners.add(owner);
        page.once('destroyed', () => {
          logOwners.delete(owner);
          stopLogs(owner);
        });
      }

      await startLogs(
        await able(id, 'logs'),
        {
          lines: (from, lines) => !page.isDestroyed() && page.send(DevicesEvents.logLines, { deviceId: from, lines }),
          end: (from, error) => !page.isDestroyed() && page.send(DevicesEvents.logEnd, { deviceId: from, error }),
        },
        oneOf<LogSource>(source ?? 'app', ['app', 'device']),
        owner,
      );
    });
    ipc.handle(C.logsStop, (event) => stopLogs(event.sender.id));
    ipc.handle(C.logsSave, async (_event, id: unknown, lines: unknown) => {
      if (typeof lines !== 'string') {
        throw new Error('Expected text');
      }

      return { file: saveLog(join(outputDir(), 'logs'), await resolveDevice(deviceId(id)), lines) };
    });

    ipc.handle(C.location, async (_event, id: unknown, at: unknown) => setLocation(await able(id, 'location'), coords(at)));
    ipc.handle(C.routeStart, async (_event, id: unknown, from: unknown, to: unknown, speed: unknown) => {
      const metresPerSecond = Number(speed);

      if (!Number.isFinite(metresPerSecond) || metresPerSecond <= 0 || metresPerSecond > 100) {
        throw new Error('Expected a speed in metres a second');
      }

      await startRoute(await able(id, 'location'), coords(from), coords(to), metresPerSecond, (progress) =>
        emit(DevicesEvents.route, progress),
      );
    });
    ipc.handle(C.routeStop, async (_event, id: unknown) => stopRoute(await able(id, 'location')));

    // A trip's fields are checked against the same choices the portal offers.
    ipc.handle(C.tripPlan, async (_event, id: unknown, request: unknown) => {
      const asked = (request ?? {}) as Record<string, unknown>;
      const cruiseMph = Number(asked.cruiseMph);
      const wait = asked.returnAfterMinutes === null ? null : Number(asked.returnAfterMinutes);

      if (!(CruiseOptionsMph as readonly number[]).includes(cruiseMph)) {
        throw new Error('Expected one of the offered speeds');
      }

      if (wait !== null && !(WaitOptionsMinutes as readonly number[]).includes(wait)) {
        throw new Error('Expected one of the offered waits');
      }

      return planDeviceTrip(await able(id, 'location'), {
        mode: oneOf<'drive' | 'walk'>(asked.mode, ['drive', 'walk']),
        cruiseMph,
        from: coords(asked.from),
        to: coords(asked.to),
        returnAfterMinutes: wait,
      });
    });
    ipc.handle(C.tripStart, async (_event, id: unknown) =>
      startTrip(await able(id, 'location'), (progress) => emit(DevicesEvents.trip, progress)),
    );
    ipc.handle(C.tripStop, async (_event, id: unknown) => stopTrip(await able(id, 'location')));

    ipc.handle(C.appLinks, async (_event, id: unknown, recheck: unknown) => appLinks(await able(id, 'appLinks'), recheck === true));
    ipc.handle(C.link, async (_event, id: unknown, url: unknown, inApp: unknown) => openLink(await able(id, 'links'), link(url), inApp === true));
    ipc.handle(C.pushPreset, (_event, name: unknown) => {
      if (typeof name !== 'string' || name.length > 200) {
        throw new Error('Not a notification name');
      }

      return pushPreset(name);
    });
    ipc.handle(C.condition, async (_event, id: unknown, value: unknown) => {
      const chosen = condition(value);
      const need = chosen.kind === 'logBuffersReset' ? 'logBuffers' : chosen.kind;

      await setCondition(await able(id, need), chosen);
    });
    ipc.handle(C.logBuffers, async (_event, id: unknown) => readLogBuffers(await able(id, 'logBuffers')));

    ipc.handle(C.download, async (_event, id: unknown, png: unknown) => {
      if (typeof png !== 'string') {
        throw new Error('Expected a screenshot');
      }

      const device = await resolveDevice(deviceId(id));
      const file = downloadScreenshot(outputDir(), device, png);

      addCapture({ kind: 'screenshot', source: 'hand', name: device.name, file, deviceName: device.name, platform: device.platform, ...projectOf() });

      return { file };
    });
    ipc.handle(C.recordStart, async (_event, id: unknown) => {
      const device = await able(id, 'record');

      await startRecording(device);
      handSteps.set(device.id, { startedAt: Date.now(), steps: [] });
    });
    ipc.handle(C.recordStop, async (_event, id: unknown) => {
      const device = await resolveDevice(deviceId(id));
      const steps = handSteps.get(device.id)?.steps ?? [];

      handSteps.delete(device.id);

      const file = await stopRecording(outputDir(), device);

      addCapture({ kind: 'video', source: 'hand', name: device.name, file, deviceName: device.name, platform: device.platform, steps, ...projectOf() });

      return { file };
    });
    ipc.handle(C.reveal, (_event, file: unknown) => {
      if (typeof file !== 'string' || !wasSaved(file)) {
        throw new Error('Not a file fluxon saved');
      }

      shell.showItemInFolder(file);
    });

    // Only a flow the project names: the app's tests folder, and a file listed in it.
    ipc.handle(C.openFlow, async (_event, appKey: unknown, file: unknown) => {
      const { tests, dir } = projectApps();
      const suite = tests.find((candidate) => candidate.app === appKey);

      if (!dir || !suite || typeof file !== 'string' || !suite.flows.some((flow) => flow.file === file)) {
        throw new Error('Not one of the project\'s flows');
      }

      const failed = await shell.openPath(join(dir, suite.folder, file));

      if (failed) {
        throw new Error(failed);
      }
    });

    ipc.handle(C.tap, async (_event, id: unknown, x: unknown, y: unknown) => {
      const at = point(x, y);
      const device = await able(id, 'input');

      await tap(device, at.x, at.y);
      noteStep(device, words('handSteps.tap', { x: Math.round(at.x), y: Math.round(at.y) }), at);
    });
    ipc.handle(C.swipe, async (_event, id: unknown, x1: unknown, y1: unknown, x2: unknown, y2: unknown) => {
      const from = point(x1, y1);
      const to = point(x2, y2);
      const device = await able(id, 'input');

      await swipe(device, from, to);
      noteStep(device, words('handSteps.swipe'));
    });
    ipc.handle(C.type, async (_event, id: unknown, value: unknown) => {
      const device = await able(id, 'input');
      const text = typedText(value);

      await type(device, text);
      noteStep(device, words('handSteps.type', { count: text.length }));
    });
    ipc.handle(C.orientation, async (_event, id: unknown) => orientation(await able(id, 'orientation')));
    ipc.handle(C.key, async (_event, id: unknown, name: unknown) => {
      const pressed = oneOf<Key>(name, ['back', 'home', 'recents', 'enter', 'delete', 'rotate']);
      const device = await able(id, pressed === 'rotate' ? 'rotate' : 'input');

      await key(device, pressed);
      noteStep(device, words('handSteps.key', { key: words(`handSteps.keys.${pressed}`) }));
    });
    ipc.handle(C.push, async (_event, id: unknown, payload: unknown) => push(await able(id, 'push'), pushPayload(payload)));

    // Wireless debugging, for a watch on this PC's network. Addresses and the pairing
    // code are checked in the engine before adb sees them.
    ipc.handle(C.wirelessScan, async () => {
      const available = await discoveryAvailable();

      return { available, services: available ? await discover() : [] };
    });
    ipc.handle(C.wirelessPair, (_event, address: unknown, code: unknown) => pair(String(address ?? ''), String(code ?? '')));
    ipc.handle(C.wirelessConnect, async (_event, address: unknown) => {
      const target = String(address ?? '');

      await connect(target);

      // The row may be the discovery name rather than this address (see
      // `oneTransportEach`), so the device is found by address or by the hardware serial
      // behind it.
      const { devices } = await listAll();
      const direct = await resolveDevice(`local:serial:${target}`).catch(() => undefined);
      const listed =
        devices.find((device) => device.address === target) ??
        devices.find((device) => direct?.hardwareSerial && device.hardwareSerial === direct.hardwareSerial);

      return { deviceId: listed?.id ?? null };
    });
    ipc.handle(C.wirelessDisconnect, async (_event, id: unknown) => {
      const device = await resolveDevice(deviceId(id));

      if (device.machine !== 'local' || !device.address) {
        throw new Error('Only a device connected to this PC can be disconnected');
      }

      await disconnect(device.address);
    });
    ipc.handle(C.adbRestart, () => restartAdb());

    // Metro for the debug build. Stopped with the app, so closing fluxon does not
    // leave a dev server holding 8081 that nothing can see to stop.
    ipc.handle(C.metroStatus, () => metroStatus());
    ipc.handle(C.metroStart, async (_event, id: unknown) =>
      startMetro(
        {
          lines: (lines) => emit(DevicesEvents.metroLines, lines),
          end: (code) => emit(DevicesEvents.metroEnd, code),
        },
        id === undefined ? undefined : await resolveDevice(deviceId(id)),
      ),
    );
    ipc.handle(C.metroStop, () => stopMetro());
    ipc.handle(C.metroConnect, async (_event, id: unknown, open: unknown) => connectToMetro(await able(id, 'metro'), open === true));
    app.on('before-quit', () => void stopMetro());
  },
};
