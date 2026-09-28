/**
 * The window's whole API, one named bridge per module: `window.orb.devices.list()`.
 *
 * Pure, so it can be tested without Electron; `index.ts` hands it the real invoke.
 * The window gets named calls only, never the invoke itself: a bridge that forwards
 * any channel is a bridge to every handler anybody adds later.
 */
import { devicesBridge } from '../modules/devices/api.ts';
import { doctorBridge } from '../modules/doctor/api.ts';
import type { Invoke, ModuleId } from '../shared/module.ts';

export const createApi = (invoke: Invoke) =>
  ({
    devices: devicesBridge(invoke),
    doctor: doctorBridge(invoke),
  }) satisfies Record<ModuleId, object>;

export type OrbInsightsApi = ReturnType<typeof createApi>;
