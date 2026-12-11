import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import project from '../locales/en-US/project.json';
import { bundleIdIn, detectApps, initText, withMac } from '../src/project/detect.ts';
import { type MacFindings, macProbeScript, parseMacProbe } from '../src/project/probe.ts';
import { findProjectFile, parseProject, type Problem, ProblemCodes, type ProblemCode } from '../src/project/project.ts';
import { createT } from '../src/shared/i18n.ts';

const t = createT(project);

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-project-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const yaml = (...lines: string[]) => `${lines.join('\n')}\n`;

const Header = ['fluxon: 1', 'name: Orbit', 'apps:'];

const codes = (problems: readonly Problem[]): ProblemCode[] => problems.map((problem) => problem.code);

describe('parseProject', () => {
  it('reads a whole project, with every default filled in', () => {
    put('client/app.json', JSON.stringify({ expo: { version: '1.0.5' } }));
    put('client/scripts/watch.mjs');
    put('watch/wear/gradlew');
    put('watch/wear/app/build.gradle.kts', 'versionName = "1.0.5"');

    const read = parseProject(
      yaml(
        ...Header,
        '  phone:',
        '    framework: expo',
        '    root: client',
        '    android:',
        '      id: app.stayorbit',
        '      signing: keylo:orbit/android-upload',
        '      play: { key: env:PLAY_KEY }',
        '    ios:',
        '      scheme: Orbit',
        '      id: app.stayorbit',
        '      team: ABCDE12345',
        '      appStore: { key: file:~/keys/asc.p8, keyId: ABC123DEF4, issuer: env:ASC_ISSUER_ID }',
        '      hooks:',
        '        beforeBuild: node scripts/watch.mjs',
        '  wear:',
        '    framework: android',
        '    root: watch/wear',
        '    android:',
        '      id: app.stayorbit',
        '      versionCodeBase: 100000',
        'versions:',
        '  marketing: client/app.json#expo.version',
        'recipes:',
        '  seed: node scripts/seed-demo.mjs',
        '  pods: { run: pod install, platform: ios, cwd: client }',
      ),
      dir,
    );

    expect(read.problems).toEqual([]);
    expect(read.project).toEqual({
      name: 'Orbit',
      apps: [
        {
          key: 'phone',
          framework: 'expo',
          root: 'client',
          android: {
            root: 'client/android',
            module: 'app',
            id: 'app.stayorbit',
            versionCodeBase: 0,
            signing: { keylo: 'orbit/android-upload' },
            play: { key: { kind: 'env', name: 'PLAY_KEY' }, track: 'internal' },
            hooks: {},
          },
          ios: {
            root: 'client/ios',
            scheme: 'Orbit',
            id: 'app.stayorbit',
            team: 'ABCDE12345',
            appStore: { key: { kind: 'file', name: '~/keys/asc.p8' }, keyId: 'ABC123DEF4', issuer: { kind: 'env', name: 'ASC_ISSUER_ID' } },
            hooks: { beforeBuild: 'node scripts/watch.mjs' },
          },
        },
        {
          key: 'wear',
          framework: 'android',
          root: 'watch/wear',
          android: { root: 'watch/wear', module: 'app', id: 'app.stayorbit', versionCodeBase: 100000, hooks: {} },
        },
      ],
      versions: { marketing: { file: 'client/app.json', key: 'expo.version' }, numbers: 'store' },
      recipes: [
        { name: 'seed', run: 'node scripts/seed-demo.mjs', platform: 'android', cwd: '.' },
        { name: 'pods', run: 'pod install', platform: 'ios', cwd: 'client' },
      ],
      devices: { links: [], pushes: [], typing: [] },
    });
  });

  it('names a misspelled key, and where it is', () => {
    put('client/app.json', '{}');

    const read = parseProject(yaml(...Header, '  phone:', '    framework: expo', '    root: client', '    android:', '      id: app.stayorbit', '      singing: keylo:x'), dir);

    expect(read.project).toBeUndefined();
    expect(read.problems).toEqual([{ severity: 'error', line: 9, column: 7, code: 'unknownKeyNear', values: { key: 'singing', near: 'signing' } }]);
  });

  it('lists the keys a far-off one could have been', () => {
    const read = parseProject(yaml('fluxon: 1', 'name: x', 'apps: {}', 'colour: blue'), dir);

    expect(codes(read.problems)).toContain('unknownKey');
    expect(read.problems.find((problem) => problem.code === 'unknownKey')?.values.keys).toBe('fluxon, name, icon, apps, versions, recipes, devices');
  });

  it('places a syntax error and a duplicate key', () => {
    expect(parseProject('fluxon: 1\nname: a\nname: b\n', dir).problems).toMatchObject([{ code: 'syntax', line: 3, column: 1 }]);
    expect(parseProject('apps:\n  a: [1\n', dir).problems[0]).toMatchObject({ code: 'syntax' });
  });

  it('refuses another schema, and an empty file', () => {
    expect(codes(parseProject(yaml('fluxon: 2', 'name: x', 'apps: {}'), dir).problems)).toContain('schema');
    expect(codes(parseProject('', dir).problems)).toEqual(['empty']);
    expect(codes(parseProject(yaml('name: x', 'apps: {}'), dir).problems)).toContain('missing');
  });

  it('checks ids, teams and names', () => {
    put('a/x');

    const read = parseProject(
      yaml(
        ...Header,
        '  Phone:',
        '    framework: expo',
        '    root: a',
        '    android: { id: stayorbit }',
        '    ios: { scheme: A, id: "app stay", team: abc }',
      ),
      dir,
    );

    expect(codes(read.problems)).toEqual(['badName', 'badApplicationId', 'badBundleId', 'badTeam']);
  });

  it('holds each framework to its platforms', () => {
    put('a/x');

    expect(codes(parseProject(yaml(...Header, '  a:', '    framework: android', '    root: a', '    ios: { scheme: A, id: a.b }'), dir).problems)).toEqual([
      'wrongPlatform',
    ]);
    expect(codes(parseProject(yaml(...Header, '  a:', '    framework: expo', '    root: a'), dir).problems)).toEqual(['noPlatform']);
    expect(codes(parseProject(yaml(...Header, '  a:', '    framework: cordova', '    root: a', '    android: { id: a.b }'), dir).problems)).toEqual([
      'badFramework',
    ]);
  });

  it('reports an empty block as what it lacks', () => {
    put('a/x');

    const read = parseProject(yaml(...Header, '  a:', '    framework: expo', '    root: a', '    android:', '      # id: later'), dir);

    expect(read.problems).toMatchObject([{ code: 'missing', values: { key: 'id' } }]);
  });

  it('keeps every path inside the project, and only warns about a missing one', () => {
    expect(codes(parseProject(yaml(...Header, '  a:', '    framework: android', '    root: ../elsewhere', '    android: { id: a.b }'), dir).problems)).toEqual([
      'badPath',
    ]);
    expect(codes(parseProject(yaml(...Header, '  a:', '    framework: android', '    root: C:/x', '    android: { id: a.b }'), dir).problems)).toEqual([
      'badPath',
    ]);

    const missing = parseProject(yaml(...Header, '  a:', '    framework: android', '    root: not-here', '    android: { id: a.b }'), dir);

    expect(missing.problems).toMatchObject([{ code: 'pathNotFound', severity: 'warning' }]);
    expect(missing.project?.apps[0]?.android?.root).toBe('not-here');
  });

  it("warns about a node hook whose script isn't there, relative to the app's root", () => {
    put('mobile/app.json', '{}');
    put('mobile/scripts/build.mjs');
    put('scripts/top.mjs');

    const app = (...hooks: string[]) => yaml(...Header, '  a:', '    framework: expo', '    root: mobile', '    android:', '      id: a.b', '      hooks:', ...hooks.map((hook) => `        ${hook}`));

    // Relative to the app's root, not its android folder (which an Expo app may not have yet).
    expect(parseProject(app('beforeBuild: node scripts/build.mjs android --release'), dir).problems).toEqual([]);
    expect(parseProject(app('beforeBuild: node ../scripts/top.mjs'), dir).problems).toEqual([]);

    const stale = parseProject(app('beforeBuild: node ../scripts/build.mjs android', 'afterBuild: node "scripts/gone.mjs"'), dir);

    expect(stale.problems).toMatchObject([
      { code: 'hookScriptNotFound', severity: 'warning', values: { hook: 'beforeBuild', script: '../scripts/build.mjs', root: 'mobile', path: 'scripts/build.mjs' } },
      { code: 'hookScriptNotFound', severity: 'warning', values: { hook: 'afterBuild', script: 'scripts/gone.mjs', path: 'mobile/scripts/gone.mjs' } },
    ]);
    expect(stale.project?.apps[0]?.android?.hooks.beforeBuild).toBe('node ../scripts/build.mjs android');

    // Anything but `node <relative path>` is the hook's own business.
    expect(parseProject(app('beforeBuild: node -e "1"', 'afterBuild: npm run gone'), dir).problems).toEqual([]);
    expect(parseProject(app('beforeBuild: node $HOME/x.mjs', 'afterBuild: node /abs/x.mjs'), dir).problems).toEqual([]);
  });

  it('takes a secret only by reference, and never repeats what was written', () => {
    put('a/x');

    const app = (signing: string) => yaml(...Header, '  a:', '    framework: android', '    root: a', '    android:', '      id: a.b', `      signing: ${signing}`);
    const pasted = parseProject(app('hunter2-the-password'), dir).problems;

    expect(codes(pasted)).toEqual(['badSecret']);
    expect(JSON.stringify(pasted)).not.toContain('hunter2');
    expect(codes(parseProject(app('{ keystore: file:keys/upload.jks, alias: upload, storePassword: env:STORE }'), dir).problems)).toEqual(['secretFileRelative']);
    expect(codes(parseProject(app('keylo:not a name'), dir).problems)).toEqual(['badSecret']);
    expect(parseProject(app('keylo:orbit/upload'), dir).problems).toEqual([]);
  });

  it("takes signing as its parts, the key password defaulting to the store's", () => {
    put('a/x');

    const app = (signing: string) => yaml(...Header, '  a:', '    framework: android', '    root: a', '    android:', '      id: a.b', `      signing: ${signing}`);
    const read = parseProject(app('{ keystore: env:UPLOAD_STORE_FILE, alias: upload, storePassword: env:UPLOAD_STORE_PASSWORD }'), dir);

    expect(read.problems).toEqual([]);
    expect(read.project?.apps[0]?.android?.signing).toEqual({
      keystore: { kind: 'env', name: 'UPLOAD_STORE_FILE' },
      alias: 'upload',
      storePassword: { kind: 'env', name: 'UPLOAD_STORE_PASSWORD' },
      keyPassword: { kind: 'env', name: 'UPLOAD_STORE_PASSWORD' },
    });
    expect(parseProject(app('{ keystore: file:/k.jks, alias: env:ALIAS, storePassword: keylo:s, keyPassword: keylo:k }'), dir).problems).toEqual([]);
  });

  it('refuses a single reference where several parts are needed, and names the missing ones', () => {
    put('a/x');

    const ios = (appStore: string) => yaml(...Header, '  a:', '    framework: ios', '    root: a', '    ios:', '      scheme: A', '      id: a.b', `      appStore: ${appStore}`);

    expect(parseProject(ios('file:/keys/AuthKey.p8'), dir).problems).toMatchObject([{ code: 'needsParts', values: { key: 'appStore', parts: 'key, keyId, issuer' } }]);
    expect(parseProject(ios('{ key: file:/keys/AuthKey.p8 }'), dir).problems.map((problem) => problem.values.key)).toEqual(['keyId', 'issuer']);
    expect(parseProject(ios('keylo:orbit/app-store'), dir).problems).toEqual([]);
  });

  it('finds the version in JSON or Gradle', () => {
    put('a/x');
    put('app.json', JSON.stringify({ expo: { version: '1.0.5' } }));
    put('wear/app/build.gradle.kts', 'versionCode = 3');

    const versions = (marketing: string) =>
      codes(parseProject(yaml(...Header, '  a:', '    framework: android', '    root: a', '    android: { id: a.b }', 'versions:', `  marketing: ${marketing}`), dir).problems);

    expect(versions('app.json#expo.version')).toEqual([]);
    expect(versions('app.json#expo.name')).toEqual(['versionKeyNotFound']);
    expect(versions('app.json')).toEqual(['badVersionFile']);
    expect(versions('wear/app/build.gradle.kts')).toEqual(['noVersionName']);
    expect(versions('Info.plist')).toEqual(['badVersionFile']);
  });

  it('has words for every problem, with every placeholder filled', () => {
    const values = { parts: 'a, b', key: 'k', keys: 'a, b', near: 'n', found: 'f', supported: 1, choices: 'a, b', name: 'n', platform: 'ios', framework: 'android', path: 'p', file: 'f', detail: 'd', hook: 'h', script: 's', root: 'r', types: '.png .svg' };

    for (const code of ProblemCodes) {
      expect(t(`problems.${code}`, values)).not.toContain('{{');
    }
  });
});

