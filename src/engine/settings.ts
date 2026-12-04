/**
 * The saved settings: one JSON file shared by the window and `fluxon`, and how each
 * value's effective form is chosen.
 *
 * The file is where the platform keeps per-user configuration, worked out here from
 * `os` and the environment rather than from Electron's `app.getPath`, because the CLI
 * has no Electron and the two must read the same file:
 * `%APPDATA%\fluxon\settings.json`, `~/Library/Application Support/fluxon/`
 * on macOS, `$XDG_CONFIG_HOME` (or `~/.config`) elsewhere.
 *
 * Nothing here throws at startup. A missing file is no settings, and so is a malformed
 * one: a hand edit gone wrong must not stop the window opening, since the window is
 * where it gets fixed.
 *
 * The file was `orb-insights/settings.json` before the rename (2026-11-24). When the new
 * one does not exist yet the old one is copied across once (`adoptLegacy`), and left
 * where it is, so Orb Studio still opens with its settings.
 *
 * Every reader asks again on every call, so a save (from the window, or from `fluxon
 * settings set` while the window is open) is in effect at the next command with no
 * restart. The parsed file is kept only until its size or modification time changes.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import {
  DefaultMacHost,
  DefaultMacRepo,
  isSafeHost,
  isSafeMacPath,
  normaliseMacPath,
  SettingEnv,
  type SettingKey,
  SettingKeys,
  type SettingState,
} from '../shared/settings.ts';
import { isGitHubLogin } from './ghAccounts.ts';
import { currentProject } from './projectScope.ts';

export type SavedSettings = Partial<Record<SettingKey, string>>;

let override: string | undefined;

/** Points the store at another file, for tests. Undefined puts it back. */
export function useSettingsFile(file: string | undefined): void {
  override = file;
  cache = undefined;
}

export function settingsFile(): string {
  if (override) {
    return override;
  }

  return join(configBase(), 'fluxon', 'settings.json');
}

/** Where the platform keeps per-user configuration (see the top of this file). */
function configBase(): string {
  const home = homedir();

  return (
    process.platform === 'win32'
      ? process.env['APPDATA'] || join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : process.env['XDG_CONFIG_HOME'] || join(home, '.config')
  );
}

/**
 * Copies Orb Studio's settings file to Fluxon's place when Fluxon has none yet. Only for
 * the real file, never a test's, and never over one that exists. Whether it copied.
 */
function adoptLegacy(file: string): boolean {
  if (override || existsSync(file)) {
    return false;
  }

  const legacy = join(configBase(), 'orb-insights', 'settings.json');

  try {
    if (!existsSync(legacy)) {
      return false;
    }

    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(legacy, file);

    return true;
  } catch {
    return false;
  }
}

let cache: { file: string; stamp: string; values: SavedSettings } | undefined;

/** The saved values. Only known keys holding non-empty strings survive the read. */
export function readSettings(): SavedSettings {
  const file = settingsFile();
  let stamp: string;

  try {
    const stat = statSync(file);

    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return adoptLegacy(file) ? readSettings() : {};
  }

  if (cache && cache.file === file && cache.stamp === stamp) {
    return cache.values;
  }

  let values: SavedSettings = {};

  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));

    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;

      values = Object.fromEntries(
        SettingKeys.flatMap((key) => {
          const value = record[key];

          return typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [];
        }),
      );
    }
  } catch {
    values = {};
  }

  cache = { file, stamp, values };

  return values;
}

/**
 * Replaces the file with these values, atomically: written beside it under another
 * name, then renamed over it. A reader (the other process: the window or the CLI) sees
 * the old file or the new one, never half of one.
 */
export function writeSettings(values: SavedSettings): void {
  const file = settingsFile();
  const known = Object.fromEntries(SettingKeys.flatMap((key) => (values[key] ? [[key, values[key]]] : [])));
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;

  mkdirSync(dirname(file), { recursive: true });

  try {
    writeFileSync(temp, `${JSON.stringify(known, null, 2)}\n`, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Never written, or already renamed: nothing to clean up.
    }

    throw error;
  }

  cache = undefined;
}

export function saveSetting(key: SettingKey, value: string): void {
  writeSettings({ ...readSettings(), [key]: value });
}

export function clearSetting(key: SettingKey): void {
  const next = { ...readSettings() };

  delete next[key];
  writeSettings(next);
}

/**
 * A folder on this PC as stored: trimmed, and resolved when absolute, so `D:\Sdk\` and
 * `D:\Sdk` are one value. A relative one is left as typed for `accepts` to refuse: it
 * would mean something different from the window and from every shell `orb` runs in.
 */
export function tidyFolder(value: string): string {
  const trimmed = value.trim();

  return isAbsolute(trimmed) ? resolve(trimmed) : trimmed;
}

export interface Resolution {
  /** Whether a value, from any source, is usable. */
  readonly accepts: (value: string) => boolean;

  /** Tidies a value before it is judged: trailing slashes, whitespace. */
  readonly normalise?: (value: string) => string;

  /** The built-in default, or what discovery finds. Called only when needed. */
  readonly fallback: () => string | null;
}

