/**
 * Which of the project's apps a device is about, and what identifies that app there
 * (2026-12-01). Until then Devices knew one app, Orbit, by constants: its package, its
 * bundle ids, its process names, its builds' file names. Now each comes from the tab's
 * fluxon.yaml (src/modules/devices/projectApps.ts reads it), so a project's own app is the
 * one installed, started, logged and diagnosed.
 *
 * Pure, with no Node or React: the window picks the same app main does, and the tests
 * hold every case without a device.
 */
import type { DevicePlatform, FormFactor } from '../../shared/types.ts';

/** One of the project's apps, as the Devices tab needs it. Identifiers, not text. */
export interface DeviceApp {
  /** Its key in fluxon.yaml: `phone`, `wear`. */
  readonly key: string;

  /** What it calls itself: Expo's or the pubspec's name, else the project's. */
  readonly name: string;

  /** A Wear OS app, or an Android app whose version codes start a watch's range. */
  readonly watch: boolean;
  readonly framework: string;

  /** The app's own folder (its `root:`), relative to the project: where Metro runs for it. */
  readonly root: string;

  readonly android?: {
    readonly id: string;

    /** Where its APKs land, relative to the project, newest build first wherever it is. */
    readonly outputs: readonly string[];

    /** A debug APK that loads its JavaScript from Metro (Expo, React Native). */
    readonly metro: boolean;
  };

  readonly ios?: {
    readonly id: string;

    /** Its watch app, by Xcode's naming: `<id>.watchkitapp`, built as `<executable>Watch`. */
    readonly watchId: string;

    /** The product and process name: the scheme's. */
    readonly executable: string;
    readonly watchExecutable: string;

    /** The Xcode project's folder, relative to the project, where its own builds go. */
    readonly root: string;
    readonly metro: boolean;
  };

  /** Its own URL scheme (`myapp`), when it declares one. */
  readonly scheme?: string;

  /** The Expo dev client's scheme, `exp+<slug>`, for an Expo app. */
  readonly devClientScheme?: string;
}

/** The device facts that choose an app. */
export type DeviceKind = { readonly platform: DevicePlatform; readonly formFactor: FormFactor };

/**
 * The app a device is about: one with that platform, a watch's on a watch and a phone's on
 * a phone where the project has both (Orbit's phone and Wear apps share one package), else
 * the first with that platform. An iPhone app's watch app counts as the watch's.
 */
export function appForDevice(apps: readonly DeviceApp[], device: DeviceKind): DeviceApp | undefined {
  const watch = device.formFactor === 'watch';

  if (device.platform === 'android') {
    const candidates = apps.filter((app) => app.android);

    return candidates.find((app) => app.watch === watch) ?? candidates[0];
  }

  return apps.find((app) => app.ios);
}

/** The id the app goes by on this device: its package, or the bundle id of the iPhone or watch app. */
export function appIdOn(app: DeviceApp, device: DeviceKind): string | undefined {
  if (device.platform === 'android') {
    return app.android?.id;
  }

  return device.formFactor === 'watch' ? app.ios?.watchId : app.ios?.id;
}

/** The process the app runs as on an iOS simulator. */
export const executableOn = (app: DeviceApp, device: DeviceKind): string | undefined =>
  device.formFactor === 'watch' ? app.ios?.watchExecutable : app.ios?.executable;

/**
 * What an APK under the project is for, and whose: the app whose output folder holds it,
 * or for a file in `dist/` (where a project's own scripts may copy builds), the app its
 * name points at (`-watch-`, `-wear-` for a watch's). A Gradle versionCode at or past a
 * watch app's range start says watch whatever the folder. Undefined: nobody's.
 */
