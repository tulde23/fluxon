/**
 * `fluxon init`: a first `fluxon.yaml`, from the apps found in a repository.
 *
 * It reads what the project already says about itself (an Expo app's `app.json`, a
 * Flutter app's `pubspec.yaml`, a
 * Gradle module's `applicationId`, an Xcode project's bundle id) and writes it down, so
 * the file starts out right rather than as a form to fill in. What it cannot find, such
 * as where the signing keys are kept, it leaves as commented lines, and `fluxon project`
 * then says what is still missing.
 *
 * It never reads a secret, and never looks inside `node_modules`, build output or a
 * generated native folder it has already claimed for an Expo or React Native app.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { parse } from 'yaml';

import type ProjectText from '../../locales/en-US/project.json';
import type { Translate } from '../shared/i18n.ts';
import type { MacFindings } from './probe.ts';
import { type Framework, ProjectFileName, SchemaVersion } from './project.ts';

export interface DetectedAndroid {
  /** Only when it is not the framework's default (`android`, or `.` for a native app). */
  readonly root?: string;
  readonly module?: string;
  readonly id?: string;
  readonly versionCodeBase?: number;

  /** Keylo items the setup steps chose (2026-12-01): the upload key, and the Play key with its track. */
  readonly signingKeylo?: string;
  readonly playKeylo?: string;
}

export interface DetectedIos {
  readonly root?: string;
  readonly scheme?: string;
  readonly id?: string;

  /** The team, when the Mac named exactly one; `teams` when it named several. */
  readonly team?: string;
  readonly teams?: readonly string[];

  /** App Store Connect keys found on the Mac, by `~/` path. */
  readonly appStoreKeys?: readonly { readonly id: string; readonly path: string }[];

  /**
   * The App Store Connect variables the app's env file on the Mac sets, by name, and
   * the file: `client/.env.local`, `ASC_KEY_PATH`. Each part is there only if found.
   */
  readonly appStoreEnv?: { readonly file: string; readonly key?: string; readonly keyId?: string; readonly issuer?: string };

  /** The Keylo item holding the App Store Connect key, chosen in the setup steps: beats what the Mac found. */
  readonly appStoreKeylo?: string;
}

export interface DetectedApp {
  readonly key: string;
  readonly framework: Framework;

  /** Relative to the repository, with forward slashes. */
  readonly root: string;
  readonly android?: DetectedAndroid;
  readonly ios?: DetectedIos;

  /** Where its marketing version is written, in `versions.marketing`'s form. */
  readonly version?: string;

  /** What the app calls itself: Expo's `name`, or package.json's. */
  readonly name?: string;
}

/** How deep to look: Orbit's apps are at `client` and `watch/wear`. */
const MaxDepth = 4;

const Skipped = new Set(['node_modules', '.git', 'build', 'dist', 'out', 'Pods', 'DerivedData', '.gradle', '.expo', '.next', 'vendor', 'coverage']);

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as unknown;

    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

const field = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), value);

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

function dependsOn(pkg: Record<string, unknown> | undefined, name: string): boolean {
  return ['dependencies', 'devDependencies'].some((key) => typeof field(pkg, key, name) === 'string');
}

/**
 * A Flutter app's pubspec.yaml, read: one whose dependencies include the Flutter SDK
 * (`flutter: { sdk: flutter }`). Undefined for any other folder.
 */
function flutterPubspec(folder: string): { readonly name?: unknown; readonly version?: unknown } | undefined {
  const source = readText(join(folder, 'pubspec.yaml'));

  if (source === undefined) {
    return undefined;
  }

  try {
    const pubspec = parse(source) as unknown;

    return field(pubspec, 'dependencies', 'flutter', 'sdk') === 'flutter' ? (pubspec as { name?: unknown; version?: unknown }) : undefined;
  } catch {
    return undefined;
  }
}

function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !Skipped.has(entry.name) && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

