import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { metroFolder, openFailure } from '../src/modules/devices/metro.ts';
import type { DeviceApp } from '../src/modules/devices/deviceApps.ts';
import { oneTransportEach, parseDeviceId } from '../src/modules/devices/service.ts';

describe('parseDeviceId', () => {
  it('reads each form', () => {
    expect(parseDeviceId('local:serial:emulator-5554')).toEqual({ machine: 'local', type: 'serial', value: 'emulator-5554' });
    expect(parseDeviceId('mac:avd:Pixel_10_Pro')).toEqual({ machine: 'mac', type: 'avd', value: 'Pixel_10_Pro' });
    expect(parseDeviceId('mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8')).toMatchObject({ type: 'sim' });
    expect(parseDeviceId('mac:phone:A1B2C3D4-1111-4111-8111-111111111111')).toEqual({ machine: 'mac', type: 'phone', value: 'A1B2C3D4-1111-4111-8111-111111111111' });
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
      'local:phone:A1B2C3D4-1111-4111-8111-111111111111',
      'mac:phone:Jo’s iPhone',
      // A hardware UDID is not CoreDevice's identifier: devicectl is only ever given the latter.
      'mac:phone:00008140-0011223344556677',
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

describe('where Metro runs', () => {
  const app = (key: string, root: string, metro: boolean, watch = false): DeviceApp => ({
    key,
    root,
    name: key,
    watch,
    framework: metro ? 'expo' : 'native',
    android: { id: `dev.${key}`, outputs: [], metro },
  });
  const phone = { platform: 'android', formFactor: 'phone' } as const;

  it("runs in the app's own root, not a fixed client folder", () => {
    expect(metroFolder([app('keylo', 'mobile', true)], 'D:/keylo')).toBe(join('D:/keylo', 'mobile'));
    expect(metroFolder([app('phone', 'client', true), app('wear', 'watch/wear', false, true)], 'D:/orbit', phone)).toBe(join('D:/orbit', 'client'));
  });

  it("uses the device's app, and asks which when several apps have JavaScript and no device says", () => {
    const apps = [app('one', 'a', true), app('two', 'b', true)];

    expect(metroFolder(apps, '/p', phone)).toBe(join('/p', 'a'));
    expect(() => metroFolder(apps, '/p')).toThrow(/2 apps with JavaScript/);
  });

  it('refuses a project with no JavaScript app', () => {
    expect(() => metroFolder([app('native', '.', false)], '/p', phone)).toThrow(/Expo and React Native/);
  });
});
