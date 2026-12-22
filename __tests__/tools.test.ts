import { describe, expect, it } from 'vitest';

import { isWatchCharacteristics, parseExitInfo, parseMdnsServices, parsePackageInfo, parsePackageUid } from '../src/engine/parse.ts';
import { capabilities } from '../src/modules/devices/api.ts';
import {
  coordinate,
  link,
  metresBetween,
  parseCoordinate,
  point,
  pushPayload,
  route,
  typedText,
} from '../src/modules/devices/validate.ts';
import type { Device } from '../src/shared/types.ts';

// Captured from the Pixel 10 Pro emulator on 2026-09-28, trimmed to three records.
const ExitInfo = `ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)
Last Timestamp of Persistence Into Persistent Storage: 2026-09-28 12:26:36.186
  package: app.stayorbit
    Historical Process Exit for uid=10229
        ApplicationExitInfo #0:
          timestamp=2026-09-28 12:11:49.993 pid=22354 realUid=10229 packageUid=10229 definingUid=10229 user=0
          process=app.stayorbit reason=16 (PACKAGE UPDATED) subreason=0 (UNKNOWN) status=0
          importance=100 pss=0.00 rss=641MB state=empty trace=null
          description=stop com.google.android.webview due to installPackageLI
          anrInfo=null
        ApplicationExitInfo #1:
          timestamp=2026-09-28 12:02:16.935 pid=21872 realUid=10229 packageUid=10229 definingUid=10229 user=0
          process=app.stayorbit reason=10 (USER REQUESTED) subreason=21 (FORCE STOP) status=0
          importance=100 pss=0.00 rss=626MB state=empty trace=null
          description=stop app.stayorbit due to from pid 22337
          anrInfo=null
        ApplicationExitInfo #2:
          timestamp=2026-09-25 03:12:44.123 pid=12345 realUid=10229 packageUid=10229 definingUid=10229 user=0
          process=app.stayorbit reason=3 (LOW MEMORY) subreason=0 (UNKNOWN) status=0
          importance=125 pss=285MB rss=400MB state=empty trace=null
          description=null
          anrInfo=null
`;

describe('Android parsers', () => {
  it('reads each exit, keeping Android labels verbatim', () => {
    const exits = parseExitInfo(ExitInfo);

    expect(exits).toHaveLength(3);
    expect(exits[1]).toMatchObject({ reason: 'USER REQUESTED', subreason: 'FORCE STOP', rss: '626MB', pid: 21872 });
    expect(exits[2]).toMatchObject({ reason: 'LOW MEMORY', pss: '285MB', rss: '400MB', importance: 125 });
    expect(exits[2]?.subreason).toBeUndefined();
    expect(exits[2]?.description).toBeUndefined();
    expect(exits[0]?.timestamp).toBe('2026-09-28 12:11:49.993');
  });

  it('finds the uid of the package asked for, and only that one', () => {
    const out = 'package:app.stayorbit.other uid:10300\npackage:app.stayorbit uid:10229\n';

    expect(parsePackageUid(out, 'app.stayorbit')).toBe(10229);
    expect(parsePackageUid('', 'app.stayorbit')).toBeUndefined();
  });

  it('reads the installed version', () => {
    const out = '    versionCode=2 minSdk=24 targetSdk=36\n    versionName=1.0.0\n    lastUpdateTime=2026-09-28 10:02:40\n';

    expect(parsePackageInfo(out)).toEqual({ version: '1.0.0', build: '2', updated: '2026-09-28 10:02:40', source: 'unknown' });
    expect(parsePackageInfo('Unable to find package: app.stayorbit')).toBeUndefined();
  });

  it('says where the installed copy came from', () => {
    const base = '    versionCode=55 minSdk=24 targetSdk=36\n    versionName=1.0.0\n';
    const play = `${base}    installerPackageName=com.android.vending\n    initiatingPackageName=com.android.vending\n    pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]\n`;
    const adbDebug = `${base}    initiatingPackageName=com.android.shell\n    installerPackageName=null\n    pkgFlags=[ DEBUGGABLE HAS_CODE ALLOW_CLEAR_USER_DATA ]\n`;
    const adbRelease = adbDebug.replace('DEBUGGABLE ', '');
    const other = `${base}    installerPackageName=dev.firebase.appdistribution\n    pkgFlags=[ HAS_CODE ]\n`;

    expect(parsePackageInfo(play)?.source).toBe('play');
    expect(parsePackageInfo(adbDebug)?.source).toBe('adbDebug');
    expect(parsePackageInfo(adbRelease)?.source).toBe('adbRelease');
    expect(parsePackageInfo(other)).toMatchObject({ source: 'other', installer: 'dev.firebase.appdistribution' });
    expect(parsePackageInfo(base)?.source).toBe('unknown');
  });
});

