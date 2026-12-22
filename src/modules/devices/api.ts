/**
 * The devices module's bridge: what the window may ask, on which channels, and what
 * each device can do.
 *
 * The channel names are written once, here, and read by both `main.ts` and the
 * preload, so the two ends cannot disagree about a spelling. This file must stay free
 * of Node and of React, because the preload and the window both import it.
 */
import type { DeviceApp } from './deviceApps.ts';
import type { FlowSummary } from '../../project/maestro.ts';
import type { InstallStep } from '../../engine/androidInstall.ts';
import type { LocationRequest, LocationUsers } from '../../engine/fusedLocation.ts';
import type { CrashSummary } from '../../engine/ipsReport.ts';
import type { LinkPeer, WearLink } from '../../engine/wearLink.ts';
import type { AppLinkState, ExitRecord, InstalledApp, InstallSource, LogBuffer, MdnsService } from '../../engine/parse.ts';
import type { Transport } from '../../shared/module.ts';
import type { Device, DeviceList } from '../../shared/types.ts';

export type { AppLinkState, ExitRecord, InstalledApp, InstallSource, LocationUsers, LogBuffer, MdnsService };

/** What the network offers: whether adb can look at all, and what it found. */
export interface WirelessScan {
  readonly available: boolean;
  readonly services: readonly MdnsService[];
}

export const DevicesChannels = {
  list: 'devices:list',
  boot: 'devices:boot',
  screenshot: 'devices:screenshot',
  config: 'devices:config',
  builds: 'devices:builds',
  install: 'devices:install',
  app: 'devices:app',
  appInfo: 'devices:app-info',
  signing: 'devices:signing',
  diagnostics: 'devices:diagnostics',
  crashSave: 'devices:crash-save',
  dump: 'devices:dump',
  locationUsers: 'devices:location-users',
  watchLink: 'devices:watch-link',
  logsStart: 'devices:logs-start',
  logsStop: 'devices:logs-stop',
  logsSave: 'devices:logs-save',
  location: 'devices:location',
  routeStart: 'devices:route-start',
  routeStop: 'devices:route-stop',
  tripPlan: 'devices:trip-plan',
  tripStart: 'devices:trip-start',
  tripStop: 'devices:trip-stop',
  link: 'devices:link',
  appLinks: 'devices:app-links',
  condition: 'devices:condition',
  logBuffers: 'devices:log-buffers',
  download: 'devices:download',
  recordStart: 'devices:record-start',
  recordStop: 'devices:record-stop',
  reveal: 'devices:reveal',
  openFlow: 'devices:open-flow',
  tap: 'devices:tap',
  swipe: 'devices:swipe',
  type: 'devices:type',
  key: 'devices:key',
  orientation: 'devices:orientation',
  push: 'devices:push',
  pushPreset: 'devices:push-preset',
  wirelessScan: 'devices:wireless-scan',
  wirelessPair: 'devices:wireless-pair',
  wirelessConnect: 'devices:wireless-connect',
  wirelessDisconnect: 'devices:wireless-disconnect',
  adbRestart: 'devices:adb-restart',
  shutdown: 'devices:shutdown',
  wipe: 'devices:wipe',
  metroStatus: 'devices:metro-status',
  metroStart: 'devices:metro-start',
  metroStop: 'devices:metro-stop',
  metroConnect: 'devices:metro-connect',
} as const;

/** What main sends unasked. Prefixed like the channels, for the same reason. */
export const DevicesEvents = {
  logLines: 'devices:log-lines',
  logEnd: 'devices:log-end',
  route: 'devices:route',
  trip: 'devices:trip',
  metroLines: 'devices:metro-lines',
  metroEnd: 'devices:metro-end',
  install: 'devices:install-progress',
} as const;

/**
 * Where an install has got to, for the App tab's console. A simulator's has one step,
 * `simulator`: simctl says nothing until it is done.
 */
export interface InstallProgress {
  readonly deviceId: string;
  readonly step: InstallStep | { readonly kind: 'simulator' | 'iphone' };
}

export interface Build {
  /** Its path on the machine that holds it. Only ever one this module listed. */
  readonly id: string;
  readonly machine: Device['machine'];
  readonly platform: Device['platform'];
  readonly formFactor: Device['formFactor'];
  readonly file: string;
  readonly modified: string;

