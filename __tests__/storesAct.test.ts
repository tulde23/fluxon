import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { actionResult, offers, openTracks, parseAction, type StoreAction, tracksAbove } from '../src/modules/stores/actions.ts';
import { type ListingMetrics, tiles } from '../src/modules/stores/metrics.ts';
import type { StoreView } from '../src/modules/stores/model.ts';
import { composeNotes, draftNotes, whatsNew } from '../src/modules/stores/notes.ts';
import { narrowed } from '../src/modules/stores/service.ts';
import { parseProject } from '../src/project/project.ts';

const load = createRequire(import.meta.url);
const { main: act } = load('../src/project/stores-act.cjs') as { main: (plan: string, action: string) => Promise<void> };
const { main: measure, table } = load('../src/project/stores-metrics.cjs') as { main: (plan: string) => Promise<void>; table: (text: string, separator: string) => Record<string, string>[] };

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');
const answer = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

let dir: string;
let said: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-act-'));
  said = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void said.push(line));

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

  writeFileSync(join(dir, 'play.json'), JSON.stringify({ client_email: 'a@b.test', private_key: rsa.privateKey }));
  writeFileSync(join(dir, 'asc.p8'), ec.privateKey);
  vi.stubEnv('T_PLAY', join(dir, 'play.json'));
  vi.stubEnv('T_ASC', join(dir, 'asc.p8'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const PlayPlan = { play: [{ env: 'T_PLAY', ids: ['com.trail'] }], apple: [] };
const ApplePlan = { play: [], apple: [{ key: 'T_ASC', keyId: { text: 'K' }, issuer: { text: 'I' }, ids: ['com.trail'] }] };
const outcome = () => actionResult(said.join('\n'));

type Release = { status: string; versionCodes: string[]; userFraction?: number; name?: string; releaseNotes?: { language: string; text: string }[] };

/** A Play that keeps tracks, and takes an edit's only when it is committed. */
function fakePlay(tracks: Record<string, Release[]>, { holdReview = false } = {}) {
  const live = structuredClone(tracks);
  let edit: Record<string, Release[]> | undefined;
  const log: string[] = [];

  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const path = url.replace(/^.*\/com\.trail\/?/, '');

    if (url.includes('oauth2')) {
      return answer({ access_token: 'token' });
    }

    if (path === 'edits') {
      edit = structuredClone(live);

      return answer({ id: 'e1' });
    }

    if (method === 'DELETE') {
      log.push('deleted');
      edit = undefined;

      return answer(null, 204);
    }

    if (path === 'edits/e1/tracks') {
      return answer({ tracks: Object.entries(edit ?? {}).map(([track, releases]) => ({ track, releases })) });
    }

    if (path === 'edits/e1/details') {
      return answer({ defaultLanguage: 'en-GB' });
    }

    if (method === 'PUT' && edit) {
      const body = JSON.parse(String(init.body)) as { track: string; releases: Release[] };

      edit[body.track] = body.releases;

      return answer(body);
    }

    if (path.startsWith('edits/e1:commit')) {
      if (holdReview && !path.includes('changesNotSentForReview=true')) {
        return answer({ error: { message: 'Please set the query parameter changesNotSentForReview to true.' } }, 400);
      }

      log.push('committed');
      Object.assign(live, edit);

      return answer({});
    }

    return answer({ error: { message: `no ${method} ${path}` } }, 404);
  });

  return { live, log };
}

const onPlay = (action: object) => act(encode(PlayPlan), encode(action));

