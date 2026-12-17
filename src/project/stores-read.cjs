/**
 * What both stores hold for a project's apps (2026-12-17), for the Stores tab and `fluxon
 * stores`. Reads only: nothing here releases, submits or changes anything.
 *
 *   keylo run --file FLUXON_PLAY_0=<name> --file FLUXON_ASC_0_KEY=<name>/key … -- node stores-read.cjs <plan>
 *
 * ONE PROCESS FOR BOTH STORES, so one `keylo run` and one identity check, and no key ever
 * reaches Fluxon itself. <plan> is base64 JSON naming apps and environment variables, never
 * a value: { play: [{ env, ids }], apple: [{ key, keyId, issuer, ids }] }. `key` is the name
 * of a variable holding a file's path; `keyId` and `issuer` (not secrets) are { env } or { text }.
 *
 * Each app is one JSON line on stdout: { store, id, ok: true, … } with the store's own
 * fields, or { store, id, ok: false, status, error }. storesModel reads them. One app or
 * store failing never stops the others.
 *
 * PLAY: the rollout's share is only in an edit's tracks, so an edit is opened, read and
 * deleted, never committed. Where a release is in review comes from the newer
 * `tracks/<track>/releases`, which needs no edit; it not answering loses only that.
 */
'use strict';

const { sign, createPrivateKey } = require('node:crypto');
const fs = require('node:fs');

const { accessToken, call, describe, playKey, Api } = require('./play-release.cjs');

const AppleApi = 'https://api.appstoreconnect.apple.com/v1';
const say = (line) => console.log(JSON.stringify(line));
const failed = (store, id, error) => say({ store, id, ok: false, ...(error.status ? { status: error.status } : {}), error: describe(error).slice(0, 300) });

async function readPlay(token, id) {
  const app = `${Api}/applications/${encodeURIComponent(id)}`;
  const edit = await call(token, `${app}/edits`, { method: 'POST', json: {} });
  let tracks;

  try {
    tracks = (await call(token, `${app}/edits/${edit.id}/tracks`)).tracks || [];
  } finally {
    await call(token, `${app}/edits/${edit.id}`, { method: 'DELETE' }).catch(() => {});
  }

  return Promise.all(
    tracks.map(async ({ track, releases = [] }) => {
      const review = await call(token, `${app}/tracks/${encodeURIComponent(track)}/releases`).catch(() => null);

      return {
        track,
        releases: releases.map(({ name, versionCodes, status, userFraction }) => ({ name, versionCodes, status, userFraction })),
        review: review && (review.releases || []).map((release) => ({ name: release.releaseName, versionCodes: (release.activeArtifacts || []).map((each) => each.versionCode), state: release.releaseLifecycleState })),
      };
    }),
  );
}

/** The Play key in that variable's file. `playKey` reads FLUXON_PLAY_KEY, set and read with no wait between. */
function keyOf(env) {
  process.env.FLUXON_PLAY_KEY = process.env[env] || '';
  const key = playKey();

  if (!key) {
    throw new Error("the Play key wasn't handed over");
  }

  return key;
}

const openPlay = async ({ env }) => accessToken(keyOf(env));

async function play({ env, ids }) {
  let token;

  try {
    token = await openPlay({ env });
  } catch (error) {
    ids.forEach((id) => failed('play', id, error));

    return;
  }

  for (const id of ids) {
    try {
      say({ store: 'play', id, ok: true, tracks: await readPlay(token, id) });
    } catch (error) {
      failed('play', id, error);
    }
  }
}

