/**
 * One change on one store (2026-12-17), asked for and confirmed on the Stores tab, then that
 * store read again, so the change and what came of it are one `keylo run` and one approval.
 *
 *   keylo run --file … -- node stores-act.cjs <read plan> <action>
 *
 * Both are base64 JSON. The read plan is stores-read.cjs's, narrowed to one app on one store;
 * the action is actions.ts's `StoreAction`, already checked field by field. stdout: a line
 * { act: 'step', step, … } for each thing done, then { act: 'done' } or { act: 'failed', error },
 * then stores-read.cjs's own line.
 *
 * WHAT THE WINDOW SHOWED MAY BE OLD, so each action finds what it names in the store as it is
 * now and refuses when it isn't there or has moved on. Nothing is guessed: a refusal changes
 * nothing. Play's changes are one edit, so all or none; Apple's are separate calls, and a
 * failure says which were done.
 */
'use strict';

const { call, describe, Api } = require('./play-release.cjs');
const { apple, findApp, main: read, openApple, openPlay } = require('./stores-read.cjs');

const say = (line) => console.log(JSON.stringify(line));
const step = (name, values = {}) => say({ act: 'step', step: name, ...values });
const refuse = (message) => new Error(message);

// ---------------------------------------------------------------------------------------
// Google Play.

const codesOf = (release) => (release.versionCodes || []).map(Number);
const serving = (release) => release.status === 'completed' || release.status === 'inProgress' || release.status === 'halted';

/**
 * `releases` as a track's new content, refused when it would drop another app's build: two
 * apps can share a listing (a watch app's codes from `base`), and a track's content is
 * replaced whole.
 */
function keepOthers(before, after, { base = 0, ceiling }) {
  const other = (code) => code < base || (ceiling !== undefined && code >= ceiling);
  const kept = new Set(after.flatMap(codesOf));
  const lost = before.filter(serving).flatMap(codesOf).filter((code) => other(code) && !kept.has(code));

  if (lost.length > 0) {
    throw refuse(`This would take another app's version code ${lost.join(', ')} off the track. Do it in Play Console.`);
  }

  return after;
}

/** The target track with `source` on it: everybody at once, or a share beside what is live. */
function promoted(source, target, { percent, notes, language, ...range }) {
  const codes = codesOf(source);
  const before = target.releases || [];
  const live = before.filter((each) => each.status === 'completed');
  const highest = Math.max(0, ...before.filter(serving).flatMap(codesOf).filter((code) => code >= (range.base || 0) && (range.ceiling === undefined || code < range.ceiling)));

  if (Math.max(...codes) < highest) {
    throw refuse(`${target.track} already has version code ${highest}, which is newer.`);
  }

  if (before.some((each) => each.status !== 'draft' && codesOf(each).some((code) => codes.includes(code)))) {
    throw refuse(`${target.track} already has version code ${Math.max(...codes)}.`);
  }

  const staged = percent !== undefined && percent < 100;

  if (staged && live.length === 0) {
    throw refuse(`${target.track} has no full release yet, so Play takes only a release to everybody.`);
  }

  const others = (source.releaseNotes || []).filter((each) => each.language !== language);
  const releaseNotes = notes ? [...others, { language, text: notes }] : source.releaseNotes;
  const next = {
    ...(source.name ? { name: source.name } : {}),
    versionCodes: source.versionCodes,
    ...(releaseNotes && releaseNotes.length > 0 ? { releaseNotes } : {}),
    status: staged ? 'inProgress' : 'completed',
    ...(staged ? { userFraction: percent / 100 } : {}),
  };

  return keepOthers(before, staged ? [...live, next] : [next], range);
}

