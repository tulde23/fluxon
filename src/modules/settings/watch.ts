/**
 * Notices the settings file changing outside every window, and says which keys did.
 *
 * The window and `fluxon settings` share one file, so a value set in a terminal is in
 * the window's next command, but nothing on screen knew until it was reopened. As
 * Keylo's window does for its own files, the main process looks at the file's stamp
 * every two seconds and publishes `settings.changed` with `outside: true` for the keys
 * whose values moved. A save from a window calls `settled()` first, so its own change
 * is published once, by the save, and not again as an outside one.
 */
import { statSync } from 'node:fs';

import { publish } from '../../engine/events.ts';
import { readSettings, type SavedSettings, settingsFile } from '../../engine/settings.ts';
import { type SettingKey, SettingKeys } from '../../shared/settings.ts';

export const WatchMs = 2_000;

let seen: SavedSettings = {};
let stamp = '';

const stampOf = (): string => {
  try {
    const stat = statSync(settingsFile());

    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return '';
  }
};

/** The keys whose saved values differ between two reads. */
export const changedKeys = (before: SavedSettings, after: SavedSettings): SettingKey[] => SettingKeys.filter((key) => before[key] !== after[key]);

/** Takes the file as it is now as already known: what a window's own save calls. */
export function settled(): void {
  seen = readSettings();
  stamp = stampOf();
}

/** One look: publishes what moved since the last, if anything. */
export function look(): void {
  const now = stampOf();

  if (now === stamp) {
    return;
  }

  stamp = now;

  const values = readSettings();
  const keys = changedKeys(seen, values);

  seen = values;

  if (keys.length > 0) {
    publish('settings.changed', { keys, outside: true });
  }
}

export function watchSettings(): () => void {
  settled();

  const timer = setInterval(look, WatchMs);

  return () => clearInterval(timer);
}
