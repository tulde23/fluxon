/**
 * The tab's apps for the Devices tab, read from its fluxon.yaml (2026-12-01), with what
 * the file doesn't say read from the apps themselves: an Expo app's name, URL scheme and
 * dev client scheme from its app.json, a Flutter app's name from its pubspec.
 *
 * Read afresh each time: a fluxon.yaml changes rarely, and a stale answer here would put
 * a build on the wrong device.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '../../engine/repo.ts';
import { type App, type DevicesExtras, ProjectFileName, readProject } from '../../project/project.ts';
import { describeFlows } from '../../project/maestro.ts';
import type { DevicesConfig } from './api.ts';
import { appForDevice, appIdOn, type DeviceApp, type DeviceKind, executableOn } from './deviceApps.ts';

/** A Wear app's version codes start here or past it (Orbit's 100000): the watch's range. */
export const WatchCodeFloor = 100_000;

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as unknown;

    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const field = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), value);

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

const under = (root: string, path: string): string => (root === '.' ? path : `${root}/${path}`);

/** One fluxon.yaml app as the Devices tab sees it. */
export function deviceAppOf(app: App, dir: string, projectName: string): DeviceApp {
  const expo = app.framework === 'expo' ? field(readJson(join(dir, app.root, 'app.json')), 'expo') : undefined;
  const pubspecName = app.framework === 'flutter' ? /^name:\s*(\S+)/m.exec(readText(join(dir, app.root, 'pubspec.yaml')) ?? '')?.[1] : undefined;
  const scheme = Array.isArray(field(expo, 'scheme')) ? text((field(expo, 'scheme') as unknown[])[0]) : text(field(expo, 'scheme'));
  const slug = text(field(expo, 'slug'));
  const metro = app.framework === 'expo' || app.framework === 'react-native';
  const watch = Boolean(app.android && app.android.versionCodeBase >= WatchCodeFloor) || /(^|[/-])(wear|watch)($|[/-])/i.test(`${app.key}/${app.root}`);

  // Gradle writes into the module's build folder; Flutter moves it beside the pubspec.
  const outputs = app.android
    ? app.framework === 'flutter'
      ? [under(app.root, `build/${app.android.module}/outputs`)]
      : [under(app.android.root, `${app.android.module}/build/outputs`)]
    : [];

  return {
    key: app.key,
    root: app.root,
    name: text(field(expo, 'name')) ?? pubspecName ?? projectName,
    watch,
    framework: app.framework,
    ...(app.android ? { android: { id: app.android.id, outputs, metro } } : {}),
    ...(app.ios
      ? {
          ios: {
            id: app.ios.id,
            watchId: `${app.ios.id}.watchkitapp`,
            executable: app.ios.scheme,
            watchExecutable: `${app.ios.scheme}Watch`,
            root: app.ios.root,
            metro,
          },
        }
      : {}),
    ...(scheme ? { scheme } : {}),
    ...(slug ? { devClientScheme: `exp+${slug}` } : {}),
  };
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** The tab's apps and its Devices extras; none for a folder with no fluxon.yaml or one with errors. */
export function projectApps(): { readonly apps: readonly DeviceApp[]; readonly extras: DevicesExtras; readonly tests: DevicesConfig['tests']; readonly dir?: string } {
  const none = { apps: [], tests: [], extras: { links: [], pushes: [], typing: [] } };
  let dir: string;

  try {
    dir = repoRoot();
  } catch {
    return none;
  }

  const file = join(dir, ProjectFileName);

  if (!existsSync(file)) {
    return none;
  }

  const project = readProject(file).project;

  if (!project) {
    return none;
  }

  const tests = project.apps.flatMap((app) =>
    app.tests === undefined
      ? []
      : [{ app: app.key, folder: app.tests, flows: describeFlows(join(dir, app.tests)), ...(app.screenshots !== undefined ? { screenshots: app.screenshots } : {}) }],
  );

  return { apps: project.apps.map((app) => deviceAppOf(app, dir, project.name)), extras: project.devices, tests, dir };
}

/** A name that may go into a shell line or a log predicate: a scheme's, a product's. */
export const SafeName = /^[A-Za-z0-9._-]{1,80}$/;

/**
 * The tab's app on this device and the id it goes by there, or an error saying why there
 * is none: a project with no fluxon.yaml, or none of its apps for this platform.
 */
export function appOn(device: DeviceKind): { readonly app: DeviceApp; readonly id: string } {
  const { apps } = projectApps();
  const app = appForDevice(apps, device);
  const id = app ? appIdOn(app, device) : undefined;

  if (!app || !id) {
    throw new Error(
      apps.length === 0
        ? "This tab's project has no fluxon.yaml with apps in it, so Fluxon doesn't know which app to work with."
        : `None of this project's apps runs on ${device.platform === 'android' ? 'Android' : 'iOS'}.`,
    );
  }

  return { app, id };
}

/** The process an app runs as on a simulator, checked fit for a predicate or a shell line. */
export function safeExecutable(app: DeviceApp, device: DeviceKind): string {
  const name = executableOn(app, device);

  if (!name || !SafeName.test(name)) {
    throw new Error(`The iOS scheme "${name ?? ''}" can't name a process here: letters, digits, dots, dashes and underscores only.`);
  }

  return name;
}