/** A staged rollout raised, halted, resumed or finished. */
function rolled(target, { code, change, ...range }) {
  const before = target.releases || [];
  const found = before.find((each) => (each.status === 'inProgress' || each.status === 'halted') && codesOf(each).includes(code));

  if (!found) {
    throw refuse(`${target.track} has no rollout of version code ${code} any more. Refresh to see what it has.`);
  }

  if (change === 'complete') {
    const { userFraction: _share, ...rest } = found;

    return keepOthers(before, [{ ...rest, status: 'completed' }], range);
  }

  if (change === 'halt' || change === 'resume') {
    const wanted = change === 'halt' ? 'inProgress' : 'halted';

    if (found.status !== wanted) {
      throw refuse(change === 'halt' ? 'That rollout is already paused.' : "That rollout isn't paused.");
    }

    return before.map((each) => (each === found ? { ...each, status: change === 'halt' ? 'halted' : 'inProgress' } : each));
  }

  if (!(change / 100 > (found.userFraction || 0))) {
    throw refuse(`The rollout is already at ${Math.round((found.userFraction || 0) * 10000) / 100}%. A share can only go up.`);
  }

  return before.map((each) => (each === found ? { ...each, status: 'inProgress', userFraction: change / 100 } : each));
}

async function commit(token, edit) {
  try {
    await call(token, `${edit}:commit`, { method: 'POST' });
    step('playCommitted');
  } catch (error) {
    // Some apps must be sent for review by hand; Play says so, and takes the edit with this.
    if (!/changesNotSentForReview/.test(error.message || '')) {
      throw error;
    }

    await call(token, `${edit}:commit?changesNotSentForReview=true`, { method: 'POST' });
    step('playNotSent');
  }
}

