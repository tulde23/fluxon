/**
 * The settings module in the main process. The window can name a setting and offer a
 * string; the key is checked against the known ones and the string is judged by the
 * service before it is saved or reaches ssh.
 *
 * Browse is Electron's own folder picker, opened here because the window has no Node
 * and no dialog. It only fills the field: saving is still the window's Save, through
 * the same judgement as a typed path.
 */
import { app, dialog, shell } from 'electron';

import settingsText from '../../../locales/en-US/settings.json';
import { createT } from '../../shared/i18n.ts';
import type { MainModule } from '../../shared/module.ts';
import { LocalFolderKeys, type SettingKey } from '../../shared/settings.ts';
import { publish } from '../../engine/events.ts';
import { ownerOf } from '../../main/owner.ts';
import { SettingsChannels as C, type KeyKindId, type KeyPartInput } from './api.ts';
import { createKey, importKey, isKeyKind, keyFileFilters, keysView, testKey } from './keysService.ts';
import { checkProjectText, MaxProjectFileBytes, readProjectFile, saveProjectFile } from './projectFile.ts';
import { repoRoot } from '../../engine/repo.ts';
import { checkSetting, isSettingKey, resetProjectValue, resetValue, saveProjectValue, saveValue, settingChoices, snapshot } from './service.ts';
import { applyUpdate, checkForUpdate, keyloStart, lastUpdateState, removeReplacedExe, restartThroughKeylo, UpdateCheckMs } from './update.ts';
import { macSystemSample, systemSample } from './system.ts';
import { settled, watchSettings } from './watch.ts';

const t = createT(settingsText);

function key(value: unknown): SettingKey {
  if (!isSettingKey(value)) {
    throw new Error('Not a setting');
  }

  return value;
}

function kind(raw: unknown): KeyKindId {
  if (!isKeyKind(raw)) {
    throw new Error('Not a kind of key');
  }

  return raw;
}

/** App keys from the window: a short list of short names. */
function apps(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50 || !raw.every((app) => typeof app === 'string' && app.length > 0 && app.length <= 100)) {
    throw new Error('Not a list of apps');
  }

  return raw as string[];
}

/** A key's parts from the window, each a file path or text; anything else is dropped. */
function parts(raw: unknown): Record<string, KeyPartInput> {
  const out: Record<string, KeyPartInput> = {};

  if (typeof raw !== 'object' || raw === null) {
    return out;
  }

  for (const [id, input] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof input !== 'object' || input === null || id.length > 40) {
      continue;
    }

    const file = (input as { file?: unknown }).file;
    const text = (input as { text?: unknown }).text;

    if (typeof file === 'string' && file.length <= 1024) {
      out[id] = { file };
    } else if (typeof text === 'string') {
      out[id] = { text };
    }
  }

  return out;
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
    ipc.handle(C.system, () => systemSample());
    ipc.handle(C.macSystem, () => macSystemSample().catch(() => null));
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
    ipc.handle(C.keyloStart, async () => {
      const start = await keyloStart();

      return start ? { app: start.app } : null;
    });
    ipc.handle(C.keyloRestart, () => restartThroughKeylo());

    // Fluxon's own updates (update.ts): tidy up after the last one, then look for the
    // next shortly after starting, so the window opens first, and every few hours after.
    removeReplacedExe();

    const look = () => void checkForUpdate().then((state) => publish('update.checked', state));

    setTimeout(look, 15_000);
    setInterval(look, UpdateCheckMs);

    // `fluxon settings set` in a terminal, or a hand edit, reaches every window (watch.ts).
    watchSettings();
    // Settings → Keys (keysService.ts). Values arrive here and go only to Keylo.
    ipc.handle(C.keys, () => keysView());
    ipc.handle(C.createKey, (_event, k: unknown, a: unknown, target: unknown, p: unknown) => createKey(kind(k), apps(a), typeof target === 'string' ? target : '', parts(p)));
    ipc.handle(C.importKey, (_event, k: unknown, a: unknown) => importKey(kind(k), apps(a)));
    ipc.handle(C.testKey, (_event, k: unknown, a: unknown) => testKey(kind(k), apps(a)));
    // Settings → Project file (projectFile.ts): read, check, save as typed, and hand to an editor.
    const projectText = (value: unknown): string => {
      if (typeof value !== 'string' || value.length > MaxProjectFileBytes) {
        throw new Error('Not the text of a fluxon.yaml');
      }

      return value;
    };

    ipc.handle(C.projectFile, () => readProjectFile());
    ipc.handle(C.checkProjectText, (_event, text: unknown) => checkProjectText(projectText(text), repoRoot()));
    ipc.handle(C.saveProjectFile, (_event, text: unknown, stamp: unknown) => saveProjectFile(projectText(text), typeof stamp === 'string' ? stamp : ''));
    ipc.handle(C.openProjectFile, async () => {
      const file = readProjectFile().file;
      const failed = await shell.openPath(file);

      if (failed) {
        throw new Error(failed);
      }
    });
    ipc.handle(C.revealProjectFile, () => shell.showItemInFolder(readProjectFile().file));
    ipc.handle(C.chooseKeyFile, async (event, k: unknown, part: unknown) => {
      const which = kind(k);
      const owner = ownerOf(event.sender);
      const options: Electron.OpenDialogOptions = {
        title: t('keylo.files.title'),
        properties: ['openFile'],
        filters: keyFileFilters(which, typeof part === 'string' ? part : ''),
      };
      const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);

      return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
    });
    ipc.handle(C.browse, async (event, k: unknown, current: unknown) => {
      const which = key(k);

      if (!LocalFolderKeys.includes(which)) {
        throw new Error('Only a folder on this PC can be browsed for');
      }

      const owner = ownerOf(event.sender);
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
