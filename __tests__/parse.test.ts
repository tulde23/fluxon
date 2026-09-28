import { describe, expect, it } from 'vitest';

import { shellQuote } from '../src/engine/exec.ts';
import {
  isPng,
  isSafeName,
  isUdid,
  parseAdbDevices,
  parseAvdList,
  parseAvdName,
  parseSimctlDevices,
} from '../src/engine/parse.ts';

// Captured from this PC on 2026-09-28, plus a phone row in the shape a USB Pixel gives.
const AdbDevices = `List of devices attached
emulator-5554          device product:sdk_gphone16k_x86_64 model:sdk_gphone16k_x86_64 device:emu64xa16k transport_id:28
emulator-5556          device product:sdk_gwear_x86_64 model:sdk_gwear_x86_64 device:emu64xa transport_id:30
4B281FDAQ000GH         device usb:1-1 product:blazer model:Pixel_10_Pro device:blazer transport_id:31
192.168.68.60:40123    unauthorized transport_id:32
emulator-5558          offline transport_id:33

`;

describe('parseAdbDevices', () => {
  const devices = parseAdbDevices(AdbDevices);

  it('reads every row', () => {
    expect(devices.map((device) => device.serial)).toEqual([
      'emulator-5554',
      'emulator-5556',
      '4B281FDAQ000GH',
      '192.168.68.60:40123',
      'emulator-5558',
    ]);
  });

  it('decides the kind from the serial, never the model', () => {
    // The Pixel's model is the same string as the AVD it collided with in issue #75.
    expect(devices.find((device) => device.model === 'Pixel 10 Pro')?.kind).toBe('physical');
    expect(devices.find((device) => device.serial === '192.168.68.60:40123')?.kind).toBe('physical');
    expect(devices.find((device) => device.serial === 'emulator-5554')?.kind).toBe('emulator');
  });

  it('maps adb states', () => {
    expect(devices.map((device) => device.state)).toEqual(['running', 'running', 'running', 'unauthorized', 'offline']);
  });

  it('skips the daemon start-up chatter', () => {
    const chatter = '* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n';

    expect(parseAdbDevices(chatter)).toEqual([]);
  });
});

describe('AVDs', () => {
  it('lists names and drops log lines', () => {
    const out = 'INFO    | Storing crashdata in: C:\\Temp\\foo\nPixel_10_Pro\r\nWear_OS_5_Large_Round\r\nWear_Small_Round\r\n';

    expect(parseAvdList(out)).toEqual(['Pixel_10_Pro', 'Wear_OS_5_Large_Round', 'Wear_Small_Round']);
  });

  it('reads the running AVD name, not the OK after it', () => {
    expect(parseAvdName('Pixel_10_Pro\r\nOK\r\n')).toBe('Pixel_10_Pro');
    expect(parseAvdName('OK\r\n')).toBeUndefined();
  });
});

describe('parseSimctlDevices', () => {
  // The shape captured from the Mac on 2026-09-28, trimmed to the fields that matter.
  const json = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.watchOS-26-5': [
        { udid: 'D6E4557A-AE5D-4F40-832C-57B1C03054D8', isAvailable: true, state: 'Shutdown', name: 'Apple Watch Series 11 (46mm)' },
      ],
      'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
        { udid: '0C7D3D8B-1B0E-4E7A-9C51-3D2A1F0E9B11', isAvailable: true, state: 'Booted', name: 'iPhone 17 Pro' },
        { udid: '11111111-2222-3333-4444-555555555555', isAvailable: false, state: 'Shutdown', name: 'Gone' },
      ],
    },
  });

  it('names the runtime and maps the state', () => {
    expect(parseSimctlDevices(json)).toEqual([
      { udid: 'D6E4557A-AE5D-4F40-832C-57B1C03054D8', name: 'Apple Watch Series 11 (46mm)', os: 'watchOS 26.5', state: 'shutdown' },
      { udid: '0C7D3D8B-1B0E-4E7A-9C51-3D2A1F0E9B11', name: 'iPhone 17 Pro', os: 'iOS 26.5', state: 'running' },
    ]);
  });
});

describe('validation', () => {
  it('accepts UDIDs and nothing else', () => {
    expect(isUdid('D6E4557A-AE5D-4F40-832C-57B1C03054D8')).toBe(true);
    expect(isUdid('D6E4557A-AE5D-4F40-832C-57B1C03054D8; rm -rf ~')).toBe(false);
  });

  it('accepts serials and AVD names, refusing anything a shell would read', () => {
    for (const ok of ['emulator-5554', 'Pixel_10_Pro', '192.168.68.60:40123', 'Wear_OS_5_Large_Round']) {
      expect(isSafeName(ok)).toBe(true);
    }

    for (const bad of ['', 'a b', "x'y", 'x;y', '$(id)', 'a/b']) {
      expect(isSafeName(bad)).toBe(false);
    }
  });

  it('recognises a PNG by its signature', () => {
    expect(isPng(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true);
    expect(isPng(new TextEncoder().encode('error: device offline'))).toBe(false);
  });
});

describe('shellQuote', () => {
  it('single-quotes, and survives a quote inside', () => {
    expect(shellQuote('Pixel_10_Pro')).toBe("'Pixel_10_Pro'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });
});
