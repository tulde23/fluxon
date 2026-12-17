import { describe, expect, it } from 'vitest';

import { playDashboard } from '../src/project/project.ts';
import { appleReleases, maybeUploading, newestShot, playReleases, storeSite } from '../src/modules/stores/model.ts';
import { mergeStores } from '../src/modules/stores/saved.ts';
import { planStores, storesView } from '../src/modules/stores/service.ts';
import { parseProject } from '../src/project/project.ts';

const L = 'RELEASE_LIFECYCLE_STATE_';
const tracks = [
  { track: 'internal', releases: [{ name: '212 (2.5.0)', versionCodes: ['212'], status: 'completed' }], review: null },
  {
    track: 'production',
    releases: [
      { name: '2.5.0', versionCodes: ['211'], status: 'completed' },
      { name: '2.4.0', versionCodes: ['204'], status: 'inProgress', userFraction: 0.25 },
    ],
    review: [{ versionCodes: [211], state: `${L}IN_REVIEW` }, { versionCodes: [204], state: `${L}PUBLISHED` }],
  },
  { track: 'wear:production', releases: [{ name: '2.3.2', versionCodes: ['100041'], status: 'completed' }], review: [] },
];

describe('Google Play', () => {
  it('tells live, in review and testing apart, and keeps only this app\'s codes', () => {
    expect(playReleases(tracks, 0, 100_000)).toEqual([
      { stage: 'live', where: 'production', version: '2.4.0', build: '204', state: 'rollingOut', percent: 25 },
      { stage: 'review', where: 'production', version: '2.5.0', build: '211', state: 'inReview' },
      { stage: 'testing', where: 'internal', version: '2.5.0', build: '212', state: 'released' },
    ]);
    expect(playReleases(tracks, 100_000)).toEqual([{ stage: 'live', where: 'wear:production', version: '2.3.2', build: '100041', state: 'released' }]);
  });
});

describe('App Store', () => {
  it('reads a phased release, a rejection and the newest iOS build that has not expired', () => {
    const found = appleReleases({
      versions: [
        { version: '2.5.0', state: 'REJECTED', build: '118' },
        { version: '2.4.0', state: 'READY_FOR_DISTRIBUTION', build: '112', phased: { phasedReleaseState: 'ACTIVE', currentDayNumber: 4 } },
        { version: '2.3.0', state: 'REPLACED_WITH_NEW_VERSION' },
      ],
      builds: [
        { version: '2.5.0', build: '120', expired: true },
        { version: '2.5.0', build: '119', platform: 'IOS', processingState: 'VALID', beta: { internalBuildState: 'IN_BETA_TESTING' } },
      ],
    });

    expect(found).toEqual([
      { stage: 'live', where: 'appStore', version: '2.4.0', build: '112', state: 'rollingOut', day: 4, percent: 10 },
      { stage: 'review', where: 'appStore', version: '2.5.0', build: '118', state: 'rejected' },
      { stage: 'testing', where: 'testFlight', version: '2.5.0', build: '119', state: 'testing' },
    ]);
  });

  it('calls only the highest released version live', () => {
    const versions = ['1.0.9', '1.0.10', '1.0'].map((version) => ({ version, state: 'READY_FOR_DISTRIBUTION' }));

    expect(appleReleases({ versions: [{ version: '1.1', state: 'PREPARE_FOR_SUBMISSION' }, ...versions], builds: [] }).map((each) => [each.stage, each.version])).toEqual([['live', '1.0.10'], ['review', '1.1']]);
  });

  it('shows a state it does not know in the store\'s own word', () => {
    expect(appleReleases({ versions: [{ version: '1.0', state: 'SOMETHING_NEW' }], builds: [] })).toMatchObject([{ state: 'other', raw: 'SOMETHING_NEW' }]);
  });
});

describe('the keys', () => {
  const yaml = `fluxon: 1
name: Trail
apps:
  phone:
    framework: expo
    root: .
    android:
      id: com.trail
      play: { key: keylo:trail/play, track: internal }
    ios:
      scheme: Trail
      id: com.trail
      appStore: keylo:trail/app-store
  wear:
    framework: android
    root: wear
    android:
      id: com.trail
      versionCodeBase: 100000
      play: { key: keylo:trail/play, track: internal }
`;
  const read = parseProject(yaml, '/p');
  const project = read.project!;
  const keylo = { ok: true, path: 'keylo', version: '2.5.0' } as const;
  const having = (...names: string[]) => async () => new Map(names.map((name) => [name, undefined]));
  const all = ['trail/play', 'trail/app-store/key', 'trail/app-store/keyId', 'trail/app-store/issuer'];

  it('hands each key over once, by name, for every app that shares it', async () => {
    expect(read.problems.filter((each) => each.severity === 'error')).toEqual([]);
    const plan = await planStores(project, '/p', keylo, {}, '/h', having(...all));

    expect(plan.files).toEqual(['FLUXON_PLAY_0=trail/play', 'FLUXON_ASC_0_KEY=trail/app-store/key', 'FLUXON_ASC_0_KEYID=trail/app-store/keyId', 'FLUXON_ASC_0_ISSUER=trail/app-store/issuer']);
    expect(plan.play).toEqual([{ env: 'FLUXON_PLAY_0', ids: ['com.trail'] }]);
    expect(plan.apple).toHaveLength(1);
  });

  it('drops a half-found key and still reads the other store', async () => {
    const plan = await planStores(project, '/p', keylo, {}, '/h', having('trail/play', 'trail/app-store/key'));

    expect(plan.files).toEqual(['FLUXON_PLAY_0=trail/play']);
    const view = storesView(project, plan, `noise\n${JSON.stringify({ store: 'play', id: 'com.trail', ok: true, tracks })}\n`);

    expect(view[0]?.stores[0]).toMatchObject({ store: 'appStore', ok: false, problem: 'keyNotFound', detail: 'trail/app-store/keyId' });
    expect(view[0]?.stores[1]).toMatchObject({ ok: true, releases: [{ build: '204' }, { build: '211' }, { build: '212' }] });
    expect(view[1]?.stores[0]).toMatchObject({ ok: true, releases: [{ build: '100041' }] });
  });

  it('says a refused key apart from a store that failed', async () => {
    const plan = await planStores(project, '/p', keylo, {}, '/h', having(...all));
    const view = storesView(project, plan, JSON.stringify({ store: 'play', id: 'com.trail', ok: false, status: 403, error: 'no' }), 'declined');

    expect(view[0]?.stores).toMatchObject([{ problem: 'failed', detail: 'declined' }, { problem: 'notAllowed', detail: 'no' }]);
  });
});