  /**
   * A debug phone build takes its JavaScript from Metro and shows a red screen without
   * it. Release builds carry it inside; the Wear app has no JavaScript at all.
   */
  readonly needsMetro: boolean;

  /** An iOS build's kind (2026-12-22): for the simulator (the default) or for a real device, signed. */
  readonly iosTarget?: 'simulator' | 'device';
}

/** Whose lines the Logs tab streams: the app's, or everything the device logs. */
export type LogSource = 'app' | 'device';

export type AppAction = 'launch' | 'stop' | 'clear' | 'uninstall' | 'crash';

export type Condition =
  | { readonly kind: 'airplane'; readonly on: boolean }
  | { readonly kind: 'battery'; readonly level: number }
  | { readonly kind: 'batteryReset' }
  | { readonly kind: 'dark'; readonly on: boolean }
  | { readonly kind: 'doze'; readonly on: boolean }
  | { readonly kind: 'logBuffers'; readonly size: LogBufferSize }
  | { readonly kind: 'logBuffersReset' };

/**
 * The sizes offered for `logcat -G`, a closed set because the value goes onto a
 * device's command line. Android's own range is 64 KiB to 256 MiB; past 64 MiB a
 * buffer of four is a quarter of a gigabyte of a phone's memory once it fills.
 */
export const LogBufferSizes = ['256K', '1M', '4M', '16M', '64M'] as const;

export type LogBufferSize = (typeof LogBufferSizes)[number];

/** A preset in bytes, for showing it in the same units as what logd reports. */
export const logBufferBytes = (size: LogBufferSize): number => Number.parseInt(size, 10) * (size.endsWith('M') ? 1024 ** 2 : 1024);

/**
 * What to raise a device to: sixty-four times the default on both. Measured 2026-10-14,
 * the Pixel 10 Pro's 256 KiB held about two minutes of its main log and the Pixel
 * Watch 2's 64 KiB about one (it is low-RAM, which is why its default is a quarter of
 * a phone's). How far back that reaches depends on how chatty the device is, which is
 * why the panel shows the oldest line rather than a promise.
 */
export const suggestedLogBufferSize = (device: Device): LogBufferSize => (device.formFactor === 'watch' ? '4M' : '16M');

/** A device's log buffers as logd reports them, and the size Reset goes back to. */
export interface LogBuffers {
  readonly buffers: readonly LogBuffer[];

  /** When the oldest line still in the main buffer was written: how far back it reaches. */
  readonly oldestMainMs?: number;
  readonly defaultBytes: number;
  readonly suggested: LogBufferSize;
}

/** `rotate` is the emulator console's, not a keyevent: an emulator only (`capabilities.rotate`). */
export type Key = 'back' | 'home' | 'recents' | 'enter' | 'delete' | 'rotate';

export interface CrashReport {
  /** The report's name on the Mac, which is also how it is saved. */
  readonly file: string;
  readonly summary: CrashSummary;
}

export interface Diagnostics {
  /** Android: why each recent process ended. */
  readonly exits?: readonly ExitRecord[];

  /** A simulator: its crash reports on the Mac, newest first, read into summaries. */
  readonly crashes?: readonly CrashReport[];
}

/** Where a capture went, and which of its parts could not be read. */
export interface DumpResult {
  readonly folder: string;

  /** Its manifest, which is what Show in folder selects. */
  readonly file: string;
  readonly failed: readonly string[];
}

/** A paired device, and where it is in the device list if it is connected here too. */
export interface WatchLinkPeer extends LinkPeer {
  /** Its device id in this list, when adb reaches it as well. */
  readonly deviceId?: string;

  /** What a watch is asking this phone for at this moment, through Wear's location shim. */
  readonly asking?: LocationRequest;
}

/** A device's Wear pairing, never an address or a signing key (see `engine/wearLink.ts`). */
export interface WatchLink extends Omit<WearLink, 'peers'> {
  readonly peers: readonly WatchLinkPeer[];
}

export interface LogLines {
  readonly deviceId: string;
  readonly lines: readonly string[];
}

