/**
 * The Electron main process: one window, and each module's IPC handlers.
 *
 * The window runs sandboxed with context isolation and no Node. Everything it can do
 * is what the modules' bridges expose (src/preload/bridges.ts), and every handler
 * validates what it is given before anything runs: the window can name a device, it
 * cannot name a command.
 */
import { join } from 'node:path';

import { app, BrowserWindow, ipcMain, shell } from 'electron';

import { ModuleIds } from '../shared/module.ts';
import { MainModules } from './modules.ts';

/**
 * Its own icon: the Orbit mark on Electric Blue, so it is told apart from the app in the
 * taskbar. Written by `npm run icons` in client/ from the one source mark, never drawn
 * by hand, so it follows the mark when the mark changes.
 *
 * orb-insights only ever runs from inside the repository (it is never packaged), so the
 * path is stable. out/main is two levels below tools/orb-insights, in both `dev` and a
 * build.
 */
const Icon = join(__dirname, '..', '..', 'assets', 'icon.png');

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0D1B2A',
    title: 'Orb Studio',
    icon: Icon,
    autoHideMenuBar: true,
    // Shown at ready-to-show, so the splash is the first thing drawn, not a blank frame.
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Nothing in the window navigates anywhere; a link that tries opens in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }

    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());

  const devServer = process.env['ELECTRON_RENDERER_URL'];

  if (devServer) {
    void window.loadURL(devServer);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(() => {
  // macOS takes the Dock icon from the app bundle, not the window; this is Electron's.
  app.dock?.setIcon(Icon);

  // Windows groups taskbar buttons by app id, and under Electron's own it shows
  // Electron's icon whatever the window says.
  if (process.platform === 'win32') {
    app.setAppUserModelId('app.stayorbit.orb-insights');
  }

  const emit = (channel: string, payload: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(channel, payload);
    }
  };

  for (const id of ModuleIds) {
    MainModules[id].register(ipcMain, emit);
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
