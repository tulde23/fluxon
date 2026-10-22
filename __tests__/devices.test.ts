import { describe, expect, it } from 'vitest';

import { openFailure } from '../src/modules/devices/metro.ts';
import { oneTransportEach, parseDeviceId } from '../src/modules/devices/service.ts';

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

describe('oneTransportEach', () => {
  it('shows a watch reached two ways once, under the name that survives a port change', () => {
    const watch = { state: 'running', kind: 'physical', watch: true, hardwareSerial: '38301RTJWNAM5J' } as const;
    const kept = oneTransportEach([
      { ...watch, serial: '192.168.68.57:44963' },
      { ...watch, serial: 'adb-38301RTJWNAM5J-OIi9g2._adb-tls-connect._tcp' },
      { state: 'running', kind: 'physical', serial: '55271FDCH00C7G', hardwareSerial: '55271FDCH00C7G' },
    ]);

    expect(kept.map((device) => device.serial)).toEqual(['adb-38301RTJWNAM5J-OIi9g2._adb-tls-connect._tcp', '55271FDCH00C7G']);
  });

  // Every emulator of one image reports the same hardware serial.
  it('keeps every emulator, though they share a hardware serial', () => {
    const emulator = { state: 'running', kind: 'emulator', hardwareSerial: 'EMULATOR37X1X11X0' } as const;

    expect(oneTransportEach([
      { ...emulator, serial: 'emulator-5554', avd: 'Wear_Small_Round' },
      { ...emulator, serial: 'emulator-5556', avd: 'Wear_OS_5_Large_Round' },
      { ...emulator, serial: 'emulator-5558', avd: 'Pixel_10_Pro' },
    ]).map((device) => device.avd)).toEqual(['Wear_Small_Round', 'Wear_OS_5_Large_Round', 'Pixel_10_Pro']);
  });

  it('keeps devices whose serial could not be read', () => {
    expect(oneTransportEach([
      { state: 'offline', kind: 'physical', serial: 'a' },
      { state: 'offline', kind: 'physical', serial: 'b' },
    ])).toHaveLength(2);
  });
});

describe('openFailure', () => {
  // `am start` prints "Starting: Intent" first whether or not anything started.
  it('names an app that is not installed instead of echoing the first line', () => {
    const out = [
      'Starting: Intent { act=android.intent.action.VIEW dat=exp+orbit://expo-development-client/... }',
      'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=exp+orbit://expo-development-client/... flg=0x10000000 }',
    ].join('\n');

    expect(openFailure(out, '')).toMatch(/not installed/);
  });

  it('keeps any other error line, without the Starting line', () => {
    const out = 'Starting: Intent { act=android.intent.action.VIEW }\nError: Activity class does not exist.';

    expect(openFailure(out, '')).toBe('Error: Activity class does not exist.');
  });
});