async function actOnPlay(token, id, action) {
  const app = `${Api}/applications/${encodeURIComponent(id)}`;

  if (action.kind === 'reply') {
    await call(token, `${app}/reviews/${encodeURIComponent(action.review)}:reply`, { method: 'POST', json: { replyText: action.text } });
    step('replied');

    return;
  }

  const edit = `${app}/edits/${(await call(token, `${app}/edits`, { method: 'POST', json: {} })).id}`;
  let committed = false;

  try {
    const tracks = (await call(token, `${edit}/tracks`)).tracks || [];
    const on = (track) => tracks.find((each) => each.track === track);
    const name = action.kind === 'promote' ? action.to : action.track;
    const target = on(name) || { track: name, releases: [] };
    let releases;

    if (action.kind === 'promote') {
      const source = ((on(action.from) || {}).releases || []).find((each) => serving(each) && codesOf(each).includes(action.code));

      if (!source) {
        throw refuse(`${action.from} has no release of version code ${action.code} any more. Refresh to see what it has.`);
      }

      const language = action.notes ? (await call(token, `${edit}/details`)).defaultLanguage || 'en-US' : undefined;

      releases = promoted(source, target, { ...action, language });
    } else {
      releases = rolled(target, action);
    }

    await call(token, `${edit}/tracks/${encodeURIComponent(name)}`, { method: 'PUT', json: { track: name, releases } });
    await commit(token, edit);
    committed = true;
  } finally {
    if (!committed) {
      await call(token, edit, { method: 'DELETE' }).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------------------
// App Store Connect.

const Editable = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY', 'READY_FOR_REVIEW']);
const Underway = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE', 'ACCEPTED', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION']);
const Released = new Set(['READY_FOR_DISTRIBUTION', 'REPLACED_WITH_NEW_VERSION']);

const one = (type, id) => ({ data: { type, id } });
const send = (token, method, path, data) => apple(token, path, { method, json: { data } });
const path = (id) => encodeURIComponent(id);

async function actOnApple(token, bundleId, action) {
  if (action.kind === 'reply') {
    await send(token, 'POST', '/customerReviewResponses', { type: 'customerReviewResponses', attributes: { responseBody: action.text }, relationships: { review: one('customerReviews', action.review) } });
    step('replied');

    return;
  }

  const app = await findApp(token, bundleId);

  if (action.kind === 'analytics') {
    await send(token, 'POST', '/analyticsReportRequests', { type: 'analyticsReportRequests', attributes: { accessType: 'ONGOING' }, relationships: { app: one('apps', app.id) } });
    step('analyticsOn');

    return;
  }

  if (action.kind === 'cancel') {
    const open = (await apple(token, `/apps/${path(app.id)}/reviewSubmissions?filter[platform]=IOS&filter[state]=WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES&limit=20`)).data;

    if (!open.some((each) => each.id === action.submission)) {
      throw refuse('That submission is no longer in review. Refresh to see where it is.');
    }

    await send(token, 'PATCH', `/reviewSubmissions/${path(action.submission)}`, { type: 'reviewSubmissions', id: action.submission, attributes: { canceled: true } });
    step('appleCancelled');

    return;
  }

  const versions = await apple(token, `/apps/${path(app.id)}/appStoreVersions?filter[platform]=IOS&limit=20&include=appStoreVersionPhasedRelease`);
  const stateOf = (item) => item.attributes.appVersionState || item.attributes.appStoreState;
  const phasedOf = (item) => ((item.relationships || {}).appStoreVersionPhasedRelease || {}).data || null;

  if (action.kind === 'release' || action.kind === 'phased') {
    const version = versions.data.find((each) => each.id === action.version);

    if (!version) {
      throw refuse('App Store Connect has no such version any more. Refresh to see what it has.');
    }

    if (action.kind === 'release') {
      if (stateOf(version) !== 'PENDING_DEVELOPER_RELEASE') {
        throw refuse("That version isn't waiting for you to release it. Refresh to see where it is.");
      }

      await send(token, 'POST', '/appStoreVersionReleaseRequests', { type: 'appStoreVersionReleaseRequests', relationships: { appStoreVersion: one('appStoreVersions', version.id) } });
      step('appleReleased');

      return;
    }

    const phased = phasedOf(version);

    if (!phased) {
      throw refuse("That version isn't in a phased release.");
    }

    await send(token, 'PATCH', `/appStoreVersionPhasedReleases/${path(phased.id)}`, { type: 'appStoreVersionPhasedReleases', id: phased.id, attributes: { phasedReleaseState: action.state } });
    step('applePhased');

    return;
  }

  await submit(token, app, versions, { stateOf, phasedOf }, action);
}

async function submit(token, app, versions, { stateOf, phasedOf }, action) {
  const underway = versions.data.find((each) => Underway.has(stateOf(each)));

  if (underway) {
    throw refuse(`Version ${underway.attributes.versionString} is already in review or waiting to be released. Finish or cancel it first.`);
  }

  const build = (await apple(token, `/builds?filter[app]=${path(app.id)}&filter[id]=${path(action.build)}&fields[builds]=version,processingState,expired`)).data[0];

  if (!build || build.attributes.expired || build.attributes.processingState !== 'VALID') {
    throw refuse("That TestFlight build can't be submitted: it expired, is still processing, or is gone.");
  }

  // Somebody else's unfinished work is found before anything changes, not at the last step.
  const open = action.submit ? await openSubmission(token, app.id, versions) : undefined;
  const releaseType = action.release;
  let version = versions.data.find((each) => Editable.has(stateOf(each)));

  if (version) {
    await send(token, 'PATCH', `/appStoreVersions/${path(version.id)}`, {
      type: 'appStoreVersions',
      id: version.id,
      attributes: { ...(version.attributes.versionString === action.version ? {} : { versionString: action.version }), releaseType },
    });
    step('versionReady', { version: action.version });
  } else {
    version = (
      await send(token, 'POST', '/appStoreVersions', {
        type: 'appStoreVersions',
        attributes: { platform: 'IOS', versionString: action.version, releaseType },
        relationships: { app: one('apps', app.id) },
      })
    ).data;
    step('versionMade', { version: action.version });
  }

  await apple(token, `/appStoreVersions/${path(version.id)}/relationships/build`, { method: 'PATCH', json: one('builds', build.id) });
  step('buildAttached', { build: build.attributes.version });

  // A first version has no What's New: there is nothing it is new since, and Apple refuses one.
  if (action.notes && versions.data.some((each) => Released.has(stateOf(each)))) {
    const texts = (await apple(token, `/appStoreVersions/${path(version.id)}/appStoreVersionLocalizations?limit=200`)).data;
    const primary = app.attributes.primaryLocale;
    const own = texts.find((each) => each.attributes.locale === primary) || texts[0];

    for (const each of texts.filter((text) => text === own || !text.attributes.whatsNew)) {
      await send(token, 'PATCH', `/appStoreVersionLocalizations/${path(each.id)}`, { type: 'appStoreVersionLocalizations', id: each.id, attributes: { whatsNew: action.notes } });
      step('notesSet', { language: each.attributes.locale });
    }
  }

  const phased = phasedOf(version);

  if (action.phased && !phased) {
    await send(token, 'POST', '/appStoreVersionPhasedReleases', {
      type: 'appStoreVersionPhasedReleases',
      attributes: { phasedReleaseState: 'INACTIVE' },
      relationships: { appStoreVersion: one('appStoreVersions', version.id) },
    });
    step('phasedOn');
  } else if (!action.phased && phased) {
    await apple(token, `/appStoreVersionPhasedReleases/${path(phased.id)}`, { method: 'DELETE' });
    step('phasedOff');
  }

  if (!action.submit) {
    step('notSubmitted');

    return;
  }

  let { submission, items } = open;

  if (!submission) {
    submission = (await send(token, 'POST', '/reviewSubmissions', { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: one('apps', app.id) } })).data;
    items = [];
  }

  if (items.length === 0) {
    await send(token, 'POST', '/reviewSubmissionItems', {
      type: 'reviewSubmissionItems',
      relationships: { reviewSubmission: one('reviewSubmissions', submission.id), appStoreVersion: one('appStoreVersions', version.id) },
    });
  }

  // After a rejection the same submission goes back, each refused item marked as dealt with.
  for (const item of items.filter((each) => each.attributes.state === 'REJECTED')) {
    await send(token, 'PATCH', `/reviewSubmissionItems/${path(item.id)}`, { type: 'reviewSubmissionItems', id: item.id, attributes: { resolved: true } });
  }

  await send(token, 'PATCH', `/reviewSubmissions/${path(submission.id)}`, { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } });
  step('appleSubmitted', { version: action.version });
}