describe('changes on Google Play', () => {
  const internal: Release = { status: 'completed', name: '1.2.0', versionCodes: ['12'], releaseNotes: [{ language: 'fr-FR', text: 'Bonjour' }] };
  const production: Release = { status: 'completed', name: '1.1.0', versionCodes: ['10'] };

  it('promotes to everyone, in the listing\'s own language, keeping the other languages', async () => {
    const play = fakePlay({ internal: [internal], production: [production] });

    await onPlay({ kind: 'promote', from: 'internal', to: 'production', code: 12, notes: 'New maps', base: 0 });

    expect(outcome()).toMatchObject({ ok: true, steps: [{ step: 'playCommitted' }] });
    expect(play.live['production']).toEqual([{ name: '1.2.0', versionCodes: ['12'], status: 'completed', releaseNotes: [{ language: 'fr-FR', text: 'Bonjour' }, { language: 'en-GB', text: 'New maps' }] }]);
    // The store's new state follows, read after the change.
    expect(said.some((line) => line.startsWith('{"store":"play"') && line.includes('"12"'))).toBe(true);
  });

  it('keeps the live release under a staged one', async () => {
    const play = fakePlay({ internal: [internal], production: [production] });

    await onPlay({ kind: 'promote', from: 'internal', to: 'production', code: 12, percent: 10 });

    expect(play.live['production']).toMatchObject([{ status: 'completed', versionCodes: ['10'] }, { status: 'inProgress', versionCodes: ['12'], userFraction: 0.1 }]);
  });

  it.each([
    ['a release that has moved on', { internal: [], production: [production] }, {}, /no release of version code 12/],
    ['an older build', { internal: [internal], production: [{ ...production, versionCodes: ['13'] }] }, {}, /already has version code 13/],
    ['a share with nothing live', { internal: [internal] }, { percent: 10 }, /no full release yet/],
    ["dropping the watch app's build", { internal: [internal], production: [{ ...production, versionCodes: ['10', '100010'] }] }, { base: 0, ceiling: 100_000 }, /another app's version code 100010/],
  ])('refuses %s, and leaves the store as it was', async (_name, tracks, more, words) => {
    const play = fakePlay(tracks as Record<string, Release[]>);

    await onPlay({ kind: 'promote', from: 'internal', to: 'production', code: 12, ...more });

    expect(outcome().ok).toBe(false);
    expect(outcome().error).toMatch(words);
    expect(play.log).not.toContain('committed');
    expect(play.log[0]).toBe('deleted');
    expect(play.live).toEqual(tracks);
  });

  it('raises, pauses, resumes and finishes a rollout, and never lowers one', async () => {
    const rolling: Release = { status: 'inProgress', versionCodes: ['12'], userFraction: 0.2 };
    const play = fakePlay({ production: [production, rolling] });
    const change = async (value: unknown) => {
      said = [];
      await onPlay({ kind: 'rollout', track: 'production', code: 12, change: value });

      return outcome();
    };

    expect((await change(10)).error).toMatch(/already at 20%/);
    expect((await change(50)).ok).toBe(true);
    expect((await change('halt')).ok).toBe(true);
    expect(play.live['production']?.[1]).toMatchObject({ status: 'halted', userFraction: 0.5 });
    expect((await change('halt')).error).toMatch(/already paused/);
    expect((await change('resume')).ok).toBe(true);
    expect((await change('complete')).ok).toBe(true);
    expect(play.live['production']).toEqual([{ status: 'completed', versionCodes: ['12'] }]);
  });

  it('says when Google wants the change sent for review by hand', async () => {
    fakePlay({ internal: [internal] }, { holdReview: true });
    await onPlay({ kind: 'promote', from: 'internal', to: 'beta', code: 12 });

    expect(outcome()).toMatchObject({ ok: true, steps: [{ step: 'playNotSent' }] });
  });
});

interface AppleStore {
  versions: { id: string; versionString: string; state: string; phased?: string }[];
  submissions: { id: string; state: string; items: { id: string; state: string; version?: string }[] }[];
  build?: object;
}

/** An App Store Connect that answers from `store` and logs every change it is asked for. */
function fakeApple(store: AppleStore) {
  const log: [string, unknown?][] = [];

  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const path = url.pathname.replace('/v1', '');
    const body = init.body ? (JSON.parse(String(init.body)) as { data: { attributes?: object; type: string; id?: string } }) : undefined;

    if (method !== 'GET') {
      log.push([`${method} ${path}`, body?.data.attributes ?? body?.data.id]);

      return method === 'DELETE' ? answer(null, 204) : answer({ data: { id: `new-${body?.data.type}`, attributes: body?.data.attributes ?? {} } });
    }

    if (path === '/apps') {
      return answer({ data: [{ id: 'app', attributes: { bundleId: 'com.trail', primaryLocale: 'en-US' } }] });
    }

    if (path === '/apps/app/appStoreVersions') {
      return answer({
        data: store.versions.map((each) => ({
          id: each.id,
          attributes: { versionString: each.versionString, appVersionState: each.state },
          relationships: { appStoreVersionPhasedRelease: { data: each.phased ? { type: 'appStoreVersionPhasedReleases', id: each.phased } : null } },
        })),
      });
    }

    if (path === '/builds') {
      return answer({ data: url.searchParams.has('filter[id]') ? [{ id: 'b1', attributes: { version: '17', processingState: 'VALID', expired: false, ...store.build } }] : [] });
    }

    if (path === '/apps/app/reviewSubmissions') {
      const states = url.searchParams.get('filter[state]')?.split(',') ?? [];

      return answer({ data: store.submissions.filter((each) => states.includes(each.state)).map((each) => ({ id: each.id, attributes: { state: each.state } })) });
    }

    const items = /^\/reviewSubmissions\/(.+)\/items$/.exec(path)?.[1];

    if (items) {
      return answer({
        data: store.submissions.find((each) => each.id === items)?.items.map((each) => ({ id: each.id, attributes: { state: each.state }, relationships: { appStoreVersion: { data: each.version ? { type: 'appStoreVersions', id: each.version } : null } } })),
      });
    }

    if (path.endsWith('/appStoreVersionLocalizations')) {
      return answer({ data: [{ id: 'en', attributes: { locale: 'en-US', whatsNew: 'old' } }, { id: 'de', attributes: { locale: 'de-DE', whatsNew: 'alt' } }, { id: 'fr', attributes: { locale: 'fr-FR' } }] });
    }

    return answer({ errors: [{ detail: `no ${path}` }] }, 404);
  });

  return log;
}

