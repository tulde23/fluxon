import { describe, expect, it } from 'vitest';

import { emulatorArgs } from '../src/engine/android.ts';
import { capabilities } from '../src/modules/devices/api.ts';
import type { Device } from '../src/shared/types.ts';

const base: Device = { id: 'local:avd:Pixel_10_Pro', name: 'Pixel 10 Pro', platform: 'android', kind: 'emulator', machine: 'local', state: 'shutdown' } as Device;

describe('wipe and boot', () => {
  it('wipes and cold-boots an emulator, and keeps later boots able to save a snapshot', () => {
    expect(emulatorArgs('Pixel_10_Pro', true)).toEqual(['-avd', 'Pixel_10_Pro', '-wipe-data', '-no-snapshot-load', '-no-snapshot-save']);
    expect(emulatorArgs('Pixel_10_Pro', false)).toEqual(['-avd', 'Pixel_10_Pro', '-no-snapshot-save']);
    expect(emulatorArgs('Pixel_10_Pro', true)).not.toContain('-no-snapshot');
  });

  it('is offered for emulators and simulators, off or running, never a physical device', () => {
    expect(capabilities(base).wipe).toBe(true);
    expect(capabilities({ ...base, id: 'local:serial:emulator-5554', state: 'running', avd: 'Pixel_10_Pro' }).wipe).toBe(true);
    expect(capabilities({ ...base, id: 'mac:sim:x', platform: 'ios', kind: 'simulator', machine: 'mac' }).wipe).toBe(true);
    expect(capabilities({ ...base, id: 'local:serial:ABC123', kind: 'physical', state: 'running' }).wipe).toBe(false);
  });

  it('is not offered for a running emulator whose AVD is unknown, since the wipe starts that AVD', () => {
    expect(capabilities({ ...base, id: 'local:serial:emulator-5554', state: 'running' }).wipe).toBe(false);
  });
});
