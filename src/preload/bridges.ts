/**
 * The window's whole API, one named bridge per module: `window.orb.devices.list()`.
 *
 * Pure, so it can be tested without Electron; `index.ts` hands it the real transport.
 * The window gets named calls and subscriptions only, never the transport itself: a
 * bridge that forwards any channel is a bridge to every handler anybody adds later.
 */
import { buildsBridge } from '../modules/builds/api.ts';
import { devicesBridge } from '../modules/devices/api.ts';
import { doctorBridge } from '../modules/doctor/api.ts';
import { githubBridge } from '../modules/github/api.ts';
import { settingsBridge } from '../modules/settings/api.ts';
import type { ModuleId, Transport } from '../shared/module.ts';

export const createApi = (transport: Transport) =>
  ({
    devices: devicesBridge(transport),
    builds: buildsBridge(transport),
    doctor: doctorBridge(transport),
    github: githubBridge(transport),
    settings: settingsBridge(transport),
  }) satisfies Record<ModuleId, object>;

export type OrbInsightsApi = ReturnType<typeof createApi>;
