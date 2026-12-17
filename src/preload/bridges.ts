/**
 * The window's whole API, one named bridge per module: `window.fluxon.devices.list()`.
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
import { storesBridge } from '../modules/stores/api.ts';
import { testsBridge } from '../modules/tests/api.ts';
import { type AppEvent, AppEventChannel, type AppEventName, type AppEvents, isAppEventName } from '../shared/events.ts';
import type { ModuleId, Transport } from '../shared/module.ts';

export interface EventsApi {
  /** One application event's payloads (src/shared/events.ts). Returns the unsubscribe. */
  on<K extends AppEventName>(name: K, listener: (payload: AppEvents[K]) => void): () => void;
}

/**
 * The application events, from the one channel main sends them on. A single listener on
 * the transport fans out to every subscriber, so a window with dozens of components
 * subscribed still holds one IPC listener, and anything that isn't a known event is dropped.
 */
export function eventsBridge({ on }: Transport): EventsApi {
  const listeners = new Set<(event: AppEvent) => void>();
  let off: (() => void) | undefined;

  return {
    on: (name, listener) => {
      const one = (event: AppEvent) => {
        if (event.name === name) {
          listener(event.payload as AppEvents[typeof name]);
        }
      };

      listeners.add(one);
      off ??= on(AppEventChannel, (raw) => {
        const event = raw as Partial<AppEvent> | null;

        if (event && isAppEventName(event.name)) {
          for (const each of [...listeners]) {
            each(event as AppEvent);
          }
        }
      });

      return () => {
        listeners.delete(one);

        if (listeners.size === 0) {
          off?.();
          off = undefined;
        }
      };
    },
  };
}

const moduleBridges = (transport: Transport) =>
  ({
    devices: devicesBridge(transport),
    tests: testsBridge(transport),
    builds: buildsBridge(transport),
    stores: storesBridge(transport),
    doctor: doctorBridge(transport),
    github: githubBridge(transport),
    settings: settingsBridge(transport),
  }) satisfies Record<ModuleId, object>;

/** One bridge per module, plus the application events every module may subscribe to. */
export const createApi = (transport: Transport) => ({ ...moduleBridges(transport), events: eventsBridge(transport) });

export type FluxonApi = ReturnType<typeof createApi>;