describe('findProjectFile', () => {
  it('walks up to the repository top, and no further', () => {
    put('repo/.git/HEAD');
    put('repo/fluxon.yaml', 'fluxon: 1');
    put('repo/client/src/x');
    put('fluxon.yaml', 'fluxon: 1');
    put('other/.git/HEAD');
    put('other/deep/x');

    expect(findProjectFile(join(dir, 'repo', 'client', 'src'))).toBe(join(dir, 'repo', 'fluxon.yaml'));
    expect(findProjectFile(join(dir, 'other', 'deep'))).toBeUndefined();
  });
});

describe('detectApps', () => {
  it('finds Expo, React Native, Gradle and Xcode apps, and nothing in what it skips', () => {
    put('client/package.json', JSON.stringify({ dependencies: { expo: '57.0.0', 'react-native': '0.85.0' } }));
    put('client/app.json', JSON.stringify({ expo: { name: 'Stay Orbit', version: '1.0.5', android: { package: 'app.stayorbit' }, ios: { bundleIdentifier: 'app.stayorbit' } } }));
    put('client/android/gradlew');
    put('client/android/settings.gradle');
    put('watch/wear/gradlew');
    put('watch/wear/settings.gradle.kts');
    put('watch/wear/app/build.gradle.kts', 'plugins { id("com.android.application") }\napplicationId = "app.stayorbit"\nversionCode = 100026\nversionName = "1.0.5"');
    put('rn/package.json', JSON.stringify({ version: '2.0.0', dependencies: { 'react-native': '0.85.0' } }));
    put('rn/ios/Bare.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.bare.app.tests;\nPRODUCT_BUNDLE_IDENTIFIER = com.bare.app;');
    put('mac/Tool.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = "com.tool";');
    put('web/package.json', JSON.stringify({ dependencies: { next: '16' } }));
    put('node_modules/some-app/package.json', JSON.stringify({ dependencies: { expo: '1' } }));
    put('node_modules/some-app/app.json', '{}');

    const apps = detectApps(dir);

    expect(apps).toEqual([
      {
        key: 'client',
        name: 'Stay Orbit',
        framework: 'expo',
        root: 'client',
        android: { id: 'app.stayorbit' },
        ios: { scheme: 'StayOrbit', id: 'app.stayorbit' },
        version: 'client/app.json#expo.version',
      },
      { key: 'mac', framework: 'ios', root: 'mac', ios: { scheme: 'Tool', id: 'com.tool' } },
      { key: 'rn', framework: 'react-native', root: 'rn', ios: { scheme: 'Bare', id: 'com.bare.app' }, version: 'rn/package.json#version' },
      { key: 'wear', framework: 'android', root: 'watch/wear', android: { id: 'app.stayorbit', versionCodeBase: 100000 }, version: 'watch/wear/app/build.gradle.kts' },
    ]);
  });

  it('writes a file that reads back without an error', () => {
    put('client/package.json', JSON.stringify({ dependencies: { expo: '57.0.0' } }));
    put('client/app.json', JSON.stringify({ expo: { name: 'Orbit', version: '1.0.5', android: { package: 'app.stayorbit' }, ios: { bundleIdentifier: 'app.stayorbit' } } }));

    const text = initText('orbit', detectApps(dir), t);
    const read = parseProject(text, dir);

    expect(read.problems).toEqual([]);
    expect(read.project?.apps.map((app) => [app.key, app.android?.id, app.ios?.scheme])).toEqual([['client', 'app.stayorbit', 'Orbit']]);
  });

  it('leaves what it could not find for the check to name', () => {
    put('client/package.json', JSON.stringify({ dependencies: { expo: '57.0.0' } }));
    put('client/app.config.ts', 'export default {}');

    const read = parseProject(initText('x', detectApps(dir), t), dir);

    expect(read.problems.map((problem) => [problem.code, problem.values.key])).toEqual([
      ['missing', 'id'],
      ['missing', 'scheme'],
      ['missing', 'id'],
    ]);
  });

  it('names an app at the repository root, and the project, by the app, never the checkout folder', async () => {
    const { projectNameOf } = await import('../src/project/detect.ts');
    const checkout = join(dir, 'fluxon-yaml');

    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'inkstat', dependencies: { expo: '58.0.0' } }));
    writeFileSync(join(checkout, 'app.json'), JSON.stringify({ expo: { name: 'InkStat', android: { package: 'com.inkstat.app' } } }));

    const apps = detectApps(checkout);

    expect(apps.map((app) => [app.key, app.name])).toEqual([['inkstat', 'InkStat']]);
    expect(projectNameOf(apps, checkout)).toBe('InkStat');
    expect(projectNameOf([], checkout)).toBe('fluxon-yaml');
  });

  it('takes the app bundle id, not its tests', () => {
    expect(bundleIdIn('PRODUCT_BUNDLE_IDENTIFIER = "a.b.c.watchkitapp";\nPRODUCT_BUNDLE_IDENTIFIER = a.b.c;')).toBe('a.b.c');
  });
});

