/**
 * The Flutter a project pins (2026-12-02), and where that SDK is.
 *
 * A pinned Flutter app builds with its own version, never the `flutter` on the PATH. A
 * newer Flutter migrates the project as it builds: go-mobile, pinned to 3.35.2 in its
 * `.fvmrc`, was built by 3.50.1, which added two flags to android/gradle.properties,
 * resolved pubspec.lock again for a newer Dart, and then refused the project's Gradle
 * 8.11.1 as older than it supports. Nothing about that build was the team's build.
 *
 * The pin is FVM's: `.fvmrc` (`{"flutter": "3.35.2"}`, FVM 3), or `.fvm/fvm_config.json`
 * (`{"flutterSdkVersion": "..."}`, FVM 2), in the app's folder or a folder above it, up to
 * the project's. The SDK is looked for where FVM keeps it: the project's own `.fvm` links,
 * then `FVM_CACHE_PATH` (FVM 3), `FVM_HOME` (FVM 2), then FVM's default cache. Fluxon never
 * runs `fvm` to build, only the SDK it installed, so a build needs nothing on the PATH.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export interface FlutterPin {
  /** The version (or channel) pinned, as FVM names its folder. */
  readonly version: string;

  /** The file that pins it, relative to the project, for messages. */
  readonly file: string;

  /** The folder holding that file, where FVM's project links are. */
  readonly folder: string;
}

/**
 * A version safe to put in a shell script and a path: digits, letters and `.+-_`. Anything
 * else isn't a version FVM installs, and is treated as no pin rather than run.
 */
const SafeVersion = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The version one folder pins, and the file that says so. */
function pinIn(folder: string): { readonly version: string; readonly file: string } | undefined {
  const sources = [
    { file: join(folder, '.fvmrc'), field: 'flutter' },
    { file: join(folder, '.fvm', 'fvm_config.json'), field: 'flutterSdkVersion' },
  ];

  for (const source of sources) {
    if (existsSync(source.file)) {
      const json = readJson(source.file) as Record<string, unknown> | undefined;
      const version = json?.[source.field];

      return typeof version === 'string' && SafeVersion.test(version) ? { version, file: source.file } : undefined;
    }
  }

  return undefined;
}

const inside = (top: string, folder: string): boolean => {
  const path = relative(top, folder);

  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};

/** The Flutter version an app pins: its own folder's, else the nearest folder above it, never above the project. */
export function flutterPin(appDir: string, projectDir: string): FlutterPin | undefined {
  const top = resolve(projectDir);
  let folder = resolve(appDir);

  while (inside(top, folder)) {
    const found = pinIn(folder);

    if (found) {
      return { version: found.version, file: relative(top, found.file).replace(/\\/g, '/'), folder };
    }

    const up = dirname(folder);

    if (up === folder) {
      break;
    }

    folder = up;
  }

  return undefined;
}

/** Where FVM keeps its SDKs on this machine: its settings first, then its default. */
export function fvmCaches(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, home: string): string[] {
  const fallback = platform === 'win32' ? join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'fvm') : join(home, 'fvm');

  return [env['FVM_CACHE_PATH'], env['FVM_HOME'], fallback].filter((path): path is string => Boolean(path));
}

/** The pinned SDK's `flutter` (`flutter.bat` on Windows), or undefined when it isn't installed. */
export function pinnedFlutter(pin: FlutterPin, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, home: string): string | undefined {
  const name = platform === 'win32' ? 'flutter.bat' : 'flutter';
  const sdks = [join(pin.folder, '.fvm', 'flutter_sdk'), join(pin.folder, '.fvm', 'versions', pin.version), ...fvmCaches(env, platform, home).map((cache) => join(cache, 'versions', pin.version))];

  return sdks.map((sdk) => join(sdk, 'bin', name)).find((file) => existsSync(file));
}

/**
 * The same search on the Mac, as shell: sets `F` to the pinned SDK's bin folder, or leaves
 * it empty. The iOS build script and the doctor both use it, so they agree on what's there.
 * `version` has passed SafeVersion, so it needs no quoting beyond the single quotes.
 */
export function macPinnedFlutter(version: string): string {
  if (!SafeVersion.test(version)) {
    throw new Error(`Not a Flutter version: ${version}`);
  }

  return `V='${version}'; F=''; for d in "\${FVM_CACHE_PATH:-}" "\${FVM_HOME:-}" "$HOME/fvm"; do [ -n "$d" ] && [ -x "$d/versions/$V/bin/flutter" ] && { F="$d/versions/$V/bin"; break; }; done;`;
}
