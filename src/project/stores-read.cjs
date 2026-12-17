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

async function play({ env, ids }) {
  let token;

  try {
    process.env.FLUXON_PLAY_KEY = process.env[env] || '';
    const key = playKey();

    if (!key) {
      throw new Error("the Play key wasn't handed over");
    }

    token = await accessToken(key);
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

async function apple(token, path) {
  const response = await fetch(`${AppleApi}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const first = (body.errors || [])[0];
    const error = new Error((first && (first.detail || first.title)) || `App Store Connect answered ${response.status}`);

    error.status = response.status;
    throw error;
  }

  return body;
}

async function readApple(token, bundleId) {
  const app = (await apple(token, `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=200`)).data.find((each) => each.attributes.bundleId === bundleId);

  if (!app) {
    const error = new Error(`App Store Connect has no app with the bundle id ${bundleId}`);

    error.status = 404;
    throw error;
  }

  const [versions, builds] = await Promise.all([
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
  ]);
  const linked = (body, item, name) => {
    const to = item.relationships && item.relationships[name] && item.relationships[name].data;
    const found = to && (body.included || []).find((each) => each.type === to.type && each.id === to.id);

    return found ? found.attributes : undefined;
  };

  return {
    appId: app.id,
    versions: versions.data.map((item) => ({
      version: item.attributes.versionString,
      state: item.attributes.appVersionState || item.attributes.appStoreState,
      build: (linked(versions, item, 'build') || {}).version,
      phased: linked(versions, item, 'appStoreVersionPhasedRelease'),
    })),
    builds: builds.data.map((item) => ({
      ...item.attributes,
      build: item.attributes.version,
      version: (linked(builds, item, 'preReleaseVersion') || {}).version,
      platform: (linked(builds, item, 'preReleaseVersion') || {}).platform,
      beta: linked(builds, item, 'buildBetaDetail'),
    })),
  };
}

async function appStore({ key, keyId, issuer, ids }) {
  const value = (part) => (part.text !== undefined ? part.text : fs.readFileSync(process.env[part.env] || '', 'utf8')).trim();
  let token;

  try {
    token = appleToken(fs.readFileSync(process.env[key] || '', 'utf8'), value(keyId), value(issuer));
  } catch {
    // Never the parser's own words: they can quote what it was given.
    ids.forEach((id) => failed('appStore', id, new Error("the App Store Connect key couldn't be read")));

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

module.exports = { main };
