/**
 * Where adb and the emulator are on this PC.
 *
 * On the Mac they are found through the PATH set in exec.ts. Locally, in order: the
 * SDK environment variables, the folder saved in Settings, the default install
 * location for the platform, then whatever is on PATH. A missing tool resolves to its
 * bare name, so running it fails with an honest "not found" that the doctor turns into
 * a line saying what to install.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import type { SettingState } from '../shared/settings.ts';
import { readSettings, resolveSetting, tidyFolder } from './settings.ts';

const exe = process.platform === 'win32' ? '.exe' : '';

/** Whether a folder is an Android SDK: absolute, and holding `platform-tools/adb`. */
export const isSdkFolder = (dir: string): boolean => isAbsolute(dir) && existsSync(join(dir, 'platform-tools', `adb${exe}`));

/** Where Android Studio puts the SDK unless told otherwise. */
function defaultRoots(): string[] {
  const roots: string[] = [];

  if (process.platform === 'win32' && process.env['LOCALAPPDATA']) {
    roots.push(join(process.env['LOCALAPPDATA'], 'Android', 'Sdk'));
  }

  if (process.platform === 'darwin') {
    roots.push(join(homedir(), 'Library', 'Android', 'sdk'));
  }

  return roots;
}

export const sdkSetting = (): SettingState =>
  resolveSetting('androidSdk', {
    accepts: isSdkFolder,
    normalise: tidyFolder,
    fallback: () => defaultRoots().find(isSdkFolder) ?? null,
  });

/**
 * Every folder worth looking in for a tool, the effective SDK first. The rest stay in
 * the list because an SDK can hold adb and lack the emulator, and the emulator was
 * always found wherever it was installed.
 */
function sdkRoots(): string[] {
  const candidates = [
    sdkSetting().value,
    process.env['ANDROID_HOME'],
    process.env['ANDROID_SDK_ROOT'],
    readSettings().androidSdk,
    ...defaultRoots(),
  ];

  return [...new Set(candidates.filter((root): root is string => Boolean(root?.trim())).map(tidyFolder))];
}

function find(subdir: string, name: string): string {
  for (const root of sdkRoots()) {
    const candidate = join(root, subdir, name + exe);

    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return name;
}

export const localAdb = (): string => find('platform-tools', 'adb');
export const localEmulator = (): string => find('emulator', 'emulator');
