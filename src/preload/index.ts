/**
 * The whole of what the window can reach: four calls, as `window.orb`.
 *
 * Deliberately not a generic `invoke(channel, …)`. A bridge that forwards any channel
 * is a bridge to every handler anybody adds later.
 */
import { contextBridge, ipcRenderer } from 'electron';

import type { OrbInsightsApi } from '../shared/types.ts';

const api: OrbInsightsApi = {
  listDevices: () => ipcRenderer.invoke('devices:list'),
  boot: (deviceId) => ipcRenderer.invoke('devices:boot', deviceId),
  screenshot: (deviceId) => ipcRenderer.invoke('devices:screenshot', deviceId),
  doctor: () => ipcRenderer.invoke('doctor:run'),
};

contextBridge.exposeInMainWorld('orb', api);
