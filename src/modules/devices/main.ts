/**
 * The devices module in the main process. Each handler takes at most a device id,
 * which `parseDeviceId` validates before anything runs: the window can name a device,
 * never a command.
 */
import type { MainModule } from '../../shared/module.ts';
import { DevicesChannels } from './api.ts';
import { bootById, listAll, screenshotById } from './service.ts';

function deviceId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200) {
    throw new Error('Expected a device id');
  }

  return value;
}

export const devicesMain: MainModule = {
  register(ipc) {
    ipc.handle(DevicesChannels.list, () => listAll());
    ipc.handle(DevicesChannels.boot, (_event, id: unknown) => bootById(deviceId(id)));
    ipc.handle(DevicesChannels.screenshot, async (_event, id: unknown) =>
      (await screenshotById(deviceId(id))).toString('base64'),
    );
  },
};
