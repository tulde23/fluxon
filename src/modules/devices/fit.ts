/**
 * Which build can go on which device, decided from what each is for and never from
 * which list it happened to be found in.
 *
 * Pure, with no Node or React, so the window can word an empty list from the same
 * answer main filtered by, and the tests can hold every case without a device.
 */
import type Devices from '../../../locales/en-US/devices.json';
import type { Translate } from '../../shared/i18n.ts';
import type { Device, DevicePlatform, FormFactor } from '../../shared/types.ts';
import type { Build } from './api.ts';

/**
 * Where the Wear app's versionCodes start: phone and watch share one Play listing, so
 * the watch's are kept apart by range. The same number as `WearVersionCodeFloor` in
 * `tools/orbit-cli/lib/storenumbers.mjs`, which `orb build bundle watch` relies on;
 * they are different toolchains and cannot share it.
 */
export const WearVersionCodeFloor = 100_000;

/**
 * What an Android build is for, from the path under the repository (never the
 * absolute one, where a worktree called `orbit-watch-…` would make every build a watch's) and,
 * when Gradle's `output-metadata.json` beside it says, its versionCode.
 *
 * The versionCode wins where it is known, because it is what Play itself goes by.
 * Otherwise the name `orb build` gives what it copies to `dist/`, then the Gradle
 * project it came out of. Null is a build nothing here can place, which is offered
 * to nobody rather than guessed onto somebody's phone.
 */
export function androidBuildForm(relativePath: string, versionCode?: number): FormFactor | null {
  if (versionCode !== undefined && Number.isSafeInteger(versionCode) && versionCode > 0) {
    return versionCode >= WearVersionCodeFloor ? 'watch' : 'phone';
  }

  const path = relativePath.replace(/\\/g, '/');

  if (/^dist\/orbit-watch-[^/]*\.apk$/.test(path) || path.startsWith('watch/wear/')) {
    return 'watch';
  }

  if (/^dist\/orbit-phone-[^/]*\.apk$/.test(path) || path.startsWith('client/android/')) {
    return 'phone';
  }

  return null;
}

/**
 * What a simulator build is for, from the SDK directory Xcode put it under and the
 * product's name, which have to agree.
 *
 * An app inside another app is the watch app embedded in `Orbit.app/Watch/` for
 * shipping: the same binary as its own product beside it, so it is not offered twice.
 */
export function iosBuildForm(path: string): FormFactor | null {
  const parts = path.replace(/\\/g, '/').split('/');
  const name = parts.at(-1);

  if (parts.slice(0, -1).some((part) => part.endsWith('.app'))) {
    return null;
  }

  const sdk = parts.slice(0, -1).findLast((part) => /-(iphone|watch)simulator$/.test(part));

  if (name === 'Orbit.app' && sdk?.endsWith('-iphonesimulator')) {
    return 'phone';
  }

  if (name === 'OrbitWatch.app' && sdk?.endsWith('-watchsimulator')) {
    return 'watch';
  }

  return null;
}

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
 * The build a device takes, or null for one Orbit has none for: a simulator whose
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
export function buildFits(build: Pick<Build, 'machine' | 'platform' | 'formFactor'>, device: Pick<Device, 'machine' | 'platform' | 'formFactor' | 'os'>): boolean {
  const takes = deviceTakes(device);

  return takes !== null && build.machine === device.machine && build.platform === takes.platform && build.formFactor === takes.form;
}

/**
 * Why the list is empty, for the window and the CLI alike: which kind of build this
 * device would take and what makes one, so an empty list never reads as a fault.
 */
export function noBuildWords(t: Translate<typeof Devices>, device: Pick<Device, 'platform' | 'formFactor' | 'os'>): string {
  const takes = deviceTakes(device);

  return takes ? t(`noBuilds.${takes.platform}.${takes.form}`) : t('noBuilds.none', { os: device.os ?? '' });
}
