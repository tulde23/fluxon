import { describe, expect, it } from 'vitest';

import devices from '../locales/en-US/devices.json';
import { androidFormFactor, buildFits, deviceTakes, noBuildWords } from '../src/modules/devices/fit.ts';
import { createT } from '../src/shared/i18n.ts';
import type { Device } from '../src/shared/types.ts';

const phone = { machine: 'local', platform: 'android', formFactor: 'phone' } as const;
const watch = { machine: 'local', platform: 'android', formFactor: 'watch' } as const;
const iphone = { machine: 'mac', platform: 'ios', formFactor: 'phone', os: 'iOS 26.5' } as const;
const appleWatch = { machine: 'mac', platform: 'ios', formFactor: 'watch', os: 'watchOS 26.5' } as const;
const realIphone = { ...iphone, kind: 'physical', os: 'iOS 27.2.1' } as const;
const deviceBuild = { ...iphone, iosTarget: 'device' } as const;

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

  it('offers a simulator build only to a simulator, and a device build only to a real iPhone', () => {
    expect(buildFits(iphone, realIphone)).toBe(false);
    expect(buildFits(deviceBuild, iphone)).toBe(false);
    expect(buildFits(deviceBuild, { ...iphone, kind: 'simulator' })).toBe(false);
    expect(buildFits(deviceBuild, realIphone)).toBe(true);
    expect(buildFits({ ...iphone, iosTarget: 'simulator' }, { ...iphone, kind: 'simulator' })).toBe(true);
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
    const words = forms.map((device) => noBuildWords(t, device, 'Ink'));

    expect(new Set(words).size).toBe(4);
    words.forEach((line) => expect(line).not.toContain('{{'));
  });

  it('asks a real iPhone for a device build, not a simulator one', () => {
    const line = noBuildWords(t, realIphone, 'Ink');

    expect(line).toContain('-iphoneos');
    expect(line).not.toBe(noBuildWords(t, iphone, 'Ink'));
  });

  it('names a runtime there is no build for', () => {
    expect(noBuildWords(t, { ...iphone, os: 'tvOS 26.5' }, 'Ink')).toContain('tvOS 26.5');
  });
});