/** As appStore.ts `appStoreToken`: ES256, the signature in IEEE P1363 form. */
function appleToken(key, keyId, issuer) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${part({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${part({ iss: issuer, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;

  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(key), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function apple(token, path, { method = 'GET', json, accept } = {}) {
  const response = await fetch(`${AppleApi}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(accept ? { Accept: accept } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
    ...(json ? { body: JSON.stringify(json) } : {}),
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    // A refused submission's reasons, one for each thing missing, are in the associated errors.
    const told = (body.errors || []).flatMap((each) => [each, ...Object.values((each.meta || {}).associatedErrors || {}).flat()]);
    const words = [...new Set(told.map((each) => each.detail || each.title).filter(Boolean))].join(' ');
    const error = new Error(words || `App Store Connect answered ${response.status}`);

    error.status = response.status;
    throw error;
  }

  return body;
}

async function findApp(token, bundleId) {
  const app = (await apple(token, `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId,primaryLocale&limit=200`)).data.find((each) => each.attributes.bundleId === bundleId);

  if (!app) {
    const error = new Error(`App Store Connect has no app with the bundle id ${bundleId}`);

    error.status = 404;
    throw error;
  }

  return app;
}

/** What App Review holds for the app now: the newest submission not finished, and what is in it. */
async function readSubmission(token, appId) {
  const open = (await apple(token, `/apps/${encodeURIComponent(appId)}/reviewSubmissions?filter[platform]=IOS&filter[state]=WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES&limit=10`)).data;
  const [newest] = open.sort((a, b) => String(b.attributes.submittedDate || '').localeCompare(String(a.attributes.submittedDate || '')));

  if (!newest) {
    return undefined;
  }

  const items = (await apple(token, `/reviewSubmissions/${encodeURIComponent(newest.id)}/items?limit=50&include=appStoreVersion,inAppPurchaseVersion,subscriptionVersion,appEvent,appCustomProductPageVersion`)).data;

  return {
    id: newest.id,
    state: newest.attributes.state,
    submitted: newest.attributes.submittedDate,
    items: items.map((item) => ({ state: item.attributes.state, kind: (Object.entries(item.relationships || {}).find(([, to]) => to && to.data) || ['other'])[0] })),
  };
}

async function readApple(token, bundleId) {
  const app = await findApp(token, bundleId);
  const [versions, builds, submission] = await Promise.all([
    apple(
      token,
      `/apps/${encodeURIComponent(app.id)}/appStoreVersions?filter[platform]=IOS&limit=10&include=build,appStoreVersionPhasedRelease` +
        '&fields[appStoreVersions]=versionString,appVersionState,appStoreState,build,appStoreVersionPhasedRelease&fields[builds]=version&fields[appStoreVersionPhasedReleases]=phasedReleaseState,currentDayNumber',
    ),
    apple(
      token,
      `/builds?filter[app]=${encodeURIComponent(app.id)}&sort=-uploadedDate&limit=5&include=preReleaseVersion,buildBetaDetail` +
        '&fields[builds]=version,uploadedDate,expirationDate,expired,processingState,preReleaseVersion,buildBetaDetail&fields[preReleaseVersions]=version,platform&fields[buildBetaDetails]=internalBuildState,externalBuildState',
    ),
    // Only the rejection's details are lost when this isn't answered.
    readSubmission(token, app.id).catch(() => undefined),
  ]);
  const linked = (body, item, name) => {
    const to = item.relationships && item.relationships[name] && item.relationships[name].data;
    const found = to && (body.included || []).find((each) => each.type === to.type && each.id === to.id);

    return found ? found.attributes : undefined;
  };

  return {
    appId: app.id,
    ...(submission ? { submission } : {}),
    versions: versions.data.map((item) => ({
      id: item.id,
      version: item.attributes.versionString,
      state: item.attributes.appVersionState || item.attributes.appStoreState,
      build: (linked(versions, item, 'build') || {}).version,
      phased: linked(versions, item, 'appStoreVersionPhasedRelease'),
    })),
    builds: builds.data.map((item) => ({
      ...item.attributes,
      id: item.id,
      build: item.attributes.version,
      version: (linked(builds, item, 'preReleaseVersion') || {}).version,
      platform: (linked(builds, item, 'preReleaseVersion') || {}).platform,
      beta: linked(builds, item, 'buildBetaDetail'),
    })),
  };
}

/** A token from the key's three parts. */
function openApple({ key, keyId, issuer }) {
  const value = (part) => (part.text !== undefined ? part.text : fs.readFileSync(process.env[part.env] || '', 'utf8')).trim();

  try {
    return appleToken(fs.readFileSync(process.env[key] || '', 'utf8'), value(keyId), value(issuer));
  } catch {
    // Never the parser's own words: they can quote what it was given.
    throw new Error("the App Store Connect key couldn't be read");
  }
}

async function appStore({ ids, ...key }) {
  let token;

  try {
    token = openApple(key);
  } catch (error) {
    ids.forEach((id) => failed('appStore', id, error));

    return;
  }

  for (const id of ids) {
    try {
      say({ store: 'appStore', id, ok: true, ...(await readApple(token, id)) });
    } catch (error) {
      failed('appStore', id, error);
    }
  }
}

async function main(encoded) {
  const plan = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));

  // Play's in turn: each sets FLUXON_PLAY_KEY for playKey().
  await Promise.all([(async () => { for (const each of plan.play) await play(each); })(), ...plan.apple.map(appStore)]);
}

if (require.main === module) {
  main(process.argv[2] || '').catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { main, apple, findApp, keyOf, openApple, openPlay };