describe('the Mac probe', () => {
  it('keeps only lines of the shapes the script prints', () => {
    const found = parseMacProbe(
      [
        'Last login: Tue Nov 24 on ttys001',
        'checkout',
        'distribution|ABCDE12345',
        'distribution|  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Distribution: X (ABCDE12345)"',
        'key|~/.appstoreconnect/private_keys/AuthKey_KEY1234567.p8',
        'key|/etc/passwd',
        'scheme|client|Orbit',
        'team|client|ABCDE12345',
        'bundle|client|app.stayorbit',
        'bundle|client|app.stayorbit.watchkitapp',
        'bundle|client|$(PRODUCT_BUNDLE_IDENTIFIER)',
        'env|client|.env.local|ASC_KEY_PATH',
        'env|client|.env.local|ASC_KEY_ID',
        'env|client|.env.local|ASC_ISSUER_ID',
        'env|client|.bashrc|SECRET',
        'env|../x|.env|A',
      ].join('\n'),
    );

    expect(found).toEqual({
      checkout: true,
      distributionTeams: ['ABCDE12345'],
      appStoreKeys: [{ id: 'KEY1234567', path: '~/.appstoreconnect/private_keys/AuthKey_KEY1234567.p8' }],
      apps: {
        client: {
          scheme: 'Orbit',
          bundleIds: ['app.stayorbit', 'app.stayorbit.watchkitapp'],
          teams: ['ABCDE12345'],
          envNames: { '.env.local': ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_KEY_PATH'] },
        },
      },
    });
    expect(JSON.stringify(found)).not.toContain('0123456789ABCDEF');
  });

  it('runs under sh, cuts certificates down to their team on the Mac, and quotes every root', () => {
    const script = macProbeScript('~/development/orbit', ['client', "it's"]);

    expect(script.startsWith('/bin/sh -c ')).toBe(true);
    expect(script).toContain('Distribution:');
    expect(script).toContain('tr -d');
    expect(script).toContain('R=~/development/orbit;');
  });

  it('reads no checkout from a path it does not trust', () => {
    expect(macProbeScript('~/x; rm -rf ~', ['client'])).not.toContain('R=');
    expect(macProbeScript(undefined, ['client'])).not.toContain('checkout');
  });

  const mac = (apps: MacFindings['apps'], extra: Partial<MacFindings> = {}): MacFindings => ({ checkout: true, apps, distributionTeams: [], appStoreKeys: [], ...extra });

  it('fills the iOS side from the Mac, and writes a file that reads back clean', () => {
    put('client/package.json', JSON.stringify({ dependencies: { expo: '57.0.0' } }));
    put('client/app.json', JSON.stringify({ expo: { name: 'Stay Orbit', version: '1.0.5', android: { package: 'app.stayorbit' } } }));

    const apps = withMac(
      detectApps(dir),
      mac(
        { client: { scheme: 'Orbit', bundleIds: ['app.stayorbit.watchkitapp', 'app.stayorbit'], teams: [], envNames: { '.env.local': ['ASC_ISSUER_ID', 'ASC_KEY_ID', 'ASC_KEY_PATH'] } } },
        { distributionTeams: ['ABCDE12345'] },
      ),
    );

    expect(apps[0]?.ios).toMatchObject({ scheme: 'Orbit', id: 'app.stayorbit', team: 'ABCDE12345' });

    const text = initText('orbit', apps, t);

    expect(text).toContain('appStore: { key: env:ASC_KEY_PATH, keyId: env:ASC_KEY_ID, issuer: env:ASC_ISSUER_ID }');
    expect(parseProject(text, dir).problems).toEqual([]);
  });

  it('leaves a key file it found commented until the issuer is known, and several teams as a choice', () => {
    put('client/package.json', JSON.stringify({ dependencies: { expo: '57.0.0' } }));
    put('client/app.json', JSON.stringify({ expo: { name: 'Orbit', android: { package: 'a.b' }, ios: { bundleIdentifier: 'a.b' } } }));

    const apps = withMac(detectApps(dir), mac({}, { distributionTeams: ['ABCDE12345', 'FGHIJ67890'], appStoreKeys: [{ id: 'KEY1234567', path: '~/private_keys/AuthKey_KEY1234567.p8' }] }));
    const text = initText('orbit', apps, t);

    expect(text).toContain('# appStore: { key: file:~/private_keys/AuthKey_KEY1234567.p8, keyId: KEY1234567, issuer: <issuer id> }');
    expect(text).toContain('# team: ABCDE12345');
    expect(parseProject(text, dir).problems).toEqual([]);
  });
});
