import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import project from '../locales/en-US/project.json';
import { afterClose, type KeyInput, moved, parseSession, shortcutFor, targetIndex } from '../src/main/tabsModel.ts';
import { detectApps, initText } from '../src/project/detect.ts';
import { parseProject } from '../src/project/project.ts';
import { cleanPlan, keyCandidates } from '../src/project/setupPlan.ts';
import { createT } from '../src/shared/i18n.ts';

const t = createT(project);

const key = (k: string, more: Partial<KeyInput> = {}): KeyInput => ({ type: 'keyDown', key: k, control: true, meta: false, shift: false, alt: false, ...more });

describe('the tab keys', () => {
  it("are a browser's, with Ctrl here and ⌘ on a Mac", () => {
    expect(shortcutFor(key('t'), false)).toEqual({ kind: 'new' });
    expect(shortcutFor(key('T', { shift: true }), false)).toEqual({ kind: 'reopen' });
    expect(shortcutFor(key('w'), false)).toEqual({ kind: 'close' });
    expect(shortcutFor(key('Tab'), false)).toEqual({ kind: 'next' });
    expect(shortcutFor(key('Tab', { shift: true }), false)).toEqual({ kind: 'previous' });
    expect(shortcutFor(key('PageUp'), false)).toEqual({ kind: 'previous' });
    expect(shortcutFor(key('3'), false)).toEqual({ kind: 'go', index: 2 });
    expect(shortcutFor(key('9'), false)).toEqual({ kind: 'last' });
    expect(shortcutFor(key('t', { control: false, meta: true }), true)).toEqual({ kind: 'new' });
  });

  it('take nothing else from the page', () => {
    expect(shortcutFor(key('t', { control: false }), false)).toBeUndefined();
    expect(shortcutFor(key('t', { alt: true }), false)).toBeUndefined();
    expect(shortcutFor(key('r'), false)).toBeUndefined();
    expect(shortcutFor(key('c'), false)).toBeUndefined();
    expect(shortcutFor(key('t', { type: 'keyUp' }), false)).toBeUndefined();
    expect(shortcutFor(key('t', { control: true, meta: false }), true)).toBeUndefined();
  });

  it('move through the tabs and wrap round', () => {
    expect(targetIndex({ kind: 'next' }, 2, 3)).toBe(0);
    expect(targetIndex({ kind: 'previous' }, 0, 3)).toBe(2);
    expect(targetIndex({ kind: 'go', index: 5 }, 0, 3)).toBeUndefined();
    expect(targetIndex({ kind: 'last' }, 0, 3)).toBe(2);
    expect(targetIndex({ kind: 'next' }, 0, 0)).toBeUndefined();
  });
});