const gradleFile = (dir: string): string | undefined => ['build.gradle.kts', 'build.gradle'].map((name) => join(dir, name)).find(existsSync);

/** The Gradle module that applies the Android application plugin: `app`, usually. */
function appModule(project: string): string | undefined {
  const candidates = ['app', ...subfolders(project).filter((name) => name !== 'app')];

  return candidates.find((name) => {
    const file = gradleFile(join(project, name));

    return file !== undefined && /com\.android\.application|androidApplication/.test(readText(file) ?? '');
  });
}

export const applicationIdIn = (gradle: string): string | undefined => /applicationId\s*=?\s*["']([^"']+)["']/.exec(gradle)?.[1];

const versionCodeIn = (gradle: string): number | undefined => {
  const found = /versionCode\s*=?\s*(\d+)/.exec(gradle)?.[1];

  return found === undefined ? undefined : Number(found);
};

/**
 * A version code of 100000 or more is an app counting from a base, as a Wear app beside
 * a phone does, and its base is the power of ten below it.
 */
const baseOf = (code: number | undefined): number | undefined => (code !== undefined && code >= 100_000 ? 10 ** Math.floor(Math.log10(code)) : undefined);

function androidAt(project: string): DetectedAndroid {
  const module = appModule(project);
  const gradle = module ? readText(gradleFile(join(project, module)) ?? '') : undefined;
  const id = gradle ? applicationIdIn(gradle) : undefined;
  const versionCodeBase = gradle ? baseOf(versionCodeIn(gradle)) : undefined;

  return { ...(module && module !== 'app' ? { module } : {}), ...(id ? { id } : {}), ...(versionCodeBase ? { versionCodeBase } : {}) };
}

/**
 * The app's bundle id in an Xcode project: the `PRODUCT_BUNDLE_IDENTIFIER` that is a
 * literal and the shortest, since the tests' and extensions' ids extend the app's.
 */
export function bundleIdIn(pbxproj: string): string | undefined {
  const ids = [...pbxproj.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = "?([A-Za-z0-9.-]+)"?;/g)].map((match) => match[1] ?? '').filter(Boolean);

  return ids.sort((a, b) => a.length - b.length)[0];
}

function iosAt(folder: string): DetectedIos {
  const names = (() => {
    try {
      return readdirSync(folder);
    } catch {
      return [];
    }
  })();
  const project = names.find((name) => name.endsWith('.xcodeproj'));
  const workspace = names.find((name) => name.endsWith('.xcworkspace'));
  const scheme = (workspace ?? project)?.replace(/\.(xcworkspace|xcodeproj)$/, '');
  const id = project ? bundleIdIn(readText(join(folder, project, 'project.pbxproj')) ?? '') : undefined;

  return { ...(scheme ? { scheme } : {}), ...(id ? { id } : {}) };
}

/**
 * The key an app gets: its folder's name, made into a name `fluxon.yaml` takes. An app at
 * the repository's root goes by its own name instead, since the folder's is whatever the
 * checkout was cloned as (a worktree's branch, or a name the repository had before).
 */
function keyFor(root: string, taken: Set<string>, project: string, own?: string): string {
  const base = (root === '.' ? (own ?? project) : basename(root)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 32) || 'app';
  let key = base;

  for (let n = 2; taken.has(key); n++) {
    key = `${base}-${n}`;
  }

  taken.add(key);

  return key;
}

/** Expo names its generated Xcode project after the app's name, without what Xcode refuses. */
const expoScheme = (name: string | undefined): string | undefined => text(name?.normalize('NFD').replace(/[^A-Za-z0-9]/g, ''));

/**
 * The project's name for `fluxon.yaml`: what its first app with a name calls itself,
 * else the folder's, which may be only what this checkout was cloned as.
 */
export const projectNameOf = (apps: readonly DetectedApp[], folder: string): string => apps.find((app) => app.name)?.name ?? basename(folder);

