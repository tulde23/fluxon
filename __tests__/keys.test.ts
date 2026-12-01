import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import project from '../locales/en-US/project.json';
import { keyloCandidates, keyloNewEnough, keyloVersionOf } from '../src/project/keylo.ts';
import { gradleSigning, keyloHas, KeyPlatform, macReadScript, parseMacRead, planImport, projectSlug, readProperties, rewriteForKeylo } from '../src/project/keys.ts';
import { parseProject } from '../src/project/project.ts';
import { createT } from '../src/shared/i18n.ts';

const t = createT(project);

let dir: string;
let home: string;

function put(path: string, text: string | Buffer = ''): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-keys-repo-'));
  home = mkdtempSync(join(tmpdir(), 'fluxon-keys-home-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const Gradle = ['ORBIT_UPLOAD_STORE_FILE=~/keys/upload.jks', 'ORBIT_UPLOAD_KEY_ALIAS=upload', 'ORBIT_UPLOAD_STORE_PASSWORD=s3cret-store', 'ORBIT_UPLOAD_KEY_PASSWORD=s3cret-key'].join('\n');

const OrbitYaml = [
  'fluxon: 1',
  'name: Orbit',
  'apps:',
  '  client:',
  '    framework: expo',
  '    root: client',
  '    android:',
  '      id: app.stayorbit',
  '      # signing: keylo:<name>   # where the upload keystore is kept',
  '    ios:',
  '      scheme: Orbit',
  '      id: app.stayorbit',
  '      appStore: { key: env:ASC_KEY_PATH, keyId: env:ASC_KEY_ID, issuer: env:ASC_ISSUER_ID }   # set in client/.env.local on the Mac',
  '  wear:',
  '    framework: android',
  '    root: watch/wear',
  '    android:',
  '      id: app.stayorbit',
  '      versionCodeBase: 100000',
  '',
].join('\n');

function orbit() {
  put(join(dir, 'client', 'app.json'), '{}');
  put(join(dir, 'watch', 'wear', 'gradlew'));
  put(join(dir, 'client', '.env.local'), 'PLAY_SERVICE_ACCOUNT_JSON="~/keys/play.json"\nASC_KEY_ID=ABC\n');
  put(join(home, '.gradle', 'gradle.properties'), Gradle);
  put(join(home, 'keys', 'upload.jks'), Buffer.from([0, 1, 2, 10]));
  put(join(home, 'keys', 'play.json'), '{}');

  const read = parseProject(OrbitYaml, dir);

  if (!read.project) {
    throw new Error(JSON.stringify(read.problems));
  }

  return read.project;
}

describe('planImport', () => {
  it('finds Orbit-shaped keys where Orbit keeps them, one key per listing, under each platform', () => {
    const plan = planImport(orbit(), dir, {}, home);

    expect(plan.notFound).toEqual([]);
    expect(plan.groups.map((group) => [group.kind, group.target, group.apps])).toEqual([
      ['signing', 'keylo:orbit/android-signing', ['client', 'wear']],
      ['play', 'keylo:orbit/play', ['client', 'wear']],
      ['appStore', 'keylo:orbit/app-store', ['client']],
    ]);
    expect(plan.groups[0]?.parts.map((part) => [part.name, part.source.kind])).toEqual([
      ['orbit/android-signing/keystore', 'localFile'],
      ['orbit/android-signing/alias', 'localText'],
      ['orbit/android-signing/storePassword', 'localText'],
      ['orbit/android-signing/keyPassword', 'localText'],
    ]);
    expect(plan.groups[1]?.parts).toMatchObject([{ name: 'orbit/play', source: { kind: 'localFile', path: join(home, 'keys', 'play.json') } }]);
    expect(plan.groups[2]?.parts.map((part) => part.source.kind)).toEqual(['macFile', 'macText', 'macText']);
    expect(KeyPlatform).toEqual({ signing: 'Android', play: 'Android', appStore: 'iOS' });
  });

  it('never puts a value where it is described', () => {
    const plan = planImport(orbit(), dir, {}, home);
    const described = JSON.stringify(plan.groups.flatMap((group) => group.parts.map((part) => part.source.where)));

    expect(described).not.toContain('s3cret');
  });

  it('lets Gradle\'s ORG_GRADLE_PROJECT_ variables win, and the key password default to the store\'s', () => {
    put(join(home, '.gradle', 'gradle.properties'), 'APP_UPLOAD_STORE_FILE=/k.jks\nAPP_UPLOAD_KEY_ALIAS=a\nAPP_UPLOAD_STORE_PASSWORD=p');

    const found = gradleSigning({ ORG_GRADLE_PROJECT_APP_UPLOAD_KEY_ALIAS: 'from-env' }, home);

    expect(found?.alias).toMatchObject({ text: 'from-env' });
    expect(found?.keyPassword).toMatchObject({ text: 'p' });
  });

  it('leaves out what is already in Keylo, and names what it could not find', () => {
    put(join(dir, 'a', 'x'));

    const read = parseProject(['fluxon: 1', 'name: X', 'apps:', '  a:', '    framework: android', '    root: a', '    android:', '      id: a.b', '      signing: keylo:x/s', ''].join('\n'), dir);
    const plan = planImport(read.project!, dir, {}, home);

    expect(plan.groups).toEqual([]);
    expect(plan.notFound).toEqual([{ app: 'a', kind: 'play' }]);
  });
});

describe('rewriteForKeylo', () => {
  it('points every app at Keylo and keeps the rest of the file', () => {
    const plan = planImport(orbit(), dir, {}, home);
    const text = rewriteForKeylo(OrbitYaml, plan);
    const read = parseProject(text, dir);

    expect(read.problems).toEqual([]);
    expect(read.project?.apps.map((app) => [app.android?.signing, app.android?.play?.key, app.ios?.appStore])).toEqual([
      [{ keylo: 'orbit/android-signing' }, { kind: 'keylo', name: 'orbit/play' }, { keylo: 'orbit/app-store' }],
      [{ keylo: 'orbit/android-signing' }, { kind: 'keylo', name: 'orbit/play' }, undefined],
    ]);
    expect(text).toContain('versionCodeBase: 100000');
    expect(text).not.toContain('# signing:');
  });
});

describe('keyloHas', () => {
  const items = new Map<string, string | undefined>([
    ['orbit/android-signing/keystore', 'Android'],
    ['orbit/android-signing/alias', 'android'],
    ['orbit/android-signing/storePassword', 'Android'],
    ['orbit/app-store/key', 'iOS'],
    ['orbit/app-store/keyId', 'IOS'],
    ['orbit/app-store/issuer', 'Orbit'],
    ['orbit/play', 'Android'],
  ]);

  it('needs every part by name, in whatever folder, and not the key password', () => {
    expect(keyloHas(items, 'signing', 'orbit/android-signing')).toEqual({ ok: true, missing: [] });
    expect(keyloHas(items, 'play', 'orbit/play').ok).toBe(true);
    expect(keyloHas(items, 'appStore', 'orbit/app-store')).toEqual({ ok: true, missing: [] });
    expect(keyloHas(items, 'play', 'orbit/other')).toEqual({ ok: false, missing: ['orbit/other'] });
  });

  it('finds keys as Keylo 2.5 lists them, each in the folder its name makes', () => {
    // keylo list --json after the folders update: the category is the name's path.
    const folders = new Map([
      ['orbit/android-signing/keystore', 'orbit/android-signing'],
      ['orbit/android-signing/alias', 'orbit/android-signing'],
      ['orbit/android-signing/storePassword', 'orbit/android-signing'],
      ['orbit/play', 'orbit'],
    ]);

    expect(keyloHas(folders, 'signing', 'orbit/android-signing').ok).toBe(true);
    expect(keyloHas(folders, 'play', 'orbit/play').ok).toBe(true);
  });
});

describe('the Mac read', () => {
  it('reads values and files by reference, and refuses names it would not quote', () => {
    expect(macReadScript('~/development/orbit', [{ ref: { kind: 'env', name: 'A; rm -rf ~' }, root: 'client', asFile: false }])).toBeUndefined();
    expect(macReadScript('~/x y', [])).toBeUndefined();
    expect(macReadScript('~/x', [{ ref: { kind: 'keylo', name: 'a' }, root: 'client', asFile: false }])).toBeUndefined();
  });

  it('decodes what it prints, and leaves out what is absent', () => {
    expect(parseMacRead(`0|${Buffer.from('a|b\n').toString('base64')}\n1|!\nnoise\n`)).toEqual(new Map([[0, Buffer.from('a|b\n')]]));
  });

  const sh = spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' });

  it.skipIf(sh.stdout?.trim() !== 'ok')('brings values back whole when run in a real shell', () => {
    const binary = Buffer.from([0, 255, 10, 39, 34, 92, 36]);

    put(join(home, 'repo', 'client', '.env.local'), 'export ASC_KEY_ID="KEY 1\'s"\nASC_KEY_PATH=~/keys/AuthKey.p8\n');
    put(join(home, 'keys', 'AuthKey.p8'), binary);

    const script = macReadScript('~/repo', [
      { ref: { kind: 'env', name: 'ASC_KEY_ID' }, root: 'client', asFile: false },
      { ref: { kind: 'env', name: 'ASC_KEY_PATH' }, root: 'client', asFile: true },
      { ref: { kind: 'file', name: '~/keys/AuthKey.p8' }, root: 'client', asFile: true },
      { ref: { kind: 'env', name: 'NOT_SET_ANYWHERE' }, root: 'client', asFile: false },
    ]);
    const inner = /^\/bin\/sh -c '([\s\S]*)'$/.exec(script ?? '')?.[1]?.replace(/'\\''/g, "'");
    const result = spawnSync('sh', ['-c', inner ?? ''], { env: { ...process.env, HOME: home.replace(/\\/g, '/') }, encoding: 'utf8' });
    const values = parseMacRead(result.stdout);

    expect(values.get(0)?.toString('utf8')).toBe("KEY 1's");
    expect(values.get(1)).toEqual(binary);
    expect(values.get(2)).toEqual(binary);
    expect(values.has(3)).toBe(false);
  });
});

describe('Keylo itself', () => {
  it('reads its version, and looks in the newest install places before the PATH', () => {
    expect(keyloVersionOf('keylo 2.3.31 · built 2026-11-20 · 8d7f1e0')).toBe('2.3.31');
    // 2.3.31's run --file refused a keystore; 2.4.32 hands it over.
    expect(['1.2.0', '2.3.31', '2.4.31', '2.4.32', '2.5.0', '3.0.0'].map(keyloNewEnough)).toEqual([false, false, false, true, true, true]);
    expect(keyloCandidates({ FLUXON_KEYLO: '/opt/keylo' }, 'linux', home)).toEqual(['/opt/keylo', 'keylo']);
  });

  it('has words for every kind and state', () => {
    for (const kind of ['signing', 'play', 'appStore'] as const) {
      expect(t(`keys.kind.${kind}`).length).toBeGreaterThan(0);
    }

    for (const state of ['notSet', 'missing', 'inKeylo', 'elsewhere'] as const) {
      expect(t(`keys.line.${state}`, { app: 'a', kind: 'k', where: 'w', missing: 'm' })).not.toContain('{{');
    }
  });

  it('makes a Keylo name from the project\'s', () => {
    expect(projectSlug('Orbit')).toBe('orbit');
    expect(projectSlug('My App!')).toBe('my-app');
    expect(readProperties('# x=1\nA = "b"\nexport C=d').get('A')).toBe('b');
  });
});
