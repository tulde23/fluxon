/** Exposes the modules' bridges as `window.fluxon`, and nothing else. See bridges.ts. */
import { contextBridge, ipcRenderer } from 'electron';

import { createApi } from './bridges.ts';

contextBridge.exposeInMainWorld(
  'fluxon',
  createApi({
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    on: (channel, listener) => {
      // The event object stays here: it carries `sender`, which the window has no use for.
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);

      ipcRenderer.on(channel, handler);

      return () => ipcRenderer.removeListener(channel, handler);
    },
  }),
);