export interface RouteProgress {
  readonly deviceId: string;
  readonly done: boolean;
  readonly step?: number;
  readonly steps?: number;
}

/** A trip as the window asks for it (trip.ts, the admin portal's model). */
export interface TripRequest {
  readonly mode: 'drive' | 'walk';
  readonly cruiseMph: number;
  readonly from: Coords;
  readonly to: Coords;

  /** Minutes at the destination before coming back, or null for one way. */
  readonly returnAfterMinutes: number | null;
}

export type TripStageKind = 'settling' | 'travelling' | 'waiting' | 'arriving';

/** A planned trip, for drawing and for saying how long it takes. */
export interface TripSummary {
  readonly legs: readonly (readonly Coords[])[];
  readonly metres: number;
  readonly seconds: number;
  readonly stages: readonly { readonly kind: TripStageKind; readonly start: number; readonly end: number }[];
}

export interface TripProgress {
  readonly deviceId: string;
  readonly seconds: number;
  readonly total: number;
  readonly stage: TripStageKind;
  readonly at?: Coords;
  readonly metresPerSecond: number;

  /** What the device refused last, until a later fix or leg lands. */
  readonly error?: string;
  readonly done: boolean;
}

/**
 * What the Devices tab offers for the tab's project (app.ts `readConfig`): its apps, as
 * fluxon.yaml names them, and its own links, notifications (by name; the payload is read
 * when sent) and things to type, from its `devices:` block.
 */
export interface DevicesConfig {
  readonly apps: readonly DeviceApp[];

  /**
   * Each app's Maestro flows (fluxon.yaml `tests:`): its key, the folder, and each flow in it,
   * described (maestro.ts); and where its flows' screenshots are saved (`screenshots:`), if it says.
   */
  readonly tests: readonly { readonly app: string; readonly folder: string; readonly flows: readonly FlowSummary[]; readonly screenshots?: string }[];
  readonly links: readonly { readonly name: string; readonly url: string }[];
  readonly pushes: readonly string[];
  readonly typing: readonly string[];
}

export interface Coords {
  readonly latitude: number;
  readonly longitude: number;
}

/**
 * What a device can do, decided in one place and checked twice: the window uses it to
 * say why a control is unavailable, and main refuses the call whatever the window did.
 *
 * iOS is a simulator (simctl) or, since 2026-12-22, a physical iPhone or iPad on the Mac
 * (devicectl), which has the App tools only: install, launch, stop, uninstall and the
 * installed version. Its screen, logs, crash reports and the rest need pymobiledevice3.
 * Installing on Android needs the device on this PC, because the APKs are built here.
 */
export function capabilities(device: Device) {
  const running = device.state === 'running';
  const android = device.platform === 'android';
  const ios = device.platform === 'ios';
  const virtual = device.kind !== 'physical';
  const simulator = device.kind === 'simulator';

  /** A physical iPhone or iPad: devicectl's App tools and nothing more, yet. */
  const iphone = ios && device.kind === 'physical';

  return {
    running,
    install: running && (ios || device.machine === 'local'),
    launch: running,
    clear: running && android,
    uninstall: running,
    crash: running && android,
    info: running,

    /** An Android build's key against the installed one's; the builds are on this PC. */
    signing: running && android && device.machine === 'local',
    exits: running && android,

    /** Logs and dumps into a folder (dump.ts). Android only: a simulator has none of them. */
    dump: running && android,
    /** Play services' record of who asked for location: any Android device, real ones included. */
    locationUsers: running && android,

    /** Wear's pairing, from Play services: a phone's watches or a watch's phone. */
    watchLink: running && android,
    crashReports: simulator,
    logs: running && !iphone,
    location: running && virtual,
    links: running && !iphone,

    /** Android's record of whether the app-link claim verified, and asking it again. */
    appLinks: running && android,
    airplane: running && android,
    /*
     * Never a physical device (2026-10-14). `dumpsys battery set level` on a real phone
     * fakes the level Orbit reads and reports, so a test would send its family a real
     * low-battery alert, and the fake outlives the test until somebody resets it.
     */
    battery: running && virtual,

    /** Giving the real level back is harmless anywhere, and undoes a fake set before. */
    batteryReset: running && !iphone,

    /** A simulator's battery is its status bar, not a battery the app can read. */
    batteryIsCosmetic: simulator,
    dark: running && !iphone,
    doze: running && android,

    /** `logcat -G`: until the device restarts, and on any Android device, a phone included. */
    logBuffers: running && android,
    record: running && (simulator || (android && device.machine === 'local')),

    /** A screenshot, and Live: adb and simctl. A physical iPhone's needs pymobiledevice3's tunnel. */
    screen: running && !iphone,
    input: running && android,

    /** The emulator console's `rotate`: a physical phone is turned by hand. */
    rotate: running && android && device.kind === 'emulator',

    /** Which way the screen is turned: Android asks the device, a simulator Simulator's window. */
    orientation: running && (android || device.kind === 'simulator'),
    push: running && simulator,

    /** Only what Boot could have started: never a physical device. */
    shutdown: running && virtual,

    /**
     * Wipe and boot: back to factory state, then started. An emulator (running ones only
     * when the list knows their AVD, which the wipe starts) or a simulator; never a phone.
     */
    wipe: (device.kind === 'emulator' && (device.id.includes(':avd:') || Boolean(device.avd))) || device.kind === 'simulator',

    /** Metro runs on this PC, and `adb reverse` reaches only devices attached to it. */
    metro: running && android && device.machine === 'local',
  };
}

