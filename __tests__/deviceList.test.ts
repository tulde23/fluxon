import { describe, expect, it } from 'vitest';

import { alwaysShown, simFamily } from '../src/modules/devices/DeviceList.tsx';
import type { Device } from '../src/shared/types.ts';

const sim = (name: string, os: string, extra: Partial<Device> = {}): Device => ({
  id: `mac:sim:${name}`,
  machine: 'mac',
  platform: 'ios',
  kind: 'simulator',
  name,
  state: 'shutdown',
  os,
  formFactor: 'phone',
  ...extra,
});

describe('folding the simulators', () => {
  it('sorts a simulator into its family by its runtime and name', () => {
    expect(simFamily(sim('iPhone 17 Pro', 'iOS 26.5'))).toBe('iphone');
    expect(simFamily(sim('iPad Pro 13-inch (M5)', 'iOS 26.5'))).toBe('ipad');
    expect(simFamily(sim('Apple Watch Series 11 (46mm)', 'watchOS 26.5', { formFactor: 'watch' }))).toBe('watch');
    expect(simFamily(sim('Apple TV 4K (3rd generation)', 'tvOS 26.5'))).toBe('tv');
    expect(simFamily(sim('Apple Vision Pro', 'visionOS 26.5'))).toBe('vision');
  });

  it('folds only switched-off simulators, and never the chosen one', () => {
    const off = sim('iPhone 17', 'iOS 26.5');

    expect(alwaysShown(off, null)).toBe(false);
    expect(alwaysShown(off, off.id)).toBe(true);
    expect(alwaysShown({ ...off, state: 'running' }, null)).toBe(true);
    expect(alwaysShown({ ...off, state: 'booting' }, null)).toBe(true);
    expect(alwaysShown({ ...off, id: 'local:avd:Pixel_10_Pro', machine: 'local', platform: 'android', kind: 'emulator' }, null)).toBe(true);
  });
});