describe('validation', () => {
  it('accepts coordinates and refuses what is not one', () => {
    expect(parseCoordinate('35.2271, -80.8431')).toEqual({ latitude: 35.2271, longitude: -80.8431 });
    expect(parseCoordinate('35.2271 -80.8431')).toEqual({ latitude: 35.2271, longitude: -80.8431 });
    expect(parseCoordinate('91, 0')).toBeUndefined();
    expect(parseCoordinate('Charlotte')).toBeUndefined();
    expect(() => coordinate('1; reboot', 0)).toThrow();
  });

  it('opens orbit:// and https:// links, and nothing else', () => {
    expect(link('orbit://join/ABC123')).toBe('orbit://join/ABC123');
    expect(link('https://stayorbit.app/join/ABC123')).toBe('https://stayorbit.app/join/ABC123');

    for (const bad of ['tel:911', 'intent://x#Intent;end', 'file:///sdcard/x', 'http://stayorbit.app', "orbit://x' ; reboot", 'orbit://a b']) {
      expect(() => link(bad)).toThrow();
    }
  });

  it('types printable ASCII only', () => {
    expect(typedText('dana@orbit.test')).toBe('dana@orbit.test');
    expect(() => typedText('')).toThrow();
    expect(() => typedText('line\nbreak')).toThrow();
    expect(() => typedText('x'.repeat(201))).toThrow();
  });

  it('keeps taps on the screen', () => {
    expect(point(10.4, 20.6)).toEqual({ x: 10, y: 21 });
    expect(() => point(-1, 5)).toThrow();
  });

  it('wants an APNs-shaped payload', () => {
    expect(pushPayload('{"aps":{"alert":"hi"}}')).toBe('{"aps":{"alert":"hi"}}');
    expect(() => pushPayload('{"alert":"hi"}')).toThrow();
    expect(() => pushPayload('not json')).toThrow();
    expect(() => pushPayload(`{"aps":{},"x":"${'y'.repeat(5000)}"}`)).toThrow();
  });

  it('walks a route at the speed asked, ends included', () => {
    const from = { latitude: 35.2271, longitude: -80.8431 };
    const to = { latitude: 35.2361, longitude: -80.8431 };
    const points = route(from, to, 10, 1);

    // One degree of latitude is about 111 km, so 0.009° is about a kilometre: 100 steps.
    expect(Math.round(metresBetween(from, to))).toBeGreaterThan(990);
    expect(points.length).toBe(Math.ceil(metresBetween(from, to) / 10) + 1);
    expect(points[0]).toEqual(from);
    expect(points.at(-1)).toEqual(to);
  });
});