export type Capabilities = ReturnType<typeof capabilities>;

export interface DevicesApi {
  list(): Promise<DeviceList>;
  boot(deviceId: string): Promise<{ address: string }>;

  /** A PNG, base64-encoded so it can cross the bridge as a string. */
  screenshot(deviceId: string): Promise<string>;
  config(): Promise<DevicesConfig>;
  builds(deviceId: string): Promise<readonly Build[]>;
  install(deviceId: string, buildId: string): Promise<void>;
  onInstall(listener: (progress: InstallProgress) => void): () => void;
  app(deviceId: string, action: AppAction): Promise<void>;
  appInfo(deviceId: string): Promise<InstalledApp | null>;

  /** Whether a build is signed with the installed app's key; null when unknown. */
  signing(deviceId: string, buildId: string): Promise<boolean | null>;
  diagnostics(deviceId: string): Promise<Diagnostics>;

  /** Copies one of a simulator's crash reports to this PC, and returns where. */
  crashSave(deviceId: string, file: string): Promise<{ file: string }>;

  /** Saves the device's logs and dumps to a dated folder on this PC. */
  dump(deviceId: string): Promise<DumpResult>;
  /** Who has been asking the device for its location, from Play services. Never a position. */
  locationUsers(deviceId: string): Promise<LocationUsers>;

  /** Which watches a phone is paired to, or which phone a watch is, matched against this list. */
  watchLink(deviceId: string): Promise<WatchLink>;
  logsStart(deviceId: string, source: LogSource): Promise<void>;

  /** Writes the lines the window is showing to a text file on this PC, and returns where. */
  logsSave(deviceId: string, text: string): Promise<{ file: string }>;
  logsStop(): Promise<void>;
  onLogLines(listener: (batch: LogLines) => void): () => void;
  onLogEnd(listener: (end: { deviceId: string; error?: string }) => void): () => void;
  location(deviceId: string, at: Coords): Promise<void>;
  routeStart(deviceId: string, from: Coords, to: Coords, speed: number): Promise<void>;
  routeStop(deviceId: string): Promise<void>;
  onRoute(listener: (progress: RouteProgress) => void): () => void;

  /** Finds the roads for a trip and keeps the plan, so Start runs what was drawn. */
  tripPlan(deviceId: string, request: TripRequest): Promise<TripSummary>;
  tripStart(deviceId: string): Promise<void>;
  tripStop(deviceId: string): Promise<void>;
  onTrip(listener: (progress: TripProgress) => void): () => void;
  /** Opens a link as if tapped elsewhere; `inApp` hands it to the tab's app whatever Android's claims say. */
  link(deviceId: string, url: string, inApp: boolean): Promise<void>;

