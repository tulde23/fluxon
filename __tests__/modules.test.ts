import { describe, expect, it } from 'vitest';

import { DevicesChannels } from '../src/modules/devices/api.ts';
import { DoctorChannels } from '../src/modules/doctor/api.ts';
import { createApi } from '../src/preload/bridges.ts';
import { type ModuleId, ModuleIds } from '../src/shared/module.ts';

const Channels: Record<ModuleId, Record<string, string>> = {
  devices: DevicesChannels,
  doctor: DoctorChannels,
};

describe('modules', () => {
  it('namespace every channel by module, so two can never collide', () => {
    const all = ModuleIds.flatMap((id) => Object.values(Channels[id]).map((channel) => ({ id, channel })));

    for (const { id, channel } of all) {
      expect(channel.startsWith(`${id}:`)).toBe(true);
    }

    expect(new Set(all.map((entry) => entry.channel)).size).toBe(all.length);
  });

  it('expose one bridge per module and nothing else', () => {
    expect(Object.keys(createApi(async () => undefined)).sort()).toEqual([...ModuleIds].sort());
  });

  it('send each call on its own channel', async () => {
    const sent: unknown[][] = [];
    const api = createApi(async (...args) => {
      sent.push(args);
    });

    await api.devices.boot('local:avd:Pixel_10_Pro');
    await api.doctor.run();

    expect(sent).toEqual([['devices:boot', 'local:avd:Pixel_10_Pro'], ['doctor:run']]);
  });
});
