import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { projectKeys } from '../src/project/keyStatus.ts';
import { parseProject } from '../src/project/project.ts';

const dir = mkdtempSync(join(tmpdir(), 'fluxon-keystatus-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

mkdirSync(join(dir, 'client'), { recursive: true });
mkdirSync(join(dir, 'watch', 'wear'), { recursive: true });
writeFileSync(join(dir, 'client', 'app.json'), '{}');
writeFileSync(join(dir, 'watch', 'wear', 'gradlew'), '');

const project = (lines: readonly string[]) => {
  const read = parseProject(['fluxon: 1', 'name: Orbit', 'apps:', ...lines, ''].join('\n'), dir);

  expect(read.project).toBeDefined();

  return read.project!;
};

const phoneAndWatch = (signing: string, extra: readonly string[] = []) =>
  project([
    '  client:',
    '    framework: expo',
    '    root: client',
    '    android:',
    '      id: app.stayorbit',
    `      ${signing}`,
    ...extra,
    '  wear:',
    '    framework: android',
    '    root: watch/wear',
    '    android:',
    '      id: app.stayorbit',
    `      ${signing}`,
  ]);

describe('projectKeys', () => {
  it('puts apps sharing a key on one row, its parts marked by what Keylo has', () => {
    const items = new Map([
      ['orbit/android-signing/keystore', 'Android'],
      ['orbit/android-signing/alias', 'Android'],
    ]);
    const signing = projectKeys(phoneAndWatch('signing: keylo:orbit/android-signing'), items).find((key) => key.kind === 'signing');

    expect(signing).toMatchObject({ apps: ['client', 'wear'], state: 'missing', target: 'orbit/android-signing', where: 'keylo:orbit/android-signing' });
    expect(signing?.missing).toEqual(['orbit/android-signing/storePassword']);
    expect(signing?.parts.map((part) => [part.id, part.present, part.asFile, part.secret, part.optional])).toEqual([
      ['keystore', true, true, false, false],
      ['alias', true, false, false, false],
      ['storePassword', false, false, true, false],
      ['keyPassword', false, false, true, true],
    ]);
  });

  it('offers a key not set under the project’s name, one key for every app without one', () => {
    const keys = projectKeys(phoneAndWatch('# no signing yet'), new Map());

    expect(keys.map((key) => [key.kind, key.state, key.apps, key.target])).toEqual([
      ['signing', 'notSet', ['client', 'wear'], 'orbit/android-signing'],
      ['play', 'notSet', ['client', 'wear'], 'orbit/play'],
    ]);
    expect(keys[1]?.parts).toEqual([{ id: '', name: 'orbit/play', asFile: true, secret: false, optional: false, present: false }]);
  });

  it('never offers a new key under a name the yaml already uses', () => {
    const keys = projectKeys(phoneAndWatch('# none', ['      play: { key: keylo:orbit/play, track: internal }']), new Map([['orbit/play', 'Android']]));

    expect(keys.find((key) => key.kind === 'play' && key.state === 'notSet')?.target).toBe('orbit/play-wear');
    expect(keys.find((key) => key.kind === 'play' && key.state === 'inKeylo')?.apps).toEqual(['client']);
  });

  it('says where a key kept elsewhere is, with nothing to type in', () => {
    const keys = projectKeys(
      project(['  client:', '    framework: expo', '    root: client', '    ios:', '      scheme: Orbit', '      id: app.stayorbit', '      appStore: { key: env:ASC_KEY_PATH, keyId: env:ASC_KEY_ID, issuer: env:ASC_ISSUER_ID }']),
      new Map(),
    ).filter((key) => key.kind !== 'keychain');

    expect(keys).toEqual([expect.objectContaining({ kind: 'appStore', state: 'elsewhere', where: 'env:ASC_KEY_PATH, env:ASC_KEY_ID, env:ASC_ISSUER_ID', parts: [] })]);
    expect(keys[0]?.target).toBeUndefined();
  });
});

describe('the Mac keychain password', () => {
  const ios = () =>
    project(['  client:', '    framework: expo', '    root: client', '    ios:', '      scheme: Orbit', '      id: app.stayorbit', '      appStore: keylo:orbit/app-store']);

  it('is listed for a project with iOS, missing until Keylo has mac/keychain', () => {
    const row = projectKeys(ios(), new Map()).find((key) => key.kind === 'keychain');

    expect(row).toMatchObject({ state: 'missing', target: 'mac/keychain', category: 'iOS', where: '' });
    expect(row?.parts).toEqual([{ id: '', name: 'mac/keychain', asFile: false, secret: true, optional: false, present: false }]);
  });

  it('is in Keylo under iOS, and misfiled under anything else', () => {
    expect(projectKeys(ios(), new Map([['mac/keychain', 'iOS']])).find((key) => key.kind === 'keychain')?.state).toBe('inKeylo');
    expect(projectKeys(ios(), new Map([['mac/keychain', 'Android']])).find((key) => key.kind === 'keychain')?.state).toBe('misfiled');
  });

  it('is not listed for a project without iOS', () => {
    expect(projectKeys(phoneAndWatch('# none'), new Map()).some((key) => key.kind === 'keychain')).toBe(false);
  });
});
