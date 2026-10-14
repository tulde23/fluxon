import { describe, expect, it } from 'vitest';

import devices from '../locales/en-US/devices.json';
import { androidBuildForm, androidFormFactor, buildFits, deviceTakes, iosBuildForm, noBuildWords, WearVersionCodeFloor } from '../src/modules/devices/fit.ts';
import { createT } from '../src/shared/i18n.ts';
import type { Device } from '../src/shared/types.ts';

const phone = { machine: 'local', platform: 'android', formFactor: 'phone' } as const;
const watch = { machine: 'local', platform: 'android', formFactor: 'watch' } as const;
const iphone = { machine: 'mac', platform: 'ios', formFactor: 'phone', os: 'iOS 26.5' } as const;
const appleWatch = { machine: 'mac', platform: 'ios', formFactor: 'watch', os: 'watchOS 26.5' } as const;

describe('androidBuildForm', () => {
  it('reads what orb build copies to dist/ and the Gradle project a build came out of', () => {
    expect(androidBuildForm('dist\\orbit-watch-1.0.0.apk')).toBe('watch');
    expect(androidBuildForm('dist/orbit-phone-1.0.0.apk')).toBe('phone');
    expect(androidBuildForm('watch\\wear\\app\\build\\outputs\\apk\\debug\\app-debug.apk')).toBe('watch');
    expect(androidBuildForm('client/android/app/build/outputs/apk/release/app-release.apk')).toBe('phone');
  });

  it('goes by the versionCode where Gradle wrote one, as Play does', () => {
    expect(androidBuildForm('client/android/app/build/outputs/apk/debug/app-debug.apk', WearVersionCodeFloor + 11)).toBe('watch');
    expect(androidBuildForm('watch/wear/app/build/outputs/apk/debug/app-debug.apk', 58)).toBe('phone');
    expect(androidBuildForm('dist/orbit-phone-1.0.0.apk', WearVersionCodeFloor)).toBe('watch');
  });

  it('reads only the path under the repository, so a folder named like a watch build changes nothing', () => {
    // The old test ran over the absolute path, where a worktree called orbit-watch-…
    // would make the phone's own APK a watch's.
    expect(androidBuildForm('client/android/app/build/outputs/apk/release/app-release.apk')).toBe('phone');
    expect(androidBuildForm('dist/orbit-phone-orbit-watch.apk')).toBe('phone');
  });

  it('places nothing it cannot tell', () => {
    expect(androidBuildForm('dist/something.apk')).toBeNull();
    expect(androidBuildForm('elsewhere/app-debug.apk', Number.NaN)).toBeNull();
  });
});

describe('iosBuildForm', () => {
  it('needs the SDK directory and the product to agree', () => {
    expect(iosBuildForm('/Users/x/Library/Developer/Xcode/DerivedData/Orbit-abc/Build/Products/Debug-iphonesimulator/Orbit.app')).toBe('phone');
    expect(iosBuildForm('/Users/x/development/orbit/client/ios/build/Debug-watchsimulator/OrbitWatch.app')).toBe('watch');
    expect(iosBuildForm('/Users/x/DerivedData/Orbit-abc/Build/Products/Release-iphonesimulator/OrbitWatch.app')).toBeNull();
    expect(iosBuildForm('/Users/x/DerivedData/Orbit-abc/Build/Products/Debug-watchsimulator/Orbit.app')).toBeNull();
  });

  it('does not offer the watch app embedded inside the phone app a second time', () => {
    expect(iosBuildForm('/Users/x/client/ios/build/Build/Products/Debug-iphonesimulator/Orbit.app/Watch/OrbitWatch.app')).toBeNull();
  });
});

describe('androidFormFactor', () => {
  it("believes the device's own answer over its name", () => {
    expect(androidFormFactor({ watch: true, model: 'Pixel 10 Pro' })).toBe('watch');
    expect(androidFormFactor({ watch: false, avd: 'Wear_Small_Round' })).toBe('phone');
  });

  it('falls back to the names when the device could not be asked', () => {
    // A Pixel Watch over Wi-Fi whose getprop timed out was a phone, offered the phone's builds.
    expect(androidFormFactor({ model: 'Pixel Watch 2', product: 'eos' })).toBe('watch');
    expect(androidFormFactor({ avd: 'Wear_OS_5_Large_Round' })).toBe('watch');
    expect(androidFormFactor({ product: 'sdk_gwear_x86_64' })).toBe('watch');
    expect(androidFormFactor({ avd: 'Pixel_10_Pro' })).toBe('phone');
    expect(androidFormFactor({})).toBe('phone');
  });
});

describe('buildFits', () => {
  it('offers a Wear APK only to a watch, and a phone APK only to a phone', () => {
    expect(buildFits(watch, phone)).toBe(false);
    expect(buildFits(phone, watch)).toBe(false);
    expect(buildFits(watch, watch)).toBe(true);
    expect(buildFits(phone, phone)).toBe(true);
  });

  it('offers an iPhone build only to an iPhone, a watch build only to a watch, and Android only to Android', () => {
    expect(buildFits(iphone, appleWatch)).toBe(false);
    expect(buildFits(appleWatch, iphone)).toBe(false);
    expect(buildFits(iphone, iphone)).toBe(true);
    expect(buildFits(appleWatch, appleWatch)).toBe(true);
    expect(buildFits({ ...phone, machine: 'mac' }, iphone)).toBe(false);
    expect(buildFits({ ...iphone, machine: 'local' }, phone)).toBe(false);
  });

  it('offers nothing to a device on the other machine from its build', () => {
    expect(buildFits(phone, { ...phone, machine: 'mac' })).toBe(false);
  });

  it('offers nothing to a simulator Orbit has no app for', () => {
    expect(deviceTakes({ ...iphone, os: 'tvOS 26.5' })).toBeNull();
    expect(buildFits(iphone, { ...iphone, os: 'tvOS 26.5' })).toBe(false);
    expect(buildFits(iphone, { ...iphone, os: 'xrOS 26.5' })).toBe(false);
  });
});

describe('noBuildWords', () => {
  const t = createT(devices);

  it('says which kind of build each device takes', () => {
    const forms: Pick<Device, 'platform' | 'formFactor' | 'os'>[] = [phone, watch, iphone, appleWatch];
    const words = forms.map((device) => noBuildWords(t, device));

    expect(new Set(words).size).toBe(4);
    words.forEach((line) => expect(line).not.toContain('{{'));
  });

  it('names a runtime there is no build for', () => {
    expect(noBuildWords(t, { ...iphone, os: 'tvOS 26.5' })).toContain('tvOS 26.5');
  });
});
