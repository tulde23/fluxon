import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { androidBuildApp, appForDevice, appIdOn, crashFileMatches, type DeviceApp, executableOn, idBelongs, iosBuildApp, simulatorBuildLines } from '../src/modules/devices/deviceApps.ts';
import { deviceAppOf, WatchCodeFloor } from '../src/modules/devices/projectApps.ts';
import { link } from '../src/modules/devices/validate.ts';
import { parseProject } from '../src/project/project.ts';

let dir: string;

const put = (path: string, text = '') => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-device-apps-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Orbit, as its fluxon.yaml describes it: an Expo phone app and a Wear app on one package. */
const OrbitYaml = [
  'fluxon: 1',
  'name: Orbit',
  'apps:',
  '  phone:',
  '    framework: expo',
  '    root: client',
  '    android: { id: app.stayorbit }',
  '    ios: { scheme: Orbit, id: app.stayorbit }',
  '  wear:',
  '    framework: android',
  '    root: watch/wear',
  '    android: { id: app.stayorbit, versionCodeBase: 100000 }',
  'devices:',
  '  links:',
  '    Invite: orbit://join/ABC123',
  '    Invite on the web: https://stayorbit.app/join/ABC123',
  '  pushes:',
  '    Get help: tools/pushes/help.json',
  '  typing:',
  '    - dana@orbit.test',
  '  wear: { phone: orbit_phone_app, watch: orbit_watch_app }',
  '',
].join('\n');

