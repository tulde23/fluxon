/**
 * The devices module's bridge: what the window may ask, and on which channels.
 *
 * The channel names are written once, here, and read by both `main.ts` and the
 * preload, so the two ends cannot disagree about a spelling. This file must stay free
 * of Node and of React, because the preload and the window both import it.
 */
import type { Invoke } from '../../shared/module.ts';
import type { DeviceList } from '../../shared/types.ts';

export const DevicesChannels = {
  list: 'devices:list',
  boot: 'devices:boot',
  screenshot: 'devices:screenshot',
} as const;

export interface DevicesApi {
  list(): Promise<DeviceList>;
  boot(deviceId: string): Promise<{ address: string }>;

  /** A PNG, base64-encoded so it can cross the bridge as a string. */
  screenshot(deviceId: string): Promise<string>;
}

export const devicesBridge = (invoke: Invoke): DevicesApi => ({
  list: () => invoke(DevicesChannels.list) as Promise<DeviceList>,
  boot: (deviceId) => invoke(DevicesChannels.boot, deviceId) as Promise<{ address: string }>,
  screenshot: (deviceId) => invoke(DevicesChannels.screenshot, deviceId) as Promise<string>,
});