describe('closing and moving tabs', () => {
  it('shows the tab to the right of a closed one, or its left at the end, as a browser does', () => {
    expect(afterClose([1, 2, 3], 2, 2)).toBe(3);
    expect(afterClose([1, 2, 3], 3, 3)).toBe(2);
    expect(afterClose([1, 2, 3], 1, 3)).toBe(3);
    expect(afterClose([1], 1, 1)).toBeUndefined();
  });

  it('moves a tab and keeps the rest in order', () => {
    expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moved(['a', 'b'], 0, 99)).toEqual(['b', 'a']);
    expect(moved(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });

  it('keeps the tabs for the next start, and never trusts the file', () => {
    expect(parseSession('{"tabs":["D:/a","D:/b"],"active":1}')).toEqual({ tabs: ['D:/a', 'D:/b'], active: 1 });
    expect(parseSession('{"tabs":["D:/a"],"active":7}')).toEqual({ tabs: ['D:/a'], active: 0 });
    expect(parseSession('{"tabs":[1,"",null]}')).toBeUndefined();
    expect(parseSession('not json')).toBeUndefined();
  });
});

describe('the setup steps', () => {
  let dir: string;

  const put = (path: string, text = '') => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fluxon-setup-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("offers Keylo's keys by what they hold, from their names alone", () => {
    const names = [
      'brume/android-signing/keystore',
      'brume/android-signing/alias',
      'brume/android-signing/storePassword',
      'brume/app-store/key',
      'brume/app-store/keyId',
      'brume/app-store/issuer',
      'brume/play',
      'brume/mac/keychain',
      'half/android-signing/keystore',
    ];

    expect(keyCandidates(names)).toEqual({ signing: ['brume/android-signing'], appStore: ['brume/app-store'], play: ['brume/play'] });
  });

  it('writes the keys and the version chosen, and the file reads back with no error', () => {
    put('mobile/pubspec.yaml', 'name: brume\nversion: 1.4.0+212\ndependencies:\n  flutter:\n    sdk: flutter\n');
    put('mobile/android/settings.gradle.kts');
    put('mobile/android/app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { defaultConfig { applicationId = "app.brume" } }\n');
    put('mobile/ios/Runner.xcworkspace/contents.xcworkspacedata');
    put('mobile/ios/Runner.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = app.brume;');

    const [app] = detectApps(dir);
    const plan = cleanPlan({
      name: 'Brume',
      apps: [
        {
          ...app,
          android: { ...app?.android, signingKeylo: 'brume/android-signing', playKeylo: 'brume/play' },
          ios: { ...app?.ios, team: 'ABCDE12345', appStoreKeylo: 'brume/app-store' },
        },
      ],
      marketing: 'mobile/pubspec.yaml',
      numbers: 'file',
    });
    const text = initText(plan.name, plan.apps, t, { marketing: plan.marketing ?? '', numbers: plan.numbers });
    const read = parseProject(text, dir);

    expect(read.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    expect(text).toContain('signing: keylo:brume/android-signing');
    expect(text).toContain('play: { key: keylo:brume/play, track: internal }');
    expect(text).toContain('appStore: keylo:brume/app-store');
    expect(read.project?.versions).toEqual({ marketing: { file: 'mobile/pubspec.yaml' }, numbers: 'file' });
  });

  it('refuses a plan that could put anything but its own values into the file', () => {
    const app = { key: 'ink', framework: 'expo', root: '.' };

    expect(() => cleanPlan({ name: 'X', apps: [] })).toThrow();
    expect(() => cleanPlan({ name: 'X', apps: [{ ...app, framework: 'cordova' }] })).toThrow();
    expect(() => cleanPlan({ name: 'X', apps: [{ ...app, key: 'Ink: {}' }] })).toThrow();
    expect(() => cleanPlan({ name: 'X', apps: [{ ...app, root: '../elsewhere' }] })).toThrow();
    expect(() => cleanPlan({ name: 'X\nfluxon: 2', apps: [app] })).toThrow();

    // A field off its pattern is dropped, never written.
    const kept = cleanPlan({ name: 'X', apps: [{ ...app, android: { id: 'a.b', signingKeylo: 'x"; rm -rf' } }] });

    expect(kept.apps[0]?.android).toEqual({ id: 'a.b' });
  });
});

describe("the setup steps' devices block", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fluxon-setup-devices-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("finds the apps' Wear capabilities, and writes a devices: block that reads back", async () => {
    const { detectWear } = await import('../src/project/detect.ts');
    const write = (path: string, text = '') => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const capability = (name: string) => `<resources><string-array name="android_wear_capabilities"><item>${name}</item></string-array></resources>`;

    write('client/package.json', JSON.stringify({ dependencies: { expo: '57' } }));
    write('client/app.json', JSON.stringify({ expo: { name: 'Ink', android: { package: 'app.ink' }, ios: { bundleIdentifier: 'app.ink' } } }));
    write('client/android/app/src/main/res/values/wear.xml', capability('ink_phone_app'));
    write('watch/wear/gradlew');
    write('watch/wear/settings.gradle.kts');
    write('watch/wear/app/build.gradle.kts', 'plugins { id("com.android.application") }\napplicationId = "app.ink"\nversionCode = 100004\n');
    write('watch/wear/app/src/main/res/values/wear.xml', capability('ink_watch_app'));
    write('tools/pushes/hi.json', '{}');

    const apps = detectApps(dir);

    expect(detectWear(dir, apps)).toEqual({ phone: 'ink_phone_app', watch: 'ink_watch_app' });

    const plan = cleanPlan({
      name: 'Ink',
      apps,
      numbers: 'store',
      devices: {
        links: [{ name: 'Invite on the web', url: 'https://ink.test/join/A1' }, { name: 'Bad', url: 'intent://x' }],
        pushes: [{ name: 'Hello', file: 'tools/pushes/hi.json' }],
        typing: ['dana@ink.test', ''],
        wear: { phone: 'ink_phone_app', watch: 'ink_watch_app' },
      },
    });
    const text = initText(plan.name, plan.apps, t, { numbers: plan.numbers, ...(plan.devices ? { devices: plan.devices } : {}) });
    const read = parseProject(text, dir);

    expect(read.problems.filter((problem) => problem.severity === 'error'), text).toEqual([]);
    expect(read.project?.devices).toEqual({
      links: [{ name: 'Invite on the web', url: 'https://ink.test/join/A1' }],
      pushes: [{ name: 'Hello', file: 'tools/pushes/hi.json' }],
      typing: ['dana@ink.test'],
      wear: { phone: 'ink_phone_app', watch: 'ink_watch_app' },
    });
  });
});
