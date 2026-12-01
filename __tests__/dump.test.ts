import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { capabilities } from '../src/modules/devices/api.ts';
import { dumpFolderName, dumpManifest, dumpParts } from '../src/modules/devices/dump.ts';

const DumpParts = dumpParts('com.example.app');
import type { Device } from '../src/shared/types.ts';

const phone: Device = {
  id: 'local:serial:55271FDCH00C7G',
  machine: 'local',
  platform: 'android',
  kind: 'physical',
  name: 'Pixel 10 Pro',
  state: 'running',
  address: '55271FDCH00C7G',
  hardwareSerial: '55271FDCH00C7G',
  formFactor: 'phone',
};

describe('DumpParts', () => {
  it('saves each part to its own file', () => {
    const files = DumpParts.map((part) => part.file);

    expect(new Set(files).size).toBe(files.length);
    expect(files).toContain('logcat.txt');
    expect(files).toContain('gms-location.txt');
    expect(files).not.toContain('manifest.json');
  });

  it('names the app only quoted, and reads the whole log rather than following it', () => {
    for (const part of DumpParts) {
      expect(part.line).not.toMatch(/(^|[^'])app\.stayorbit/);
    }

    expect(DumpParts.find((part) => part.file === 'logcat.txt')?.line).toMatch(/-d\b.*-b all/);
  });
});

describe('dumpFolderName', () => {
  it('is the device, then the local date and time', () => {
    expect(dumpFolderName(phone, new Date(2026, 9, 14, 5, 23, 1))).toBe(join('Pixel_10_Pro', '2026-10-14_052301'));
  });

  it('never lets a name leave the folder', () => {
    const name = dumpFolderName({ ...phone, name: '../../Windows/System32' }, new Date(2026, 0, 2, 3, 4, 5));

    expect(name.split(/[\\/]/)).toHaveLength(2);
    expect(name).not.toContain('..');
  });

  it('falls back to the serial when there is no name', () => {
    expect(dumpFolderName({ ...phone, name: '' }, new Date(2026, 0, 2, 3, 4, 5))).toMatch(/^55271FDCH00C7G/);
  });
});

describe('dumpManifest', () => {
  it('lists what failed and reads the installed build', () => {
    const manifest = dumpManifest(
      phone,
      new Date('2026-10-14T11:51:00Z'),
      [
        { file: 'logcat.txt', ok: true, bytes: 10 },
        { file: 'gms-location.txt', ok: false, bytes: 0, error: '(timed out)' },
      ],
      '    versionCode=100012 minSdk=30 targetSdk=35\n    versionName=1.0.0\n    lastUpdateTime=2026-10-14 08:13:18\n',
    );

    expect(manifest.failed).toEqual(['gms-location.txt']);
    expect(manifest.app).toEqual({ version: '1.0.0', build: '100012', updated: '2026-10-14 08:13:18', source: 'unknown' });
    expect(manifest.capturedAt).toBe('2026-10-14T11:51:00.000Z');
  });

  it('says plainly when Orbit is not installed', () => {
    expect(dumpManifest(phone, new Date(), [], 'Unable to find package').app).toBeNull();
  });
});

describe('capabilities.dump', () => {
  it('is Android and running only', () => {
    expect(capabilities(phone).dump).toBe(true);
    expect(capabilities({ ...phone, state: 'offline' }).dump).toBe(false);
    expect(capabilities({ ...phone, platform: 'ios', kind: 'simulator', machine: 'mac', id: 'mac:sim:x' }).dump).toBe(false);
  });
});
