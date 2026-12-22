/**
 * Which build can go on which device, decided from what each is for and never from
 * which list it happened to be found in. Whose app a build is, is deviceApps.ts's
 * (2026-12-01); this file is the device's side.
 *
 * Pure, with no Node or React, so the window can word an empty list from the same
 * answer main filtered by, and the tests can hold every case without a device.
 */
import type Devices from '../../../locales/en-US/devices.json';
import type { Translate } from '../../shared/i18n.ts';
import type { Device, DevicePlatform, FormFactor } from '../../shared/types.ts';
import type { Build } from './api.ts';

/** What a running or stopped Android device says about itself, and its names. */
export interface AndroidFacts {
  /** `ro.build.characteristics` holds `watch`; undefined when it could not be asked. */
  readonly watch?: boolean;
  readonly product?: string;
  readonly avd?: string;
  readonly model?: string;
}

/**
 * Whether an Android device is a watch: its own answer first, the names only for one
 * that could not be asked (stopped, offline, or a getprop that timed out over Wi-Fi).
 * An emulator image calls itself `sdk_gwear` or `Wear_…`, a Pixel Watch's model is
 * `Pixel_Watch_2`.
 */
export function androidFormFactor(facts: AndroidFacts): FormFactor {
  const named = /wear|watch/i.test([facts.product, facts.avd, facts.model].filter(Boolean).join(' '));

  return (facts.watch ?? named) ? 'watch' : 'phone';
}

/**
 * The build a device takes, or null for one no app has a build for: a simulator whose
 * runtime is tvOS or visionOS is listed beside the iPhones, and an iPhone build would
 * install there and mean nothing.
 */
export function deviceTakes(device: Pick<Device, 'platform' | 'formFactor' | 'os'>): { platform: DevicePlatform; form: FormFactor } | null {
  if (device.platform === 'ios' && device.os !== undefined && !/^(iOS|watchOS) /.test(device.os)) {
    return null;
  }

  return { platform: device.platform, form: device.formFactor };
}

/**
 * Whether a build can go on a device: the same platform, the same form (a Wear APK
 * never on a phone, a phone APK never on a watch, an iPhone app never on a watch
 * simulator), and on the machine the device is on, since adb and simctl install a path
 * on their own machine.
 */
export function buildFits(
  build: Pick<Build, 'machine' | 'platform' | 'formFactor' | 'iosTarget'>,
  device: Pick<Device, 'machine' | 'platform' | 'formFactor' | 'os'> & Partial<Pick<Device, 'kind'>>,
): boolean {
  const takes = deviceTakes(device);

  return (
    takes !== null
    && build.machine === device.machine
    && build.platform === takes.platform
    && build.formFactor === takes.form
    // An iOS build is for the simulator or for a real device, and never goes on the other
    // (2026-12-22): a simulator .app is built for another platform, and a device's must be signed.
    && (build.platform !== 'ios' || (build.iosTarget ?? 'simulator') === iosTarget(device))
  );
}

/** Which iOS build a device takes: a physical iPhone or iPad a device build, anything else a simulator's. */
export const iosTarget = (device: Partial<Pick<Device, 'kind'>>): 'simulator' | 'device' => (device.kind === 'physical' ? 'device' : 'simulator');

/**
 * Why the list is empty, for the window and the CLI alike: which kind of build this
 * device would take and what makes one, so an empty list never reads as a fault.
 */
export function noBuildWords(t: Translate<typeof Devices>, device: Pick<Device, 'platform' | 'formFactor' | 'os'> & Partial<Pick<Device, 'kind'>>, app?: string): string {
  const takes = deviceTakes(device);
  const named: Record<string, string> = app ? { app } : {};

  if (takes?.platform === 'ios' && iosTarget(device) === 'device') {
    return t('noBuilds.ios.device', named);
  }

  return takes ? t(`noBuilds.${takes.platform}.${takes.form}`, named) : t('noBuilds.none', { os: device.os ?? '', ...named });
}