/**
 * The submission a version goes in: one already open, when it holds nothing but a version, or
 * none. One holding anything else (an in-app purchase, an event) is refused, since submitting
 * it would send that too.
 */
async function openSubmission(token, appId, versions) {
  const found = await apple(token, `/apps/${path(appId)}/reviewSubmissions?filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,UNRESOLVED_ISSUES&limit=10`);
  const submission = found.data[0];

  if (!submission) {
    return { submission: undefined, items: [] };
  }

  const items = (await apple(token, `/reviewSubmissions/${path(submission.id)}/items?limit=50&include=appStoreVersion`)).data.filter((each) => each.attributes.state !== 'REMOVED');
  const mine = (item) => {
    const version = ((item.relationships || {}).appStoreVersion || {}).data;

    return version && versions.data.some((each) => each.id === version.id);
  };

  if (found.data.length > 1 || items.some((each) => !mine(each))) {
    throw refuse('App Store Connect has an unfinished submission holding other items too. Submit from there, so nothing goes by surprise.');
  }

  return { submission, items };
}

// ---------------------------------------------------------------------------------------

async function main(encodedPlan, encodedAction) {
  const plan = JSON.parse(Buffer.from(encodedPlan, 'base64').toString('utf8'));
  const action = JSON.parse(Buffer.from(encodedAction, 'base64').toString('utf8'));

  try {
    const [play] = plan.play;
    const [store] = plan.apple;

    if (play) {
      await actOnPlay(await openPlay(play), play.ids[0], action);
    } else if (store) {
      await actOnApple(openApple(store), store.ids[0], action);
    }

    say({ act: 'done' });
  } catch (error) {
    say({ act: 'failed', ...(error.status ? { status: error.status } : {}), error: describe(error).slice(0, 600) });
  }

  await read(encodedPlan);
}

if (require.main === module) {
  main(process.argv[2] || '', process.argv[3] || '').catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { main, promoted, rolled };