/**
 * Environment (`SettingEnv`), then saved setting, then default, taking the first that is usable.
 *
 * An unusable value is passed over rather than used, and said so: a saved repository
 * folder that has since been deleted falls back to the walk-up, and a Mac path holding
 * a shell metacharacter never reaches a command line whichever source it came from.
 */
export function resolveSetting(key: SettingKey, how: Resolution): SettingState {
  const tidy = how.normalise ?? ((value: string) => value.trim());

  // In a window, its project's own value comes first (projectScope.ts): its checkout
  // here and on the Mac, and its GitHub account, are the project's, not the machine's.
  const fromProject = currentProject()?.values[key];

  if (fromProject !== undefined && how.accepts(tidy(fromProject))) {
    return { key, value: tidy(fromProject), source: 'project' };
  }

  let ignoredEnv: string | undefined;
  let fromEnv: { name: string; value: string } | undefined;

  for (const name of SettingEnv[key]) {
    const raw = process.env[name]?.trim();

    if (!raw) {
      continue;
    }

    const value = tidy(raw);

    if (how.accepts(value)) {
      fromEnv = { name, value };
      break;
    }

    ignoredEnv ??= name;
  }

  const savedRaw = readSettings()[key];
  const saved = savedRaw === undefined ? undefined : tidy(savedRaw);
  const savedUsable = saved !== undefined && how.accepts(saved);
  const extra = ignoredEnv ? { ignoredEnv } : {};

  if (fromEnv) {
    return {
      key,
      value: fromEnv.value,
      source: 'env',
      envName: fromEnv.name,
      ...(saved !== undefined ? { saved, savedStatus: 'overridden' as const } : {}),
      ...extra,
    };
  }

  if (savedUsable) {
    return { key, value: saved, source: 'setting', saved, savedStatus: 'inEffect', ...extra };
  }

  return {
    key,
    value: how.fallback(),
    source: 'default',
    ...(saved !== undefined ? { saved, savedStatus: 'invalid' as const } : {}),
    ...extra,
  };
}

export const macHostSetting = (): SettingState =>
  resolveSetting('macHost', { accepts: isSafeHost, fallback: () => DefaultMacHost });

/**
 * Whether `root` is the app's own repository, the one the app-wide Mac checkout and its
 * default have always described: the project Fluxon was before there were projects.
 * Compared with the saved setting, outside any window's scope.
 */
function isAppRepository(root: string): boolean {
  const saved = readSettings().repo;

  if (!saved) {
    return false;
  }

  const same = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

  return same(saved) === same(root);
}

/**
 * Where this project's checkout is on the Mac. A window's project names its own; one
 * that doesn't has none (value null), unless it's the app's repository, which keeps the
 * app-wide setting and its default. Without this every project was compared with, and
 * would have built from, Orbit's checkout on the Mac (2026-11-24).
 */
export const macRepoSetting = (): SettingState => {
  const project = currentProject();

  if (project && project.values.macRepo === undefined && !isAppRepository(project.root)) {
    return { key: 'macRepo', value: null, source: 'default' };
  }

  return resolveSetting('macRepo', { accepts: isSafeMacPath, normalise: normaliseMacPath, fallback: () => DefaultMacRepo });
};

/**
 * The ssh host for the Mac. Always a value `isSafeHost` accepts: the default is one,
 * and anything else that is not is passed over.
 */
export const macHost = (): string => macHostSetting().value ?? DefaultMacHost;

/**
 * Where this project's checkout is on the Mac, or undefined when it has none there (see
 * `macRepoSetting`). Safe to put into a remote shell line unquoted (`isSafeMacPath`),
 * which every caller does so that `~` expands.
 */
export const macCheckout = (): string | undefined => macRepoSetting().value ?? undefined;

/** Why a step on the Mac can't run for this project, and how to fix it. */
export const NoMacCheckout =
  'This project has no checkout on the Mac yet. Set where it is in Settings, under This project, or with "fluxon settings project set macRepo <path>" in the project folder.';

/**
 * This project's Mac checkout for a step that needs one, or an error saying how to set
 * it: never another project's, nor the default (`macRepo`), which is the app's repository's.
 */
export function requireMacCheckout(): string {
  const checkout = macCheckout();

  if (checkout === undefined) {
    throw new Error(NoMacCheckout);
  }

  return checkout;
}

/**
 * The Mac checkout, for what only the app's repository runs (orb's recipes, its doctor
 * check, simulator installs): its value, or the default.
 */
export const macRepo = (): string => macCheckout() ?? DefaultMacRepo;

/**
 * The GitHub account the GitHub tab speaks as (2026-10-15). No default: when nothing is
 * set the tab discovers it (`resolveAccount` in gh.ts), which needs gh and the network,
 * and a setting's fallback is read synchronously by every reader. So "Nothing found"
 * here means "discovered by the tab", which the setting's hint says.
 */
export const githubAccountSetting = (): SettingState =>
  resolveSetting('githubAccount', { accepts: isGitHubLogin, fallback: () => null });
