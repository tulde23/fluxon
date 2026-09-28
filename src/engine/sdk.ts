/**
 * Where adb and the emulator are on this PC.
 *
 * On the Mac they are found through the PATH set in exec.ts. Locally, in order: the
 * SDK environment variables, the default install location for the platform, then
 * whatever is on PATH. A missing tool resolves to its bare name, so running it fails
 * with an honest "not found" that the doctor turns into a line saying what to install.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const exe = process.platform === 'win32' ? '.exe' : '';

function sdkRoots(): string[] {
  const roots = [process.env['ANDROID_HOME'], process.env['ANDROID_SDK_ROOT']];

  if (process.platform === 'win32' && process.env['LOCALAPPDATA']) {
    roots.push(join(process.env['LOCALAPPDATA'], 'Android', 'Sdk'));
  }

  if (process.platform === 'darwin') {
    roots.push(join(homedir(), 'Library', 'Android', 'sdk'));
  }

  return roots.filter((root): root is string => Boolean(root));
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
