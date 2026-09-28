/**
 * The Electron main process: one window, and four IPC handlers onto the engine.
 *
 * The window runs sandboxed with context isolation and no Node. Everything it can do
 * is the four calls the preload exposes, and each one takes at most a device id,
 * which the engine parses and validates before anything runs. The window can ask for
 * a screenshot of a device; it cannot name a command.
 */
import { join } from 'node:path';

import { app, BrowserWindow, ipcMain, shell } from 'electron';

import { bootById, listAll, screenshotById } from '../engine/devices.ts';
import { runDoctor } from '../engine/doctor.ts';

/**
 * The app's own icon, read from where `npm run icons` writes it, never copied here.
 *
 * orb-insights only ever runs from inside the repository (it is never packaged), so the
 * path is stable, and a copy would be one more bitmap to forget when the mark changes.
 * out/main is four levels below the root, in both `dev` and a build.
 */
const Icon = join(__dirname, '..', '..', '..', '..', 'client', 'assets', 'icon.png');

function deviceId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200) {
    throw new Error('Expected a device id');
  }

  return value;
}

function registerHandlers(): void {
  ipcMain.handle('devices:list', () => listAll());
  ipcMain.handle('devices:boot', (_event, id: unknown) => bootById(deviceId(id)));
  ipcMain.handle('devices:screenshot', async (_event, id: unknown) =>
    (await screenshotById(deviceId(id))).toString('base64'),
  );
  ipcMain.handle('doctor:run', () => runDoctor());
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0D1B2A',
    title: 'orb-insights',
    icon: Icon,
    autoHideMenuBar: true,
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

  registerHandlers();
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
