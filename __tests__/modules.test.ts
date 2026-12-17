import { describe, expect, it } from 'vitest';

import { BuildsChannels, BuildsEvents } from '../src/modules/builds/api.ts';
import { DevicesChannels, DevicesEvents } from '../src/modules/devices/api.ts';
import { DoctorChannels, DoctorEvents } from '../src/modules/doctor/api.ts';
import { GitHubChannels } from '../src/modules/github/api.ts';
import { SettingsChannels, SettingsEvents } from '../src/modules/settings/api.ts';
import { StoresChannels } from '../src/modules/stores/api.ts';
import { TestsChannels } from '../src/modules/tests/api.ts';
import { createApi } from '../src/preload/bridges.ts';
import { type ModuleId, ModuleIds, type Transport } from '../src/shared/module.ts';

const Channels: Record<ModuleId, readonly string[]> = {
  devices: [...Object.values(DevicesChannels), ...Object.values(DevicesEvents)],
  builds: [...Object.values(BuildsChannels), ...Object.values(BuildsEvents)],
  doctor: [...Object.values(DoctorChannels), ...Object.values(DoctorEvents)],
  tests: Object.values(TestsChannels),
  stores: Object.values(StoresChannels),
  github: Object.values(GitHubChannels),
  settings: [...Object.values(SettingsChannels), ...Object.values(SettingsEvents)],
};

const quiet: Transport = { invoke: async () => undefined, on: () => () => undefined };

describe('modules', () => {
  it('namespace every channel and event by module, so two can never collide', () => {
    const all = ModuleIds.flatMap((id) => Channels[id].map((channel) => ({ id, channel })));

    for (const { id, channel } of all) {
      expect(channel.startsWith(`${id}:`)).toBe(true);
    }

    expect(new Set(all.map((entry) => entry.channel)).size).toBe(all.length);
  });

  it('expose one bridge per module, the application events, and nothing else', () => {
    expect(Object.keys(createApi(quiet)).sort()).toEqual([...ModuleIds, 'events'].sort());
  });

  it('send each call on its own channel', async () => {
    const sent: unknown[][] = [];
    const api = createApi({
      ...quiet,
      invoke: async (...args: unknown[]) => {
        sent.push(args);
      },
    });

    await api.devices.boot('local:avd:Pixel_10_Pro');
    await api.devices.link('local:serial:emulator-5554', 'orbit://join/ABC123', false);
    await api.doctor.run();
    await api.settings.save('macHost', 'studio');
    await api.settings.save('macRepo', '~/src/orbit', 'project');
    await api.github.deleteRuns([1, 2]);
    await api.github.merge(7, 'a'.repeat(40));

    expect(sent).toEqual([
      ['devices:boot', 'local:avd:Pixel_10_Pro'],
      ['devices:link', 'local:serial:emulator-5554', 'orbit://join/ABC123', false],
      ['doctor:run'],
      ['settings:save', 'macHost', 'studio', 'app'],
      ['settings:save', 'macRepo', '~/src/orbit', 'project'],
      ['github:delete-runs', [1, 2]],
      ['github:merge', 7, 'a'.repeat(40)],
    ]);
  });

  it('subscribe only on the module event it names', () => {
    const subscribed: string[] = [];
    const api = createApi({
      ...quiet,
      on: (channel) => {
        subscribed.push(channel);

        return () => undefined;
      },
    });

    api.devices.onLogLines(() => undefined);
    api.devices.onRoute(() => undefined);
    api.events.on('settings.changed', () => undefined);
    api.events.on('job.changed', () => undefined);

    // Every application event shares one channel and one listener on it.
    expect(subscribed).toEqual(['devices:log-lines', 'devices:route', 'app:event']);
  });
});