const onApple = (action: object) => act(encode(ApplePlan), encode(action));
const Submit = { kind: 'submit', build: 'b1', version: '1.1', notes: 'New maps', release: 'MANUAL', phased: true, submit: true };

describe('changes on App Store Connect', () => {
  it('makes a version, puts the build and notes on it, and submits it', async () => {
    const log = fakeApple({ versions: [{ id: 'v0', versionString: '1.0', state: 'READY_FOR_DISTRIBUTION' }], submissions: [] });

    await onApple(Submit);

    expect(outcome()).toMatchObject({ ok: true });
    expect(log).toEqual([
      ['POST /appStoreVersions', { platform: 'IOS', versionString: '1.1', releaseType: 'MANUAL' }],
      ['PATCH /appStoreVersions/new-appStoreVersions/relationships/build', 'b1'],
      ['PATCH /appStoreVersionLocalizations/en', { whatsNew: 'New maps' }],
      ['PATCH /appStoreVersionLocalizations/fr', { whatsNew: 'New maps' }],
      ['POST /appStoreVersionPhasedReleases', { phasedReleaseState: 'INACTIVE' }],
      ['POST /reviewSubmissions', { platform: 'IOS' }],
      ['POST /reviewSubmissionItems', undefined],
      ['PATCH /reviewSubmissions/new-reviewSubmissions', { submitted: true }],
    ]);
  });

  it('sends a rejected first version back in its own submission, with no What\'s New', async () => {
    const log = fakeApple({ versions: [{ id: 'v1', versionString: '1.0', state: 'REJECTED' }], submissions: [{ id: 's1', state: 'UNRESOLVED_ISSUES', items: [{ id: 'i1', state: 'REJECTED', version: 'v1' }] }] });

    await onApple({ ...Submit, version: '1.0', phased: false, release: 'AFTER_APPROVAL' });

    expect(outcome().ok).toBe(true);
    expect(log).toEqual([
      ['PATCH /appStoreVersions/v1', { releaseType: 'AFTER_APPROVAL' }],
      ['PATCH /appStoreVersions/v1/relationships/build', 'b1'],
      ['PATCH /reviewSubmissionItems/i1', { resolved: true }],
      ['PATCH /reviewSubmissions/s1', { submitted: true }],
    ]);
  });

  it('only prepares it when not asked to submit', async () => {
    const log = fakeApple({ versions: [], submissions: [] });

    await onApple({ ...Submit, submit: false, phased: false });

    expect(outcome().steps.at(-1)?.step).toBe('notSubmitted');
    expect(log.some(([call]) => call.includes('reviewSubmission'))).toBe(false);
  });

  it.each([
    ['a version already in review', { versions: [{ id: 'v1', versionString: '1.0', state: 'IN_REVIEW' }], submissions: [] }, /already in review/],
    ['an expired build', { versions: [], submissions: [], build: { expired: true } }, /can't be submitted/],
    ['a submission holding something else', { versions: [{ id: 'v1', versionString: '1.0', state: 'PREPARE_FOR_SUBMISSION' }], submissions: [{ id: 's1', state: 'READY_FOR_REVIEW', items: [{ id: 'i1', state: 'READY_FOR_REVIEW' }] }] }, /holding other items/],
  ])('refuses %s before changing anything', async (_name, store, words) => {
    const log = fakeApple(store as AppleStore);

    await onApple(Submit);

    expect(outcome().error).toMatch(words);
    expect(log).toEqual([]);
  });

  it('cancels, releases and pauses only what is still there to change', async () => {
    const log = fakeApple({
      versions: [{ id: 'v1', versionString: '1.1', state: 'PENDING_DEVELOPER_RELEASE' }, { id: 'v0', versionString: '1.0', state: 'READY_FOR_DISTRIBUTION', phased: 'p0' }],
      submissions: [{ id: 's1', state: 'IN_REVIEW', items: [] }],
    });

    await onApple({ kind: 'cancel', submission: 's1' });
    await onApple({ kind: 'release', version: 'v1' });
    await onApple({ kind: 'phased', version: 'v0', state: 'PAUSED' });
    expect(log.map(([call]) => call)).toEqual(['PATCH /reviewSubmissions/s1', 'POST /appStoreVersionReleaseRequests', 'PATCH /appStoreVersionPhasedReleases/p0']);

    log.length = 0;
    said = [];
    await onApple({ kind: 'cancel', submission: 'gone' });
    expect(outcome().error).toMatch(/no longer in review/);
    said = [];
    await onApple({ kind: 'release', version: 'v0' });
    expect(outcome().error).toMatch(/isn't waiting for you/);
    expect(log).toEqual([]);
  });
});

describe('what a row offers, and what main accepts', () => {
  const play = (release: object): StoreView => ({ store: 'play', id: 'x', ok: true, releases: [release as never] });
  const project = { apps: [{ key: 'phone', framework: 'expo', root: 'client', android: { root: 'a', module: 'app', id: 'com.trail', versionCodeBase: 0, hooks: {} } }] } as never;

  it('climbs the tracks, a watch\'s on its own ladder', () => {
    expect(tracksAbove('internal')).toEqual(['alpha', 'beta', 'production']);
    expect(tracksAbove('wear:beta')).toEqual(['wear:production']);
    expect(tracksAbove('friends')).toEqual(['beta', 'production']);
    expect(tracksAbove('production')).toEqual([]);
  });

  it('offers only what the release\'s state allows', () => {
    const of = (release: object) => {
      const view = play(release);

      return view.ok ? offers(view, view.releases[0]!) : [];
    };

    expect(of({ stage: 'testing', where: 'internal', state: 'released', build: '1' })).toEqual(['promote']);
    expect(of({ stage: 'testing', where: 'internal', state: 'draft', build: '1' })).toEqual([]);
    expect(of({ stage: 'live', where: 'production', state: 'rollingOut', percent: 20, build: '1' })).toEqual(['raise', 'pause', 'finish']);
    expect(of({ stage: 'live', where: 'production', state: 'released', build: '1' })).toEqual([]);
  });

  it('offers no build a track already has, or has passed, and no TestFlight build already out', () => {
    const at = (where: string, build: string) => ({ stage: where === 'production' ? 'live' : 'testing', where, build, state: 'released' }) as const;
    const store: StoreView = { store: 'play', id: 'x', ok: true, releases: [at('production', '22'), at('beta', '19'), at('internal', '22')] };

    expect(store.releases.map((each) => openTracks(store, each))).toEqual([[], [], ['alpha', 'beta']]);

    const build = { stage: 'testing', where: 'testFlight', version: '1.0.5', build: '96', buildId: 'b', state: 'testing' } as const;
    const apple = (live: string): StoreView => ({ store: 'appStore', id: 'x', ok: true, releases: [{ stage: 'live', where: 'appStore', version: '1.0.5', build: live, state: 'released' }, build] });

    expect(offers(apple('96'), build)).toEqual([]);
    expect(offers(apple('95'), build)).toEqual(['submit']);
  });

  it('refuses an app, a track, a share or notes that are not right, and drops what it does not know', () => {
    const good = { app: 'phone', store: 'play', kind: 'promote', from: 'internal', to: 'beta', code: 12 };

    expect(parseAction({ ...good, extra: 'x' }, project)).toEqual(good as StoreAction);

    for (const bad of [{ app: 'other' }, { store: 'appStore' }, { to: 'internal' }, { to: '../x' }, { code: '12' }, { percent: 100 }, { notes: 'x'.repeat(501) }, { kind: 'delete' }]) {
      expect(parseAction({ ...good, ...bad }, project)).toBeUndefined();
    }
  });

  it('hands over one store\'s key only', () => {
    const { project: whole } = parseProject('fluxon: 1\nname: T\napps:\n  a:\n    framework: expo\n    root: .\n    android: { id: com.a }\n    ios: { id: com.a, scheme: A }\n  b:\n    framework: android\n    root: b\n    android: { id: com.b }\n', dir);

    expect(narrowed(whole!, 'a', 'play').apps).toMatchObject([{ key: 'a', android: { id: 'com.a' } }]);
    expect(narrowed(whole!, 'a', 'play').apps[0]?.ios).toBeUndefined();
  });

  it('says a run that ended early did not go through', () => {
    expect(actionResult('', 'The request was declined.')).toEqual({ ok: false, steps: [], error: 'The request was declined.' });
  });
});

describe('notes from commits', () => {
  const body = "Intro\n\n## What’s new\n<!-- for people -->\n- **Maps** work [offline](https://x.test)\n-\n\n## How\n- inside\n";

  it('takes the What\'s new section, and an empty one as nothing to say', () => {
    expect(whatsNew(body)).toEqual(['- **Maps** work [offline](https://x.test)']);
    expect(whatsNew("## What's new\n\n## How\n")).toEqual([]);
    expect(whatsNew('nothing')).toBeUndefined();
  });

  it('uses titles for the rest, skips number bumps, and stops at whole lines', () => {
    const commits = ['Maps (#3)', 'Bump the iOS build number to 17', 'Fix `zoom` (#2)', 'CI only (#1)'].map((subject) => ({ hash: 'h', subject }));
    const bodies = new Map([[3, body], [1, "## What's new\n"]]);

    expect(composeNotes(commits, bodies, 500)).toEqual({ text: '• Maps work offline\n• Fix zoom', commits: 3 });
    expect(composeNotes(commits, bodies, 25).text).toBe('• Maps work offline');
  });

  it('starts at the commit that set the live build\'s number, in the app\'s folder only', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    const commit = (folder: string, subject: string) => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, 'f.txt'), subject);
      git('add', folder);
      git('commit', '-m', subject);
    };

    git('init', '-b', 'main');
    commit('mobile', 'Old change');
    commit('mobile', 'Bump the Android version code to 22');
    commit('mobile', 'New change');
    commit('site', 'Website change');

    const view: StoreView = { store: 'play', id: 'x', ok: true, releases: [{ stage: 'live', where: 'production', build: '22', state: 'released' }] };

    expect(await draftNotes(dir, { key: 'phone', framework: 'expo', root: 'mobile' } as never, 'play', view, 500)).toEqual({ text: '• New change', commits: 1, since: { kind: 'build', build: '22' } });
    expect((await draftNotes(dir, { key: 'phone', framework: 'expo', root: 'mobile' } as never, 'play', undefined, 500)).since.kind).toBe('date');
  });
});

