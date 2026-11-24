/**
 * The settings module in the main process. The window can name a setting and offer a
 * string; the key is checked against the known ones and the string is judged by the
 * service before it is saved or reaches ssh.
 *
 * Browse is Electron's own folder picker, opened here because the window has no Node
 * and no dialog. It only fills the field: saving is still the window's Save, through
 * the same judgement as a typed path.
 */
import { app, BrowserWindow, dialog } from 'electron';

import settingsText from '../../../locales/en-US/settings.json';
import { createT } from '../../shared/i18n.ts';
import type { MainModule } from '../../shared/module.ts';
import { LocalFolderKeys, type SettingKey } from '../../shared/settings.ts';
import { publish } from '../../engine/events.ts';
import { SettingsChannels as C } from './api.ts';
import { checkSetting, isSettingKey, resetProjectValue, resetValue, saveProjectValue, saveValue, settingChoices, snapshot } from './service.ts';
import { applyUpdate, checkForUpdate, lastUpdateState, removeReplacedExe, UpdateCheckMs } from './update.ts';
import { settled, watchSettings } from './watch.ts';

const t = createT(settingsText);

function key(value: unknown): SettingKey {
  if (!isSettingKey(value)) {
    throw new Error('Not a setting');
  }

  return value;
}

/** A value from the window: a string of sane length, or nothing. */
function value(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length <= 1024 ? raw : undefined;
}

export const settingsMain: MainModule = {
  register(ipc) {
    ipc.handle(C.list, () => snapshot());
    ipc.handle(C.save, (_event, k: unknown, v: unknown, s: unknown) => {
      const which = key(k);
      const result = s === 'project' ? saveProjectValue(which, value(v) ?? '') : saveValue(which, value(v) ?? '');

      if (result.check.status === 'ok') {
        settled();
        publish('settings.changed', { keys: [which], outside: false });
      }

      return result;
    });
    ipc.handle(C.reset, (_event, k: unknown, s: unknown) => {
      const which = key(k);
      const result = s === 'project' ? resetProjectValue(which) : resetValue(which);

      settled();
      publish('settings.changed', { keys: [which], outside: false });

      return result;
    });
    ipc.handle(C.choices, (_event, k: unknown) => settingChoices(key(k)));
    ipc.handle(C.check, (_event, k: unknown, v: unknown) => checkSetting(key(k), value(v)));
    ipc.handle(C.version, () => app.getVersion());
    ipc.handle(C.checkUpdate, async (_event, fresh: unknown) => {
      const known = fresh !== true ? lastUpdateState() : undefined;

      if (known) {
        return known;
      }

      const state = await checkForUpdate();

      publish('update.checked', state);

      return state;
    });
    ipc.handle(C.applyUpdate, () => applyUpdate());

    // Fluxon's own updates (update.ts): tidy up after the last one, then look for the
    // next shortly after starting, so the window opens first, and every few hours after.
    removeReplacedExe();

    const look = () => void checkForUpdate().then((state) => publish('update.checked', state));

    setTimeout(look, 15_000);
    setInterval(look, UpdateCheckMs);

    // `fluxon settings set` in a terminal, or a hand edit, reaches every window (watch.ts).
    watchSettings();
    ipc.handle(C.browse, async (event, k: unknown, current: unknown) => {
      const which = key(k);

      if (!LocalFolderKeys.includes(which)) {
        throw new Error('Only a folder on this PC can be browsed for');
      }

      const owner = BrowserWindow.fromWebContents(event.sender);
      const options: Electron.OpenDialogOptions = {
        title: t(`keys.${which === 'repo' ? 'repo' : 'androidSdk'}.browseTitle`),
        properties: ['openDirectory'],
        defaultPath: value(current) || undefined,
      };
      const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);

      return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
    });
  },
};
