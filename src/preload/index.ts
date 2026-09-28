/** Exposes the modules' bridges as `window.orb`, and nothing else. See bridges.ts. */
import { contextBridge, ipcRenderer } from 'electron';

import { createApi } from './bridges.ts';

contextBridge.exposeInMainWorld(
  'orb',
  createApi((channel, ...args) => ipcRenderer.invoke(channel, ...args)),
);