describe('figures', () => {
  it('reads quoted commas and tabs by their header', () => {
    expect(table('\uFEFFDate,Name,N\n2026-12-01,"A, ""B""",3\n', ',')).toEqual([{ Date: '2026-12-01', Name: 'A, "B"', N: '3' }]);
    expect(table('Date\tCounts\n2026-12-01\t4\n', '\t')).toEqual([{ Date: '2026-12-01', Counts: '4' }]);
  });

  it('keeps the parts that answered when one is refused, and never sends the key\'s token to a report\'s address', async () => {
    const report = gzipSync('Date\tDownload Type\tCounts\n2026-12-01\tFirst-time download\t5\n2026-12-01\tRedownload\t9\n2026-11-30\tFirst-time download\t2\n');
    let sent: HeadersInit | undefined;

    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const path = new URL(input).pathname.replace('/v1', '');

      if (input.startsWith('https://reports.test')) {
        sent = init.headers;

        return new Response(report);
      }

      const replies: Record<string, unknown> = {
        '/apps': [{ id: 'app', attributes: { bundleId: 'com.trail' } }],
        '/apps/app/analyticsReportRequests': [{ id: 'r', attributes: {} }],
        '/analyticsReportRequests/r/reports': decodeURIComponent(input).includes('App Downloads') ? [{ id: 'rep' }] : [],
        '/analyticsReports/rep/instances': [{ id: 'in' }],
        '/analyticsReportInstances/in/segments': [{ attributes: { url: 'https://reports.test/a' } }],
        '/apps/app/customerReviews': [{ id: 'c', attributes: { rating: 4, body: 'Nice', createdDate: '2026-12-01T00:00:00Z' } }],
      };

      return path in replies ? answer({ data: replies[path] }) : answer({ errors: [{ detail: 'Forbidden.' }] }, 403);
    });

    await measure(encode(ApplePlan));

    const line = JSON.parse(said[0]!) as ListingMetrics;

    expect(sent).toBeUndefined();
    expect(line.parts?.downloads).toEqual({ days: [{ day: '2026-11-30', count: 2 }, { day: '2026-12-01', count: 5 }] });
    expect(tiles({ ...line, apps: ['phone'] })).toMatchObject([
      { name: 'downloads', value: '7', sub: { key: 'week', count: '7' } },
      { name: 'crashes', missing: 'waiting' },
      { name: 'launch', missing: 'notAllowed' },
      { name: 'hangs', missing: 'notAllowed' },
      { name: 'memory', missing: 'notAllowed' },
      { name: 'rating', value: '4' },
    ]);
  });

  it('shows Google\'s shares as percentages', () => {
    const row = { day: '2026-12-01', userPerceivedCrashRate28dUserWeighted: 0.0123, distinctUsers: 200 };
    const shown = tiles({ store: 'play', id: 'x', apps: ['phone'], parts: { crashes: { rows: [row] }, freezes: { rows: [] }, downloads: { needs: 'console' } } });

    expect(shown).toMatchObject([{ missing: 'console' }, { name: 'crashes', value: '1.23%' }, { name: 'freezes', missing: 'none' }, { name: 'starts', missing: 'none' }, { name: 'rating', missing: 'none' }]);
  });
});
