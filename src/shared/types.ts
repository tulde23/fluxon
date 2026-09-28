/**
 * The shapes that cross from the engine to the window. Data only: no text meant for a
 * person, which the window looks up in its locale file (see src/shared/i18n.ts).
 */

/** Where a device is: this PC, or the MacBook reached over SSH. */
export type MachineId = 'local' | 'mac';

export interface MachineStatus {
  readonly id: MachineId;
  readonly reachable: boolean;

  /** Why it could not be reached, verbatim from ssh or the tool, for the details line. */
  readonly error?: string;
}

/**
 * Physical, deliberately its own kind and never inferred from a name.
 *
 * Issue #75 exists because `expo run:android --device Pixel_10_Pro` matched a phone
 * whose model name is the same string as the emulator's, and installed a Metro build
 * over somebody's daily driver. A physical device is told apart by its serial (an
 * emulator's is `emulator-NNNN`), and the window shows it in a colour of its own.
 */
export type DeviceKind = 'emulator' | 'simulator' | 'physical';

export type DevicePlatform = 'android' | 'ios';

export type DeviceState = 'running' | 'shutdown' | 'booting' | 'offline' | 'unauthorized';

export interface Device {
  /**
   * Stable across refreshes: `local:serial:emulator-5554`, `local:avd:Pixel_10_Pro`,
   * `mac:sim:<udid>`. What the window sends back to act on, never a display name.
   */
  readonly id: string;
  readonly machine: MachineId;
  readonly platform: DevicePlatform;
  readonly kind: DeviceKind;

  /** The AVD name, the simulator name, or the phone's model. For reading, not addressing. */
  readonly name: string;
  readonly state: DeviceState;

  /** adb serial for Android, simulator UDID for iOS: the only thing anything is addressed by. */
  readonly address?: string;

  /** An emulator that is running also names the AVD it came from. */
  readonly avd?: string;

  /** "iOS 26.5", "API 36": from the runtime, when known. */
  readonly os?: string;
}

export interface DeviceList {
  readonly machines: readonly MachineStatus[];
  readonly devices: readonly Device[];
}

export type CheckStatus = 'ok' | 'missing' | 'warn';

/**
 * One doctor line. `id` selects the wording in the window's locale file; `value` is a
 * fact to show beside it (a version, a count, a path), never a sentence.
 */
export interface Check {
  readonly machine: MachineId;
  readonly id: CheckId;
  readonly status: CheckStatus;
  readonly value?: string;
}

export type CheckId =
  | 'adb'
  | 'emulator'
  | 'avds'
  | 'ssh'
  | 'xcode'
  | 'simulators'
  | 'macAdb'
  | 'macRepo';

/** What the preload bridge offers the window, and nothing more. */
export interface OrbInsightsApi {
  listDevices(): Promise<DeviceList>;
  boot(deviceId: string): Promise<{ address: string }>;

  /** A PNG, base64-encoded so it can cross the bridge as a string. */
  screenshot(deviceId: string): Promise<string>;
  doctor(): Promise<readonly Check[]>;
}
