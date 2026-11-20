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
import { SettingsChannels as C, SettingsEvents } from './api.ts';
import { checkSetting, isSettingKey, resetValue, saveValue, settingChoices, snapshot } from './service.ts';
import { applyUpdate, checkForUpdate, lastUpdateState, removeReplacedExe, UpdateCheckMs } from './update.ts';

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
  register(ipc, emit) {
    ipc.handle(C.list, () => snapshot());
    ipc.handle(C.save, (_event, k: unknown, v: unknown) => {
      const which = key(k);
      const result = saveValue(which, value(v) ?? '');

      if (result.check.status === 'ok') {
        emit(SettingsEvents.changed, which);
      }

      return result;
    });
    ipc.handle(C.reset, (_event, k: unknown) => {
      const which = key(k);
      const result = resetValue(which);

      emit(SettingsEvents.changed, which);

      return result;
    });
    ipc.handle(C.choices, (_event, k: unknown) => settingChoices(key(k)));
    ipc.handle(C.check, (_event, k: unknown, v: unknown) => checkSetting(key(k), value(v)));
    ipc.handle(C.version, () => app.getVersion());
    ipc.handle(C.checkUpdate, (_event, fresh: unknown) => (fresh !== true && lastUpdateState()) || checkForUpdate());
    ipc.handle(C.applyUpdate, () => applyUpdate());

    // Orb Studio's own updates (update.ts): tidy up after the last one, then look for the
    // next shortly after starting, so the window opens first, and every few hours after.
    removeReplacedExe();

    const look = () => void checkForUpdate().then((state) => emit(SettingsEvents.update, state));

    setTimeout(look, 15_000);
    setInterval(look, UpdateCheckMs);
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
