/**
 * The Electron main process: one process, a window per project (windows.ts), and each
 * module's IPC handlers.
 *
 * Every window runs sandboxed with context isolation and no Node. Everything it can do
 * is what the modules' bridges expose (src/preload/bridges.ts), and every handler
 * validates what it is given before anything runs: the window can name a device, it
 * cannot name a command.
 */
import { join } from 'node:path';

import { app, BrowserWindow } from 'electron';

import { projectFlags, recordAppLaunch } from '../engine/appLaunch.ts';
import { subscribe } from '../engine/events.ts';
import { AppEventChannel } from '../shared/events.ts';
import { ModuleIds } from '../shared/module.ts';
import { MainModules } from './modules.ts';
import { createWindow, firstProject, openProject, registerWindowHandlers, scopedIpc } from './windows.ts';

/** The mark on its tile, for the Dock (see windows.ts). */
const Icon = join(__dirname, '..', '..', 'assets', 'icon.png');

// One Fluxon process however many windows: a second launch hands its arguments to this
// one ('second-instance' in windows.ts) and quits, so two processes never run builds or
// own a device at once.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(() => {
    // macOS takes the Dock icon from the app bundle, not the window; this is Electron's.
    app.dock?.setIcon(Icon);

    // Windows groups taskbar buttons by app id, and under Electron's own it shows
    // Electron's icon whatever the window says.
    if (process.platform === 'win32') {
      app.setAppUserModelId('app.fluxon.studio');
    }

    const emit = (channel: string, payload: unknown) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(channel, payload);
      }
    };

    // Every application event reaches every window, on one channel (src/shared/events.ts).
    subscribe((event) => emit(AppEventChannel, event));

    for (const id of ModuleIds) {
      MainModules[id].register(scopedIpc, emit);
    }

    registerWindowHandlers();

    // How `fluxon open` starts this app again (engine/appLaunch.ts): the .exe, or for a dev
    // build Electron and this app's folder.
    try {
      recordAppLaunch({ exe: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()], version: app.getVersion() });
    } catch {
      // `fluxon open` then says to start the app once; nothing here depends on it.
    }

    createWindow(firstProject(process.argv));

    // An update restarts the app with a --project for each window that was open
    // (update.ts): the first is above, and each other gets its own window again.
    for (const folder of projectFlags(process.argv).slice(1)) {
      openProject(folder, 'new');
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(firstProject([]));
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
