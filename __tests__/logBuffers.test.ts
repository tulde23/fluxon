import { describe, expect, it } from 'vitest';

import { defaultLogBufferBytes, parseLogBuffers, parseLogSize, parseOldestEpoch } from '../src/engine/parse.ts';
import { capabilities, logBufferBytes, LogBufferSizes, suggestedLogBufferSize } from '../src/modules/devices/api.ts';
import type { Device } from '../src/shared/types.ts';

// `logcat -g` on the Pixel 10 Pro (API 37) and the Pixel Watch 2, 2026-10-14.
const Phone = `main: ring buffer is 256 KiB (248 KiB consumed, 825 KiB readable), max entry is 5120 B, max payload is 4068 B
system: ring buffer is 256 KiB (255 KiB consumed, 740 KiB readable), max entry is 5120 B, max payload is 4068 B
crash: ring buffer is 256 KiB (64 KiB consumed, 6 KiB readable), max entry is 5120 B, max payload is 4068 B
kernel: ring buffer is 256 KiB (98 KiB consumed, 304 KiB readable), max entry is 5120 B, max payload is 4068 B
`;

const Watch = `main: ring buffer is 4 MiB (61 KiB consumed, 159 KiB readable), max entry is 5120 B, max payload is 4068 B\r
crash: ring buffer is 4 MiB (16 KiB consumed, 222 B readable), max entry is 5120 B, max payload is 4068 B\r
kernel: ring buffer is 4 MiB (0 B consumed, 0 B readable), max entry is 5120 B, max payload is 4068 B\r
`;

// The shape older Android writes.
const Older = `main: ring buffer is 256Kb (227Kb consumed), max entry is 5120b, max payload is 4068b
logcat: something else entirely
`;

describe('parseLogBuffers', () => {
  it('reads a phone at its default', () => {
    expect(parseLogBuffers(Phone)).toEqual([
      { name: 'main', sizeBytes: 256 * 1024, consumedBytes: 248 * 1024 },
      { name: 'system', sizeBytes: 256 * 1024, consumedBytes: 255 * 1024 },
      { name: 'crash', sizeBytes: 256 * 1024, consumedBytes: 64 * 1024 },
      { name: 'kernel', sizeBytes: 256 * 1024, consumedBytes: 98 * 1024 },
    ]);
  });

  it('reads MiB, bytes and CRLF', () => {
    expect(parseLogBuffers(Watch).map((buffer) => [buffer.name, buffer.sizeBytes, buffer.consumedBytes])).toEqual([
      ['main', 4 * 1024 ** 2, 61 * 1024],
      ['crash', 4 * 1024 ** 2, 16 * 1024],
      ['kernel', 4 * 1024 ** 2, 0],
    ]);
  });

  it("reads older Android's spelling and skips anything else", () => {
    expect(parseLogBuffers(Older)).toEqual([{ name: 'main', sizeBytes: 256 * 1024, consumedBytes: 227 * 1024 }]);
    expect(parseLogBuffers('logcat: failed to get the log size\n')).toEqual([]);
  });
});

describe('default size', () => {
  it('reads sizes as logcat -G takes them', () => {
    expect(parseLogSize('16M')).toBe(16 * 1024 ** 2);
    expect(parseLogSize('256k')).toBe(256 * 1024);
    expect(parseLogSize('262144')).toBe(262144);
    expect(parseLogSize('')).toBeUndefined();
    expect(parseLogSize('1.5M')).toBeUndefined();
  });

  it("follows logd's order, then low RAM", () => {
    expect(defaultLogBufferBytes({ persist: '', ro: '', lowRam: '' })).toBe(256 * 1024);
    expect(defaultLogBufferBytes({ persist: '', ro: '', lowRam: 'true' })).toBe(64 * 1024);
    expect(defaultLogBufferBytes({ persist: '', ro: '1M', lowRam: 'true' })).toBe(1024 ** 2);
    expect(defaultLogBufferBytes({ persist: '2M', ro: '1M', lowRam: '' })).toBe(2 * 1024 ** 2);
  });
});

describe('presets', () => {
  const device = (overrides: Partial<Device>): Device => ({
    id: 'local:serial:55271FDCH00C7G',
    machine: 'local',
    platform: 'android',
    kind: 'physical',
    name: 'Pixel 10 Pro',
    state: 'running',
    formFactor: 'phone',
    ...overrides,
  });

  it('is a closed set of plain sizes, inside what logd accepts', () => {
    for (const preset of LogBufferSizes) {
      expect(preset).toMatch(/^\d+[KM]$/);
      expect(logBufferBytes(preset)).toBeGreaterThanOrEqual(64 * 1024);
      expect(logBufferBytes(preset)).toBeLessThanOrEqual(256 * 1024 ** 2);
    }
  });

  it('suggests less for a watch, and both are offered', () => {
    expect(suggestedLogBufferSize(device({}))).toBe('16M');
    expect(suggestedLogBufferSize(device({ formFactor: 'watch' }))).toBe('4M');
    expect(LogBufferSizes).toContain(suggestedLogBufferSize(device({})));
    expect(LogBufferSizes).toContain(suggestedLogBufferSize(device({ formFactor: 'watch' })));
  });

  it('is offered on any running Android device, a phone included, and nowhere else', () => {
    expect(capabilities(device({})).logBuffers).toBe(true);
    expect(capabilities(device({ state: 'shutdown' })).logBuffers).toBe(false);
    expect(
      capabilities(device({ platform: 'ios', kind: 'simulator', machine: 'mac', id: 'mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8' })).logBuffers,
    ).toBe(false);
  });
});

describe('parseOldestEpoch', () => {
  it('reads the first line after the banner, to the millisecond', () => {
    const head = `--------- beginning of main
         1791980873.150  3961  4328 I CHRE    : Got message from nanoapp
         1791980873.151  3961  4328 I twoshay.sensorfusion: Active Query Req Model
`;

    expect(parseOldestEpoch(head)).toBe(1791980873150);
    expect(parseOldestEpoch('--------- beginning of main\n')).toBeUndefined();
  });
});
