import { describe, expect, it } from 'vitest';

import { parseDeviceId } from '../src/modules/devices/service.ts';

describe('parseDeviceId', () => {
  it('reads each form', () => {
    expect(parseDeviceId('local:serial:emulator-5554')).toEqual({ machine: 'local', type: 'serial', value: 'emulator-5554' });
    expect(parseDeviceId('mac:avd:Pixel_10_Pro')).toEqual({ machine: 'mac', type: 'avd', value: 'Pixel_10_Pro' });
    expect(parseDeviceId('mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8')).toMatchObject({ type: 'sim' });
  });

  it('keeps the colon in a wireless serial', () => {
    expect(parseDeviceId('local:serial:192.168.68.60:40123').value).toBe('192.168.68.60:40123');
  });

  it('refuses what could reach a shell, and simulators anywhere but the Mac', () => {
    for (const bad of [
      'local:serial:emulator-5554; reboot',
      'mac:avd:$(id)',
      'local:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8',
      'mac:sim:not-a-udid',
      'plex:serial:emulator-5554',
      'emulator-5554',
    ]) {
      expect(() => parseDeviceId(bad)).toThrow();
    }
  });
});
