/**
 * The Electron main process: one process, a window of tabs with a tab per project
 * (windows.ts), the setup steps for a folder with no fluxon.yaml (setup.ts), and each
 * module's IPC handlers.
 *
 * Every page (each tab, and the strip) runs sandboxed with context isolation and no Node. Everything it can do
 * is what the modules' bridges expose (src/preload/bridges.ts), and every handler
 * validates what it is given before anything runs: the window can name a device, it
 * cannot name a command.
 */
import { join } from 'node:path';

import { app } from 'electron';

import { recordAppLaunch } from '../engine/appLaunch.ts';
import { subscribe } from '../engine/events.ts';
import { AppEventChannel } from '../shared/events.ts';
import { ModuleIds } from '../shared/module.ts';
import { registerMediaScheme, serveMedia } from './media.ts';
import { MainModules } from './modules.ts';
import { registerNewProjectHandlers } from './newProject.ts';
import { registerSetupHandlers } from './setup.ts';
import { allPages, registerWindowHandlers, scopedIpc, startWindow, windowCount } from './windows.ts';

/** The mark on its tile, for the Dock (see windows.ts). */
const Icon = join(__dirname, '..', '..', 'assets', 'icon.png');

// One Fluxon process however many tabs: a second launch hands its arguments to this
// one ('second-instance' in windows.ts) and quits, so two processes never run builds or
// own a device at once.
// Before ready, as Electron requires: the scheme recordings play from (media.ts).
registerMediaScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(() => {
    serveMedia();

    // macOS takes the Dock icon from the app bundle, not the window; this is Electron's.
    app.dock?.setIcon(Icon);

    // Windows groups taskbar buttons by app id, and under Electron's own it shows
    // Electron's icon whatever the window says.
    if (process.platform === 'win32') {
      app.setAppUserModelId('app.fluxon.studio');
    }

    const emit = (channel: string, payload: unknown) => {
      for (const page of allPages()) {
        page.send(channel, payload);
      }
    };

    // Every application event reaches every page, strips and tabs, on one channel (src/shared/events.ts).
    subscribe((event) => emit(AppEventChannel, event));

    for (const id of ModuleIds) {
      MainModules[id].register(scopedIpc, emit);
    }

    registerWindowHandlers();
    registerSetupHandlers();
    registerNewProjectHandlers();

    // How `fluxon open` starts this app again (engine/appLaunch.ts): the .exe, or for a dev
    // build Electron and this app's folder.
    try {
      recordAppLaunch({ exe: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()], version: app.getVersion() });
    } catch {
      // `fluxon open` then says to start the app once; nothing here depends on it.
    }

    // The tabs an update restarts with (a --project for each, update.ts), else the ones
    // kept from the last run, else the last project.
    startWindow(process.argv);

    app.on('activate', () => {
      if (windowCount() === 0) {
        startWindow([]);
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