describe('what is kept between reads', () => {
  const ok = { store: 'play', id: 'com.trail', ok: true, releases: [] } as const;
  const failed = { store: 'play', id: 'com.trail', ok: false, problem: 'failed', detail: 'timed out' } as const;

  it('keeps an earlier answer, marked with its own time, when a store does not answer', () => {
    const one = mergeStores({ at: 'T1', apps: [{ app: 'phone', stores: [ok] }] }, [{ app: 'phone', stores: [failed] }], 'T2');
    const two = mergeStores(one, [{ app: 'phone', stores: [failed] }], 'T3');

    expect(two).toMatchObject({ at: 'T3', apps: [{ stores: [{ ok: true, staleSince: 'T1', detail: 'timed out' }] }] });
  });

  it('shows a refused key rather than the earlier answer', () => {
    const merged = mergeStores({ at: 'T1', apps: [{ app: 'phone', stores: [ok] }] }, [{ app: 'phone', stores: [{ ...failed, problem: 'notAllowed' }] }], 'T2');

    expect(merged.apps[0]?.stores[0]).toMatchObject({ ok: false, problem: 'notAllowed' });
  });
});

describe('the picture and the wait', () => {
  it('takes the newest screenshot of this project, platform and form', () => {
    const shot = (id: string, deviceName: string, project: string | undefined, platform: 'android' | 'ios' = 'android') => ({ id, kind: 'screenshot', source: 'hand', name: id, file: `${id}.png`, at: '', deviceName, platform, ...(project ? { project } : {}) }) as const;
    const all = [shot('other', 'Pixel 10', '/q'), shot('unclaimed', 'Pixel 10', undefined), shot('watch', 'Pixel Watch 2', '/p'), shot('phone', 'Pixel 10', '/p'), shot('old', 'Pixel 10', '/p')];

    expect(newestShot(all, '/p', 'android', false)?.id).toBe('phone');
    expect(newestShot(all, '/p', 'android', true)?.id).toBe('watch');
    expect(newestShot(all, '/p', 'ios', false)).toBeUndefined();
  });

  it('waits only for a running Android bundle', () => {
    const run = { kind: 'android', app: 'phone', variant: 'bundle' } as const;

    expect(maybeUploading({ status: 'running', recipe: 'fluxon', run })).toBe(true);
    expect(maybeUploading({ status: 'succeeded', recipe: 'fluxon', run })).toBe(false);
    expect(maybeUploading({ status: 'running', recipe: 'fluxon', run: { ...run, variant: 'debug' } })).toBe(false);
  });
});

describe('the links to each app', () => {
  const dashboard = 'https://play.google.com/console/developers/123/app/456/app-dashboard';

  it('keeps only the two numbers of a Play Console address, and takes nothing else', () => {
    expect(playDashboard('https://play.google.com/console/u/1/developers/123/app/456/tracks/production?tab=x')).toBe(dashboard);
    expect(playDashboard(dashboard)).toBe(dashboard);
    expect(playDashboard('https://play.google.com/console/u/0/developers/123/app-list')).toBeUndefined();
    expect(playDashboard('https://play.google.com.evil.test/console/developers/123/app/456')).toBeUndefined();
  });

  it('links a watch app through the phone app it shares a listing with, and Apple by its id', () => {
    const android = { root: '.', module: 'app', id: 'com.trail', versionCodeBase: 0, hooks: {} };
    const project = { apps: [{ key: 'phone', framework: 'android', root: '.', android: { ...android, play: { key: { kind: 'keylo', name: 'x' }, track: 'internal', console: dashboard } } }, { key: 'watch', framework: 'android', root: 'w', android }] } as const;

    expect(storeSite(project, { store: 'play', id: 'com.trail', ok: true, releases: [] })).toEqual({ url: dashboard, exact: true });
    expect(storeSite(project, { store: 'play', id: 'com.other', ok: true, releases: [] }).exact).toBe(false);
    expect(storeSite(project, { store: 'appStore', id: 'com.trail', ok: true, appId: '99', releases: [] })).toEqual({ url: 'https://appstoreconnect.apple.com/apps/99', exact: true });
  });
});
