import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseProject } from '../src/project/project.ts';
import { findProjectIcon, iconPathOk } from '../src/project/projectIcon.ts';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

function folder(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'fluxon-icon-'));

  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), body);
  }

  return root;
}

const yaml = (icon?: string) => `fluxon: 1\nname: demo\n${icon ? `icon: ${icon}\n` : ''}apps:\n  phone:\n    framework: expo\n    root: app\n    android:\n      id: com.example.demo\n`;

describe('a project tab picture', () => {
  it('is the icon fluxon.yaml names, ahead of the app\'s own', () => {
    const root = folder({
      'fluxon.yaml': yaml('brand/mark.svg'),
      'brand/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'app/app.json': JSON.stringify({ expo: { name: 'Demo', icon: './assets/icon.png' } }),
      'app/package.json': JSON.stringify({ dependencies: { expo: '1' } }),
      'app/assets/icon.png': png,
    });

    expect(findProjectIcon(root)).toBe(join(root, 'brand', 'mark.svg'));
  });

  it('is never a file outside the project, nor anything but a picture', () => {
    expect(iconPathOk('../secret.png')).toBe(false);
    expect(iconPathOk('C:/x.png')).toBe(false);
    expect(iconPathOk('/etc/x.png')).toBe(false);
    expect(iconPathOk('notes.txt')).toBe(false);
    expect(iconPathOk('assets/icon.png')).toBe(true);

    const root = folder({ 'fluxon.yaml': yaml('../outside.png') });

    expect(findProjectIcon(root)).toBeUndefined();
  });

  it('falls back to Expo\'s icon, then Android\'s largest launcher icon, then iOS\'s AppIcon', () => {
    const expo = folder({
      'app/app.json': JSON.stringify({ expo: { name: 'Demo', slug: 'demo', icon: './assets/icon.png' } }),
      'app/package.json': JSON.stringify({ name: 'demo', dependencies: { expo: '1' } }),
      'app/assets/icon.png': png,
    });

    expect(findProjectIcon(expo)).toBe(join(expo, 'app', 'assets', 'icon.png'));

    const android = folder({
      gradlew: '',
      'settings.gradle': "include ':app'",
      'app/build.gradle': "plugins { id 'com.android.application' }\nandroid { defaultConfig { applicationId 'com.example.demo' } }",
      'app/src/main/res/mipmap-hdpi/ic_launcher.png': png,
      'app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp': png,
    });

    expect(findProjectIcon(android)).toBe(join(android, 'app', 'src', 'main', 'res', 'mipmap-xxxhdpi', 'ic_launcher.webp'));

    const ios = folder({
      'Demo.xcodeproj/project.pbxproj': 'PRODUCT_BUNDLE_IDENTIFIER = com.example.demo;',
      'Demo/Assets.xcassets/AppIcon.appiconset/small.png': png,
      'Demo/Assets.xcassets/AppIcon.appiconset/large.png': Buffer.concat([png, Buffer.alloc(100)]),
    });

    expect(findProjectIcon(ios)).toBe(join(ios, 'Demo', 'Assets.xcassets', 'AppIcon.appiconset', 'large.png'));
  });

  it('is none for a folder with no app', () => {
    expect(findProjectIcon(folder({ 'readme.md': 'x' }))).toBeUndefined();
  });
});

describe('fluxon.yaml icon:', () => {
  it('is read as a path in the project', () => {
    const root = folder({ 'brand/mark.png': png, 'app/.keep': '' });
    const read = parseProject(yaml('brand/mark.png'), root);

    expect(read.project?.icon).toBe('brand/mark.png');
    expect(read.problems).toEqual([]);
  });

  it('refuses a file that is not a picture, or outside the project, and warns when it is missing', () => {
    const root = folder({ 'app/.keep': '' });

    expect(parseProject(yaml('notes.txt'), root).problems.map((each) => each.code)).toEqual(['badIcon']);
    expect(parseProject(yaml('../mark.png'), root).problems.map((each) => each.code)).toEqual(['badPath']);
    expect(parseProject(yaml('brand/mark.png'), root).problems.map((each) => [each.code, each.severity])).toEqual([['pathNotFound', 'warning']]);
  });
});