  /** Whether Android verified the app's app-link claims, after asking again when `recheck`. */
  appLinks(deviceId: string, recheck: boolean): Promise<readonly AppLinkState[]>;
  condition(deviceId: string, condition: Condition): Promise<void>;
  logBuffers(deviceId: string): Promise<LogBuffers>;

  /** Saves the PNG the window is showing, exactly those bytes, and returns where. */
  download(deviceId: string, png: string): Promise<{ file: string }>;
  recordStart(deviceId: string): Promise<void>;
  recordStop(deviceId: string): Promise<{ file: string }>;

  /** Opens the folder holding a file this module saved, and no other file. */
  reveal(file: string): Promise<void>;

  /** Opens one of an app's flows in whatever edits .yaml files on this PC: a file in its tests folder, and no other. */
  openFlow(app: string, file: string): Promise<void>;
  tap(deviceId: string, x: number, y: number): Promise<void>;

  /** A drag on the screenshot, from one point to another, in the device's pixels. */
  swipe(deviceId: string, from: { readonly x: number; readonly y: number }, to: { readonly x: number; readonly y: number }): Promise<void>;
  type(deviceId: string, text: string): Promise<void>;
  key(deviceId: string, key: Key): Promise<void>;

  /** Which way the screen is turned, and how far to turn its screenshot; null when it can't say. */
  orientation(deviceId: string): Promise<Orientation | null>;
  push(deviceId: string, payload: string): Promise<void>;

  /** One of the project's notifications (fluxon.yaml `devices.pushes`), its payload read from its file. */
  pushPreset(name: string): Promise<string>;
  wirelessScan(): Promise<WirelessScan>;
  wirelessPair(address: string, code: string): Promise<void>;

  /** Connects, then answers with the device id to choose, once adb lists it. */
  wirelessConnect(address: string): Promise<{ deviceId: string | null }>;
  wirelessDisconnect(deviceId: string): Promise<void>;
  adbRestart(): Promise<void>;
  shutdown(deviceId: string): Promise<void>;
  /** Erases an emulator or simulator and boots it; answers where it came up, as boot does. */
  wipe(deviceId: string): Promise<{ address: string }>;
  metroStatus(): Promise<MetroStatus>;
  /** Metro, in the folder of the device's app (or the project's only app with JavaScript). */
  metroStart(deviceId?: string): Promise<void>;
  metroStop(): Promise<void>;

  /** `adb reverse` for the device, and, with `open`, the debug build opened onto Metro. */
  metroConnect(deviceId: string, open: boolean): Promise<void>;
  onMetroLines(listener: (lines: readonly string[]) => void): () => void;
  onMetroEnd(listener: (code: number | null) => void): () => void;
}

export interface MetroStatus {
  readonly running: boolean;
  readonly ours: boolean;
  readonly lines: readonly string[];
}

const C = DevicesChannels;