export function androidBuildApp(apps: readonly DeviceApp[], relativePath: string, versionCode?: number, watchFloor?: number): DeviceApp | undefined {
  const path = relativePath.replace(/\\/g, '/');
  const owner = apps.find((app) => app.android?.outputs.some((dir) => path.startsWith(`${dir}/`)));

  if (owner) {
    return owner;
  }

  if (!/^dist\/[^/]+\.apk$/.test(path)) {
    return undefined;
  }

  const named = /[-_.](watch|wear)[-_.]/i.test(path);
  const byCode = versionCode !== undefined && watchFloor !== undefined && versionCode >= watchFloor;
  const watch = named || byCode;
  const android = apps.filter((app) => app.android);

  return android.find((app) => app.watch === watch) ?? (android.length === 1 ? android[0] : undefined);
}

/**
 * What an iOS build is for, and whose, from the product's name and the SDK folder Xcode put
 * it under, which have to agree: `-iphonesimulator` and `-watchsimulator`, and for a real
 * device (2026-12-22) `-iphoneos` and `-watchos`. Which of the two a device takes is
 * fit.ts's `iosTarget`, and the search on the Mac looks under only that one. An app inside another app (a watch app embedded
 * in its phone app's `Watch/` for shipping) is the same binary as its own product beside
 * it, so it is not offered twice.
 */
export function iosBuildApp(apps: readonly DeviceApp[], path: string): { readonly app: DeviceApp; readonly form: FormFactor } | undefined {
  const parts = path.replace(/\\/g, '/').split('/');
  const name = parts.at(-1) ?? '';

  if (parts.slice(0, -1).some((part) => part.endsWith('.app'))) {
    return undefined;
  }

  const sdk = parts.slice(0, -1).findLast((part) => /-(iphone|watch)(simulator|os)$/.test(part));

  for (const app of apps) {
    if (!app.ios) {
      continue;
    }

    if (name === `${app.ios.executable}.app` && /-iphone(simulator|os)$/.test(sdk ?? '')) {
      return { app, form: 'phone' };
    }

    if (name === `${app.ios.watchExecutable}.app` && /-watch(simulator|os)$/.test(sdk ?? '')) {
      return { app, form: 'watch' };
    }
  }

  return undefined;
}

/** A Mac crash report's file name for one of the app's processes: `MyApp-2026-12-01-101010.ips`. */
export function crashFileMatches(apps: readonly DeviceApp[], file: string): boolean {
  const names = apps.flatMap((app) => (app.ios ? [app.ios.executable, app.ios.watchExecutable] : []));
  const stem = /^(.+?)-[0-9-]+(\.ips)?$/.exec(file)?.[1];

  return stem !== undefined && names.includes(stem);
}

/**
 * Whether a build's own id is the app's (2026-12-04): Gradle's applicationId beside an
 * APK, a simulator .app's CFBundleIdentifier. The id may carry a suffix of the app's
 * (`.debug`), never be another's: two projects' apps can share a scheme or an output
 * folder's name, and DerivedData holds every project's builds. An unknown id, undefined,
 * says nothing either way.
 */
export const idBelongs = (expected: string, actual: string | undefined): boolean =>
  actual === undefined || actual === expected || actual.startsWith(`${expected}.`);

/**
 * The simulator builds the Mac listed, one per line: `<mtime> <bundle id or -> <path>`.
 * Each is the project's app's whose product it is (`iosBuildApp`), and whose bundle id it
 * carries: a `-` (no Info.plist read) is nobody's, since such a bundle won't install.
 */
export function simulatorBuildLines(apps: readonly DeviceApp[], listed: string): { readonly path: string; readonly modified: number; readonly app: DeviceApp; readonly form: FormFactor }[] {
  return listed.split('\n').flatMap((line) => {
    const match = /^(\d+) (\S+) (.+)$/.exec(line.trim());
    const path = match?.[3];
    const found = path ? iosBuildApp(apps, path) : undefined;

    if (!match || !path || !found || match[2] === '-') {
      return [];
    }

    const expected = found.form === 'watch' ? found.app.ios?.watchId : found.app.ios?.id;

    return expected !== undefined && idBelongs(expected, match[2]) ? [{ path, modified: Number(match[1]) * 1000, app: found.app, form: found.form }] : [];
  });
}