function orbit(): DeviceApp[] {
  put('client/app.json', JSON.stringify({ expo: { name: 'Orbit', slug: 'orbit', scheme: 'orbit' } }));
  put('watch/wear/settings.gradle.kts');
  put('tools/pushes/help.json', '{}');

  const read = parseProject(OrbitYaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project.apps.map((app) => deviceAppOf(app, dir, read.project?.name ?? ''));
}

const phone = { platform: 'android', formFactor: 'phone' } as const;
const watch = { platform: 'android', formFactor: 'watch' } as const;
const iphone = { platform: 'ios', formFactor: 'phone' } as const;
const appleWatch = { platform: 'ios', formFactor: 'watch' } as const;

describe("a project's apps on its devices", () => {
  it("reads each app's ids, schemes and build folders from fluxon.yaml and its app.json", () => {
    const [main, wear] = orbit();

    expect(main).toMatchObject({
      key: 'phone',
      name: 'Orbit',
      watch: false,
      android: { id: 'app.stayorbit', outputs: ['client/android/app/build/outputs'], metro: true },
      ios: { id: 'app.stayorbit', watchId: 'app.stayorbit.watchkitapp', executable: 'Orbit', watchExecutable: 'OrbitWatch' },
      scheme: 'orbit',
      devClientScheme: 'exp+orbit',
    });
    expect(wear).toMatchObject({ key: 'wear', name: 'Orbit', watch: true, android: { outputs: ['watch/wear/app/build/outputs'], metro: false } });
  });

  it("picks a phone's app for a phone and the watch's for a watch, though they share a package", () => {
    const apps = orbit();

    expect(appForDevice(apps, phone)?.key).toBe('phone');
    expect(appForDevice(apps, watch)?.key).toBe('wear');
    expect(appForDevice(apps, iphone)?.key).toBe('phone');
    expect(appIdOn(appForDevice(apps, appleWatch) as DeviceApp, appleWatch)).toBe('app.stayorbit.watchkitapp');
    expect(executableOn(appForDevice(apps, appleWatch) as DeviceApp, appleWatch)).toBe('OrbitWatch');
    expect(appForDevice([], phone)).toBeUndefined();
  });

  it("knows whose an APK is by the output folder it's in, and a dist/ copy by its name", () => {
    const apps = orbit();

    expect(androidBuildApp(apps, 'client/android/app/build/outputs/apk/debug/app-debug.apk')?.key).toBe('phone');
    expect(androidBuildApp(apps, 'watch\\wear\\app\\build\\outputs\\apk\\release\\app-release.apk')?.key).toBe('wear');
    expect(androidBuildApp(apps, 'dist/orbit-watch-1.0.5.apk')?.key).toBe('wear');
    expect(androidBuildApp(apps, 'dist/orbit-phone-1.0.5.apk')?.key).toBe('phone');
    expect(androidBuildApp(apps, 'dist/build.apk', WatchCodeFloor + 28, WatchCodeFloor)?.key).toBe('wear');
    expect(androidBuildApp(apps, 'elsewhere/app-debug.apk')).toBeUndefined();
  });

  it('knows a simulator build by its product and SDK folder, and never twice', () => {
    const apps = orbit();

    expect(iosBuildApp(apps, '/Users/x/DerivedData/Orbit-abc/Build/Products/Debug-iphonesimulator/Orbit.app')).toMatchObject({ form: 'phone' });
    expect(iosBuildApp(apps, '/Users/x/orbit/client/ios/build/fluxon/Build/Products/Debug-watchsimulator/OrbitWatch.app')).toMatchObject({ form: 'watch' });
    // A real device's build (2026-12-22); its watch app nested inside is not offered again.
    expect(iosBuildApp(apps, '/Users/x/DerivedData/Orbit-abc/Build/Products/Release-iphoneos/Orbit.app')).toMatchObject({ form: 'phone' });
    expect(iosBuildApp(apps, '/Users/x/DerivedData/Orbit-abc/Build/Products/Release-iphoneos/Orbit.app/Watch/OrbitWatch.app')).toBeUndefined();
    expect(iosBuildApp(apps, '/Users/x/DerivedData/Orbit-abc/Build/Products/Release-iphoneos/OrbitWatch.app')).toBeUndefined();
    expect(iosBuildApp(apps, '/Users/x/DerivedData/Orbit-abc/Build/Products/Release-iphonesimulator/OrbitWatch.app')).toBeUndefined();
    expect(iosBuildApp(apps, '/Users/x/Products/Debug-iphonesimulator/Orbit.app/Watch/OrbitWatch.app')).toBeUndefined();
    expect(iosBuildApp(apps, '/Users/x/Products/Debug-iphonesimulator/Other.app')).toBeUndefined();
  });

  it("offers a simulator build only when its bundle id is the app's (2026-12-04)", () => {
    const apps = orbit();
    const listed = [
      '1764800000 app.stayorbit /Users/x/DerivedData/Orbit-abc/Build/Products/Debug-iphonesimulator/Orbit.app',
      '1764800001 app.stayorbit.watchkitapp /Users/x/DerivedData/Orbit-abc/Build/Products/Debug-watchsimulator/OrbitWatch.app',
      // Another project's app with the same scheme, in the same DerivedData.
      '1764800002 com.other.orbit /Users/x/DerivedData/Orbit-def/Build/Products/Debug-iphonesimulator/Orbit.app',
      // No Info.plist read: it would not install.
      '1764800003 - /Users/x/DerivedData/Orbit-ghi/Build/Products/Debug-iphonesimulator/Orbit.app',
      'not a line',
      '',
    ].join('\n');

    expect(simulatorBuildLines(apps, listed).map((line) => [line.app.key, line.form, line.modified])).toEqual([
      ['phone', 'phone', 1764800000000],
      ['phone', 'watch', 1764800001000],
    ]);
  });

  it("takes an id as the app's only when it is, or carries its suffix", () => {
    expect(idBelongs('com.keylo.app', 'com.keylo.app')).toBe(true);
    expect(idBelongs('com.keylo.app', 'com.keylo.app.debug')).toBe(true);
    expect(idBelongs('com.keylo.app', undefined)).toBe(true);
    expect(idBelongs('com.keylo.app', 'app.stayorbit')).toBe(false);
    expect(idBelongs('com.keylo.app', 'com.keylo.apple')).toBe(false);
  });

  it("reads only the app's own crash reports", () => {
    const apps = orbit();

    expect(crashFileMatches(apps, 'Orbit-2026-12-01-101010.ips')).toBe(true);
    expect(crashFileMatches(apps, 'OrbitWatch-2026-12-01-101010')).toBe(true);
    expect(crashFileMatches(apps, 'Safari-2026-12-01-101010.ips')).toBe(false);
  });
});

describe('fluxon.yaml devices:', () => {
  it("holds the project's links, notifications, things to type and Wear capabilities", () => {
    put('client/app.json', '{}');
    put('tools/pushes/help.json', '{}');

    expect(parseProject(OrbitYaml, dir).project?.devices).toEqual({
      links: [
        { name: 'Invite', url: 'orbit://join/ABC123' },
        { name: 'Invite on the web', url: 'https://stayorbit.app/join/ABC123' },
      ],
      pushes: [{ name: 'Get help', file: 'tools/pushes/help.json' }],
      typing: ['dana@orbit.test'],
      wear: { phone: 'orbit_phone_app', watch: 'orbit_watch_app' },
    });
  });

  it('refuses a link that would drive the device, and a capability no wear.xml could declare', () => {
    put('client/app.json', '{}');

    const bad = OrbitYaml.replace('orbit://join/ABC123', 'intent://x').replace('orbit_watch_app', 'bad name');
    const codes = parseProject(bad, dir).problems.map((problem) => problem.code);

    expect(codes).toContain('badLink');
    expect(codes).toContain('badCapability');
  });

  it('is empty for a project that says nothing', () => {
    put('client/app.json', '{}');

    expect(parseProject(OrbitYaml.slice(0, OrbitYaml.indexOf('devices:')), dir).project?.devices).toEqual({ links: [], pushes: [], typing: [] });
  });
});

describe('links opened on a device', () => {
  it("takes https and an app's own scheme, and nothing that drives the device", () => {
    expect(link('https://stayorbit.app/join/ABC123')).toBe('https://stayorbit.app/join/ABC123');
    expect(link('myapp://settings')).toBe('myapp://settings');

    for (const refused of ['http://x.test', 'intent://x', 'tel:123', 'file:///etc', 'javascript:alert(1)', 'https://x.test/a b']) {
      expect(() => link(refused)).toThrow();
    }
  });
});