/** Every app under `dir`, in the order a person reading the tree would meet them. */
export function detectApps(dir: string): DetectedApp[] {
  const apps: DetectedApp[] = [];
  const taken = new Set<string>();
  const project = basename(dir);

  const visit = (relative: string, depth: number): void => {
    const folder = relative === '.' ? dir : join(dir, relative);
    const pkg = readJson(join(folder, 'package.json'));
    const at = (name: string) => (relative === '.' ? name : `${relative}/${name}`);
    const claimed = new Set<string>();

    const pubspec = flutterPubspec(folder);

    if (pubspec) {
      const own = text(pubspec.name);
      const android = existsSync(join(folder, 'android')) ? androidAt(join(folder, 'android')) : undefined;
      const ios = existsSync(join(folder, 'ios')) ? iosAt(join(folder, 'ios')) : undefined;

      // A plugin or package has the same pubspec, but no app module or Xcode project of its own.
      if (android?.id || ios?.scheme) {
        apps.push({
          key: keyFor(relative, taken, project, own),
          ...(own ? { name: own } : {}),
          framework: 'flutter',
          root: relative,
          ...(android?.id ? { android } : {}),
          ...(ios?.scheme ? { ios } : {}),
          ...(pubspec.version ? { version: at('pubspec.yaml') } : {}),
        });

        // Its android, ios, macos and other platform folders are its own, never separate apps.
        return;
      }
    }

    if (dependsOn(pkg, 'expo') &&(existsSync(join(folder, 'app.json')) || ['app.config.js', 'app.config.ts'].some((name) => existsSync(join(folder, name))))) {
      const expo = field(readJson(join(folder, 'app.json')), 'expo');
      const androidId = text(field(expo, 'android', 'package'));
      const iosId = text(field(expo, 'ios', 'bundleIdentifier'));
      const native = existsSync(join(folder, 'ios')) ? iosAt(join(folder, 'ios')) : {};
      const scheme = native.scheme ?? expoScheme(text(field(expo, 'name')));
      const own = text(field(expo, 'name')) ?? text(field(pkg, 'name'));

      apps.push({
        key: keyFor(relative, taken, project, own),
        ...(own ? { name: own } : {}),
        framework: 'expo',
        root: relative,
        android: androidId ? { id: androidId } : {},
        ios: { ...(scheme ? { scheme } : {}), ...(iosId ? { id: iosId } : {}) },
        ...(text(field(expo, 'version')) ? { version: `${at('app.json')}#expo.version` } : {}),
      });
      claimed.add('android').add('ios');
    } else if (dependsOn(pkg, 'react-native') && (existsSync(join(folder, 'android')) || existsSync(join(folder, 'ios')))) {
      const own = text(field(pkg, 'name'));

      apps.push({
        key: keyFor(relative, taken, project, own),
        ...(own ? { name: own } : {}),
        framework: 'react-native',
        root: relative,
        ...(existsSync(join(folder, 'android')) ? { android: androidAt(join(folder, 'android')) } : {}),
        ...(existsSync(join(folder, 'ios')) ? { ios: iosAt(join(folder, 'ios')) } : {}),
        ...(typeof field(pkg, 'version') === 'string' ? { version: `${at('package.json')}#version` } : {}),
      });
      claimed.add('android').add('ios');
    } else if (existsSync(join(folder, 'gradlew')) && ['settings.gradle.kts', 'settings.gradle'].some((name) => existsSync(join(folder, name)))) {
      const android = androidAt(folder);
      const module = appModule(folder);

      if (module) {
        const gradle = gradleFile(join(folder, module));

        apps.push({
          key: keyFor(relative, taken, project),
          framework: 'android',
          root: relative,
          android,
          ...(gradle && /versionName\s*=?\s*["']/.test(readText(gradle) ?? '') ? { version: at(`${module}/${basename(gradle)}`) } : {}),
        });
      }

      // A Gradle project's modules are its own, never separate apps.
      return;
    } else if (readdirSafe(folder).some((name) => name.endsWith('.xcodeproj'))) {
      apps.push({ key: keyFor(relative, taken, project), framework: 'ios', root: relative, ios: iosAt(folder) });

      return;
    }

    if (depth >= MaxDepth) {
      return;
    }

    for (const name of subfolders(folder)) {
      if (!claimed.has(name)) {
        visit(at(name), depth + 1);
      }
    }
  };

  visit('.', 0);

  return apps;
}

/** What the setup steps offer for fluxon.yaml's `devices:` block, and what `init` writes there. */
export interface DetectedDevices {
  readonly links?: readonly { readonly name: string; readonly url: string }[];
  readonly pushes?: readonly { readonly name: string; readonly file: string }[];
  readonly typing?: readonly string[];
  readonly wear?: { readonly phone?: string; readonly watch?: string };
}

/** Every `wear.xml` under a folder, a few levels down (Gradle's `src/main/res/values/`). */
function wearXmlUnder(folder: string, depth = 6): string[] {
  return readdirSafe(folder).flatMap((name) => {
    const path = join(folder, name);

    if (Skipped.has(name) || name.startsWith('.')) {
      return [];
    }

    if (name === 'wear.xml' && folder.replace(/\\/g, '/').endsWith('/values')) {
      return [path];
    }

    try {
      return depth > 0 && statSync(path).isDirectory() ? wearXmlUnder(path, depth - 1) : [];
    } catch {
      return [];
    }
  });
}

/**
 * The Wear OS capabilities the apps declare (`android_wear_capabilities` in a wear.xml),
 * which the Devices tab's watch link goes by: a watch app's as the watch's, another's as
 * the phone's. A watch app is a Wear version-code range or a folder named like one.
 */
export function detectWear(dir: string, apps: readonly DetectedApp[]): { readonly phone?: string; readonly watch?: string } {
  const found: { phone?: string; watch?: string } = {};

  for (const app of apps) {
    if (!app.android) {
      continue;
    }

    const watch = (app.android.versionCodeBase ?? 0) >= 100_000 || /(^|[/-])(wear|watch)($|[/-])/i.test(`${app.key}/${app.root}`);
    const androidRoot = join(dir, app.root, app.framework === 'android' ? '.' : 'android');

    for (const file of wearXmlUnder(androidRoot)) {
      const xml = readText(file) ?? '';
      const block = /<string-array\s+name="android_wear_capabilities"[^>]*>([\s\S]*?)<\/string-array>/.exec(xml)?.[1] ?? '';
      const first = /<item>\s*([A-Za-z0-9_.-]+)\s*<\/item>/.exec(block)?.[1];

      if (first) {
        found[watch ? 'watch' : 'phone'] ??= first;
      }
    }
  }

  return found;
}

/** A name or a value as YAML writes it, quoted when it must be (a URL's colon, a space). */
const yamlText = (value: string): string => (/^[A-Za-z0-9._/#-]+$/.test(value) ? value : JSON.stringify(value));

/** The `devices:` block's lines, or none when there is nothing in it. */
function devicesLines(devices: DetectedDevices): string[] {
  const lines: string[] = [];

  if (devices.links?.length) {
    lines.push('  links:', ...devices.links.map((link) => `    ${yamlText(link.name)}: ${yamlText(link.url)}`));
  }

  if (devices.pushes?.length) {
    lines.push('  pushes:', ...devices.pushes.map((push) => `    ${yamlText(push.name)}: ${yamlText(push.file)}`));
  }

  if (devices.typing?.length) {
    lines.push('  typing:', ...devices.typing.map((item) => `    - ${yamlText(item)}`));
  }

  if (devices.wear?.phone || devices.wear?.watch) {
    lines.push(`  wear: { ${[devices.wear.phone ? `phone: ${devices.wear.phone}` : '', devices.wear.watch ? `watch: ${devices.wear.watch}` : ''].filter(Boolean).join(', ')} }`);
  }

  return lines.length > 0 ? ['', 'devices:', ...lines] : [];
}

/** The usual names of App Store Connect's three parts in an env file: `ASC_KEY_PATH`, `APP_STORE_CONNECT_ISSUER_ID`. */
const AppStoreEnv = {
  key: /^(ASC|APP_STORE_CONNECT|APPSTORE)_.*(KEY_PATH|KEY_FILE|P8)/,
  keyId: /^(ASC|APP_STORE_CONNECT|APPSTORE)_.*KEY_ID$/,
  issuer: /^(ASC|APP_STORE_CONNECT|APPSTORE)_.*ISSUER/,
};

const dropUndefined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as T;

/**
 * The apps with what the Mac saw added. The Mac's generated project beats a scheme
 * guessed from an Expo app's name; anything found here first stays.
 */
export function withMac(apps: readonly DetectedApp[], mac: MacFindings): DetectedApp[] {
  return apps.map((app) => {
    if (!app.ios) {
      return app;
    }

    const seen = mac.apps[app.root];
    const local = app.ios;
    const scheme = (app.framework === 'expo' ? (seen?.scheme ?? local.scheme) : (local.scheme ?? seen?.scheme)) || undefined;
    const id = local.id ?? [...(seen?.bundleIds ?? [])].sort((a, b) => a.length - b.length)[0];
    const fromProject = seen?.teams ?? [];
    const teams = fromProject.length > 0 ? fromProject : mac.distributionTeams;
    const appStoreEnv = Object.entries(seen?.envNames ?? {})
      .map(([file, names]) => ({
        file: `${app.root === '.' ? '' : `${app.root}/`}${file}`,
        key: names.find((name) => AppStoreEnv.key.test(name)),
        keyId: names.find((name) => AppStoreEnv.keyId.test(name)),
        issuer: names.find((name) => AppStoreEnv.issuer.test(name)),
      }))
      .find((found) => found.key || found.keyId || found.issuer);

    return {
      ...app,
      ios: {
        ...local,
        ...(scheme ? { scheme } : {}),
        ...(id ? { id } : {}),
        ...(teams.length === 1 ? { team: teams[0] } : teams.length > 1 ? { teams } : {}),
        ...(mac.appStoreKeys.length > 0 ? { appStoreKeys: mac.appStoreKeys } : {}),
        ...(appStoreEnv ? { appStoreEnv: dropUndefined(appStoreEnv) } : {}),
      },
    };
  });
}

function readdirSafe(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * The `appStore` line. Written live when every part is found: the app's own variables
 * on the Mac, or a key file plus whatever of its key id and issuer they hold. Otherwise
 * a commented line with what was found filled in, saying what's left.
 */
function appStoreLines(ios: DetectedIos, t: Translate<typeof ProjectText>): string[] {
  const env = ios.appStoreEnv;
  const file = ios.appStoreKeys?.[0];
  const key = env?.key ? `env:${env.key}` : file ? `file:${file.path}` : undefined;
  const keyId = env?.keyId ? `env:${env.keyId}` : file && !env?.key ? file.id : undefined;
  const issuer = env?.issuer ? `env:${env.issuer}` : undefined;
  const where = env ? t('init.appStoreEnv', { file: env.file }) : file ? t('init.appStoreFound') : '';
  const others = (ios.appStoreKeys?.length ?? 0) > 1 && !env?.key ? t('init.otherKeys', { ids: ios.appStoreKeys?.map((found) => found.id).join(', ') ?? '' }) : '';

  if (key && keyId && issuer) {
    return [`      appStore: { key: ${key}, keyId: ${keyId}, issuer: ${issuer} }   # ${where}${others}`];
  }

  if (key || keyId || issuer) {
    return [`      # appStore: { key: ${key ?? '<key>'}, keyId: ${keyId ?? '<key id>'}, issuer: ${issuer ?? '<issuer id>'} }   # ${where} ${t('init.fillRest')}${others}`];
  }

  return [`      # appStore: keylo:<name>   # ${t('init.appStore')}`];
}

/** A value as YAML writes it: plain when that reads the same, quoted otherwise. */
const scalar = (value: string | number): string => (typeof value === 'number' || /^[A-Za-z0-9._/#-]+$/.test(value) ? String(value) : JSON.stringify(value));

/**
 * The file `fluxon init` writes, with a comment beside whatever it could not find. The
 * comments are the only prose in it, and come from `locales/en-US/project.json`.
 */
export function initText(
  name: string,
  apps: readonly DetectedApp[],
  t: Translate<typeof ProjectText>,
  versions: { readonly marketing?: string; readonly numbers?: 'store' | 'file'; readonly devices?: DetectedDevices } = {},
): string {
  const lines: string[] = [`# ${t('init.header', { file: ProjectFileName })}`, `fluxon: ${SchemaVersion}`, `name: ${scalar(name)}`, '', 'apps:'];
  const todo = (indent: string, line: string, note: string) => lines.push(`${indent}# ${line}   # ${note}`);

  for (const app of apps) {
    lines.push(`  ${app.key}:`, `    framework: ${app.framework}`, `    root: ${scalar(app.root)}`);

    if (app.android) {
      lines.push('    android:');

      if (app.android.root) {
        lines.push(`      root: ${scalar(app.android.root)}`);
      }

      if (app.android.module) {
        lines.push(`      module: ${scalar(app.android.module)}`);
      }

      if (app.android.id) {
        lines.push(`      id: ${scalar(app.android.id)}`);
      } else {
        todo('      ', 'id: com.example.app', t('init.noAndroidId'));
      }

      if (app.android.versionCodeBase) {
        lines.push(`      versionCodeBase: ${app.android.versionCodeBase}   # ${t('init.versionCodeBase')}`);
      }

      if (app.android.signingKeylo) {
        lines.push(`      signing: keylo:${app.android.signingKeylo}`);
      } else {
        todo('      ', 'signing: { keystore: file:<path>, alias: <alias>, storePassword: env:<VARIABLE> }', t('init.signing'));
      }

      if (app.android.playKeylo) {
        lines.push(`      play: { key: keylo:${app.android.playKeylo}, track: internal }`);
      } else {
        todo('      ', 'play: { key: keylo:<name>, track: internal }', t('init.play'));
      }
    }

    if (app.ios) {
      lines.push('    ios:');

      if (app.ios.root) {
        lines.push(`      root: ${scalar(app.ios.root)}`);
      }

      if (app.ios.scheme) {
        lines.push(`      scheme: ${scalar(app.ios.scheme)}`);
      } else {
        todo('      ', 'scheme: App', t('init.noScheme'));
      }

      if (app.ios.id) {
        lines.push(`      id: ${scalar(app.ios.id)}`);
      } else {
        todo('      ', 'id: com.example.app', t('init.noBundleId'));
      }

      if (app.ios.team) {
        lines.push(`      team: ${app.ios.team}   # ${t('init.teamFound')}`);
      } else if (app.ios.teams) {
        todo('      ', `team: ${app.ios.teams[0]}`, t('init.teamChoices', { teams: app.ios.teams.join(', ') }));
      } else {
        todo('      ', 'team: ABCDE12345', t('init.team'));
      }

      lines.push(...(app.ios.appStoreKeylo ? [`      appStore: keylo:${app.ios.appStoreKeylo}`] : appStoreLines(app.ios, t)));
    }
  }

  const version = versions.marketing ?? apps.find((app) => app.version)?.version;

  lines.push('', 'versions:');

  if (version) {
    lines.push(`  marketing: ${scalar(version)}`);
  } else {
    todo('  ', 'marketing: app.json#expo.version', t('init.noVersion'));
  }

  lines.push(`  numbers: ${versions.numbers ?? 'store'}   # ${t(versions.numbers === 'file' ? 'init.numbersFile' : 'init.numbers')}`);
  lines.push(...devicesLines(versions.devices ?? {}), '');

  return lines.join('\n');
}