describe('capabilities', () => {
  const device = (overrides: Partial<Device>): Device => ({
    id: 'local:serial:emulator-5554',
    machine: 'local',
    platform: 'android',
    kind: 'emulator',
    name: 'Pixel_10_Pro',
    state: 'running',
    formFactor: 'phone',
    ...overrides,
  });

  it('never simulates a location on a real phone', () => {
    expect(capabilities(device({ kind: 'physical', id: 'local:serial:4B28' })).location).toBe(false);
    expect(capabilities(device({})).location).toBe(true);
  });

  it('keeps push to simulators and taps to Android', () => {
    const sim = device({ platform: 'ios', kind: 'simulator', machine: 'mac', id: 'mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8' });

    expect(capabilities(sim).push).toBe(true);
    expect(capabilities(sim).input).toBe(false);
    expect(capabilities(device({})).push).toBe(false);
    expect(capabilities(device({})).input).toBe(true);
  });

  it('installs Android builds only on devices attached to this PC', () => {
    expect(capabilities(device({ machine: 'mac', id: 'mac:serial:emulator-5554' })).install).toBe(false);
  });

  it('offers Metro only for Android devices attached to this PC', () => {
    expect(capabilities(device({})).metro).toBe(true);
    expect(capabilities(device({ machine: 'mac', id: 'mac:serial:emulator-5554' })).metro).toBe(false);
    expect(capabilities(device({ platform: 'ios', kind: 'simulator', machine: 'mac', id: 'mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8' })).metro).toBe(false);
  });

  it('reads who is using location on any Android device, real ones included', () => {
    expect(capabilities(device({ kind: 'physical', id: 'local:serial:55271FDCH00C7G' })).locationUsers).toBe(true);
    expect(capabilities(device({ platform: 'ios', kind: 'simulator', machine: 'mac', id: 'mac:sim:D6E4557A-AE5D-4F40-832C-57B1C03054D8' })).locationUsers).toBe(false);
  });

  it('shuts down only what Boot could have started', () => {
    expect(capabilities(device({})).shutdown).toBe(true);
    expect(capabilities(device({ kind: 'physical', id: 'local:serial:55271FDCH00C7G' })).shutdown).toBe(false);
  });

  it('offers a physical iPhone the App tools and nothing else yet', () => {
    const iphone = device({ platform: 'ios', kind: 'physical', machine: 'mac', id: 'mac:phone:A1B2C3D4-1111-4111-8111-111111111111' });
    const offered = Object.entries(capabilities(iphone)).filter(([, value]) => value).map(([key]) => key);

    expect(offered.sort()).toEqual(['info', 'install', 'launch', 'running', 'uninstall']);
    expect(Object.values(capabilities({ ...iphone, state: 'offline' })).some(Boolean)).toBe(false);
  });

  it('does nothing on a device that is off but be wiped and booted', () => {
    const off = capabilities(device({ state: 'shutdown', id: 'local:avd:Pixel_10_Pro' }));

    expect(Object.entries(off).filter(([, value]) => value).map(([key]) => key)).toEqual(['wipe']);
  });
});

describe('wireless debugging', () => {
  // The connect line as adb printed it on 2026-09-28, and a pairing line in the same shape.
  const services = `List of discovered mdns services
adb-38301RTJWNAM5J-OIi9g2	_adb-tls-connect._tcp	192.168.68.57:44963
adb-38301RTJWNAM5J-OIi9g2	_adb-tls-pairing._tcp	192.168.68.57:40111
Some Printer	_ipp._tcp	192.168.68.20:631
`;

  it('reads both adb services, matched by serial, and nothing else', () => {
    expect(parseMdnsServices(services)).toEqual([
      { name: 'adb-38301RTJWNAM5J-OIi9g2', kind: 'connect', address: '192.168.68.57:44963', serial: '38301RTJWNAM5J' },
      { name: 'adb-38301RTJWNAM5J-OIi9g2', kind: 'pairing', address: '192.168.68.57:40111', serial: '38301RTJWNAM5J' },
    ]);
  });

  it('knows a watch by what it says it is, not its name', () => {
    expect(isWatchCharacteristics('nosdcard,watch')).toBe(true);
    expect(isWatchCharacteristics('nosdcard')).toBe(false);
    expect(isWatchCharacteristics('')).toBe(false);
  });
});

describe('app links', () => {
  it('reads each host and whether it verified', async () => {
    const { parseAppLinks } = await import('../src/engine/parse.ts');
    const phone = '  app.stayorbit:\n    ID: 0409\n    Signatures: [0D:E0]\n    Domain verification state:\n      stayorbit.app: 1024\n';
    const emulator = phone.replace('1024', 'verified');

    expect(parseAppLinks(phone)).toEqual([{ host: 'stayorbit.app', state: '1024', verified: false }]);
    expect(parseAppLinks(emulator)).toEqual([{ host: 'stayorbit.app', state: 'verified', verified: true }]);
    expect(parseAppLinks('')).toEqual([]);
  });
});