export const devicesBridge = ({ invoke, on }: Transport): DevicesApi => ({
  list: () => invoke(C.list) as Promise<DeviceList>,
  boot: (id) => invoke(C.boot, id) as Promise<{ address: string }>,
  screenshot: (id) => invoke(C.screenshot, id) as Promise<string>,
  config: () => invoke(C.config) as Promise<DevicesConfig>,
  builds: (id) => invoke(C.builds, id) as Promise<readonly Build[]>,
  install: (id, buildId) => invoke(C.install, id, buildId) as Promise<void>,
  onInstall: (listener) => on(DevicesEvents.install, (payload) => listener(payload as InstallProgress)),
  app: (id, action) => invoke(C.app, id, action) as Promise<void>,
  appInfo: (id) => invoke(C.appInfo, id) as Promise<InstalledApp | null>,
  signing: (id, buildId) => invoke(C.signing, id, buildId) as Promise<boolean | null>,
  diagnostics: (id) => invoke(C.diagnostics, id) as Promise<Diagnostics>,
  crashSave: (id, file) => invoke(C.crashSave, id, file) as Promise<{ file: string }>,
  dump: (id) => invoke(C.dump, id) as Promise<DumpResult>,
  locationUsers: (id) => invoke(C.locationUsers, id) as Promise<LocationUsers>,
  watchLink: (id) => invoke(C.watchLink, id) as Promise<WatchLink>,
  logsStart: (id, source) => invoke(C.logsStart, id, source) as Promise<void>,
  logsSave: (id, text) => invoke(C.logsSave, id, text) as Promise<{ file: string }>,
  logsStop: () => invoke(C.logsStop) as Promise<void>,
  onLogLines: (listener) => on(DevicesEvents.logLines, (payload) => listener(payload as LogLines)),
  onLogEnd: (listener) => on(DevicesEvents.logEnd, (payload) => listener(payload as { deviceId: string; error?: string })),
  location: (id, at) => invoke(C.location, id, at) as Promise<void>,
  routeStart: (id, from, to, speed) => invoke(C.routeStart, id, from, to, speed) as Promise<void>,
  routeStop: (id) => invoke(C.routeStop, id) as Promise<void>,
  tripPlan: (id, request) => invoke(C.tripPlan, id, request) as Promise<TripSummary>,
  tripStart: (id) => invoke(C.tripStart, id) as Promise<void>,
  tripStop: (id) => invoke(C.tripStop, id) as Promise<void>,
  onTrip: (listener) => on(DevicesEvents.trip, (payload) => listener(payload as TripProgress)),
  onRoute: (listener) => on(DevicesEvents.route, (payload) => listener(payload as RouteProgress)),
  link: (id, url, inApp) => invoke(C.link, id, url, inApp) as Promise<void>,
  appLinks: (id, recheck) => invoke(C.appLinks, id, recheck) as Promise<readonly AppLinkState[]>,
  condition: (id, condition) => invoke(C.condition, id, condition) as Promise<void>,
  logBuffers: (id) => invoke(C.logBuffers, id) as Promise<LogBuffers>,
  download: (id, png) => invoke(C.download, id, png) as Promise<{ file: string }>,
  recordStart: (id) => invoke(C.recordStart, id) as Promise<void>,
  recordStop: (id) => invoke(C.recordStop, id) as Promise<{ file: string }>,
  reveal: (file) => invoke(C.reveal, file) as Promise<void>,
  openFlow: (app, file) => invoke(C.openFlow, app, file) as Promise<void>,
  tap: (id, x, y) => invoke(C.tap, id, x, y) as Promise<void>,
  swipe: (id, from, to) => invoke(C.swipe, id, from.x, from.y, to.x, to.y) as Promise<void>,
  type: (id, text) => invoke(C.type, id, text) as Promise<void>,
  key: (id, key) => invoke(C.key, id, key) as Promise<void>,
  orientation: (id) => invoke(C.orientation, id) as Promise<Orientation | null>,
  push: (id, payload) => invoke(C.push, id, payload) as Promise<void>,
  pushPreset: (name) => invoke(C.pushPreset, name) as Promise<string>,
  wirelessScan: () => invoke(C.wirelessScan) as Promise<WirelessScan>,
  wirelessPair: (address, code) => invoke(C.wirelessPair, address, code) as Promise<void>,
  wirelessConnect: (address) => invoke(C.wirelessConnect, address) as Promise<{ deviceId: string | null }>,
  wirelessDisconnect: (id) => invoke(C.wirelessDisconnect, id) as Promise<void>,
  adbRestart: () => invoke(C.adbRestart) as Promise<void>,
  shutdown: (id) => invoke(C.shutdown, id) as Promise<void>,
  wipe: (id) => invoke(C.wipe, id) as Promise<{ address: string }>,
  metroStatus: () => invoke(C.metroStatus) as Promise<MetroStatus>,
  metroStart: (deviceId) => invoke(C.metroStart, deviceId) as Promise<void>,
  metroStop: () => invoke(C.metroStop) as Promise<void>,
  metroConnect: (id, open) => invoke(C.metroConnect, id, open) as Promise<void>,
  onMetroLines: (listener) => on(DevicesEvents.metroLines, (payload) => listener(payload as readonly string[])),
  onMetroEnd: (listener) => on(DevicesEvents.metroEnd, (payload) => listener(payload as number | null)),
});

/** A screen's turn (control.ts `orientation`): quarter turns, 0 to 3. */
export interface Orientation {
  /** From its natural way up. */
  readonly rotation: number;

  /** How far the window turns the screenshot clockwise to show it as it looks (a simulator's never turns). */
  readonly turn: number;
}
