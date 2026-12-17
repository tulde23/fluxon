/**
 * The Android release steps around Gradle, for a project's `fluxon.yaml`
 * (androidBuild.ts): the version code before, the signer check and the Play upload after.
 *
 *   node play-release.cjs number --file <app.json|build.gradle|pubspec.yaml> --kind expo|gradle|pubspec
 *        [--also <generated build.gradle>] --package <id> --base <n> [--ceiling <n>]
 *        [--bump] [--store]
 *   node play-release.cjs check --aab-dir <dir> --android-root <dir> [--strict]
 *   node play-release.cjs upload --aab-dir <dir> --package <id> --track <name> [--notes <text>]
 *
 * THE PLAY KEY
 *   A Google Cloud service account invited to the Play Console, as a JSON key file,
 *   whose path is FLUXON_PLAY_KEY: a temporary file `keylo run --file` made, or the
 *   project's own file for `file:`/`env:`. Read into this process only, to sign the
 *   token request; never printed, logged or passed as an argument. Fluxon itself never
 *   holds it.
 *
 * WHICH NUMBER (`number`)
 *   Play refuses a version code any bundle has ever used, and says so only after the
 *   upload. So before Gradle, with `--store` and a key, Play is asked for the highest code
 *   it holds for this app (bundles, APKs and tracks, in an edit opened, read and deleted),
 *   counting only codes from this app's `versionCodeBase` up to the next app's, so a Wear
 *   app at 100000 on the same listing is told apart. The file's code is raised to one
 *   past that when Play has reached it, never lowered; `--bump` adds one first. Without a
 *   key, or when Play can't be asked, `--bump` still raises it and the build goes on: Play
 *   refuses a repeat at upload, as it always has.
 *
 *   The file is edited as text, one number, so its formatting and line endings stay. An
 *   Expo app.json with no versionCode (Expo's default is 1) gets one in its "android"
 *   block. `--also` is the generated android/app/build.gradle, rewritten too when it is
 *   there, so a build that skips the prebuild still carries the new code.
 *
 * WHOSE KEY SIGNED IT (`check`)
 *   The bundle's certificate is compared with the debug keystores'. A debug-signed bundle
 *   builds fine and is refused by Play afterwards. Fingerprints are compared in variables
 *   and never printed. `--strict` (before an upload) fails on a debug signer, or when
 *   keytool can't tell.
 *
 * THE UPLOAD (`upload`)
 *   Ported from Orbit's `orb play upload`: one edit, upload the newest .aab, release it on
 *   the track, commit. A draft app (never released to production) takes only draft
 *   releases by API, so a refusal saying so is retried as a draft. A commit Play won't send
 *   for review automatically is committed with changesNotSentForReview. A network failure
 *   (Play never answered) is tried once more from scratch; a refusal never is.
 *
 * No SDK: Node signs the token (RS256) and fetch makes the calls.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const { createSign } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Api = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
const UploadApi = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3';

const say = (line) => console.log(`fluxon: ${line}`);

// ---------------------------------------------------------------------------------------
// The pure half: numbers and text. Exported for the tests (__tests__/playRelease.test.ts).

const whole = (value) => {
  const number = Number(value);

  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/**
 * The highest version code Play holds for one app, from an edit's listings: bundles are
 * the authority (every one ever uploaded), APKs and tracks for codes that never were a
 * bundle. Only codes in [base, ceiling) count. Null means Play holds nothing for it.
 */
function highestInRange({ bundles = [], apks = [], tracks = [] }, base = 0, ceiling = null) {
  const codes = [
    ...bundles.map((bundle) => bundle && bundle.versionCode),
    ...apks.map((apk) => apk && apk.versionCode),
    ...tracks.flatMap((track) => ((track && track.releases) || []).flatMap((release) => (release && release.versionCodes) || [])),
  ]
    .map(whole)
    .filter((code) => code !== null && code >= base && (ceiling === null || code < ceiling));

  return codes.length > 0 ? Math.max(...codes) : null;
}

/**
 * The code to build with: the file's, plus one with `bump`, then past Play's highest
 * when Play has reached it. Never lowered.
 */
function decideCode({ current, bump, storeHighest }) {
  let next = current + (bump ? 1 : 0);

  if (storeHighest !== null && storeHighest !== undefined && next <= storeHighest) {
    next = storeHighest + 1;
  }

  return next;
}

/** `"versionCode": 5` in an Expo app.json. */
const JsonCode = /("versionCode"\s*:\s*)(\d+)/g;

/** `versionCode 5` (Groovy) or `versionCode = 5` (Kotlin). */
const GradleCode = /(\bversionCode\s*=?\s*)(\d+)/g;

/** The `45` of `version: 1.2.3+45` in a Flutter app's pubspec.yaml, at the start of a line. */
const PubspecCode = /^(version:[ \t]*["']?[0-9][^\s+"'#]*\+)(\d+)/gm;

/** A pubspec's `version: 1.2.3` with no build number yet (Flutter's default is 1). */
const PubspecName = /^(version:[ \t]*["']?[0-9][^\s+"'#]*)(?=["']?[ \t]*(?:#.*)?$)/m;

const patternOf = (kind) => (kind === 'expo' ? JsonCode : kind === 'pubspec' ? PubspecCode : GradleCode);

/** The version code a file holds, or null when it names none. Throws on more than one. */
function readCode(text, kind) {
  const matches = [...text.matchAll(patternOf(kind))];

  if (matches.length > 1) {
    throw new Error(`more than one versionCode in the file; Fluxon won't guess which`);
  }

  return matches.length === 1 ? Number(matches[0][2]) : null;
}

/**
 * The file's text with its version code set to `value`, and nothing else changed. An
 * Expo app.json without one gets one as the first entry of its "android" block, indented
 * as the entry after it; a pubspec's version without one gets `+<value>`.
 */
function writeCode(text, kind, value) {
  const pattern = patternOf(kind);

  if ([...text.matchAll(pattern)].length === 1) {
    return text.replace(pattern, (_match, before) => `${before}${value}`);
  }

  if (kind === 'pubspec') {
    if (!PubspecName.test(text)) {
      throw new Error('no version: line in pubspec.yaml');
    }

    return text.replace(PubspecName, (_match, name) => `${name}+${value}`);
  }

  if (kind !== 'expo') {
    throw new Error('no versionCode in the Gradle file');
  }

  // expo.android exactly: a plugin's settings can hold an "android" of their own.
  const open = objectAt(text, ['expo', 'android']);

  if (open < 0) {
    throw new Error('app.json has no expo.android block to add a versionCode to');
  }

  const after = text.slice(open + 1);
  const layout = /^(\r?\n)([ \t]*)/.exec(after);

  if (!layout) {
    return `${text.slice(0, open + 1)} "versionCode": ${value},${after}`;
  }

  const [, newline, indent] = layout;

  return `${text.slice(0, open + 1)}${newline}${indent}"versionCode": ${value},${after}`;
}

/**
 * Where the object at a key path opens in JSON text (the index of its `{`), or -1. A
 * scan rather than a parse, so the text can be edited in place: strings and escapes are
 * skipped, and only an object that is a key's value, under exactly these keys, matches.
 */
function objectAt(text, path) {
  const stack = []; // the key each open object or array was the value of (null in an array)
  let key = null;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (char === '"') {
      let end = index + 1;

      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1;
      }

      const word = JSON.parse(text.slice(index, end + 1));
      let next = end + 1;

      while (/\s/.test(text[next] || '')) {
        next++;
      }

      key = text[next] === ':' ? word : key;
      index = end;
      continue;
    }

    if (char === '{' || char === '[') {
      const inArray = stack.length > 0 && stack[stack.length - 1].array;
      const own = inArray ? null : key;
      const at = [...stack.map((entry) => entry.key), own];

      // The root object has no key; compare what is under it.
      if (char === '{' && at.length - 1 === path.length && at.slice(1).every((part, n) => part === path[n])) {
        return index;
      }

      stack.push({ key: own, array: char === '[' });
      key = null;
      continue;
    }

    if (char === '}' || char === ']') {
      stack.pop();
      key = null;
      continue;
    }

    if (char === ',') {
      key = null;
    }
  }

  return -1;
}

/** The newest file with this extension in a folder, or null. */
function newest(dir, extension) {
  if (!fs.existsSync(dir)) {
    return null;
  }

  const found = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(extension))
    .map((name) => path.join(dir, name))
    .map((file) => ({ file, at: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0];

  return found ? found.file : null;
}

/** The arguments as a map: `--name value`, or `--flag` alone as true. */
function options(argv) {
  const found = {};

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    if (!arg.startsWith('--')) {
      continue;
    }

    const next = argv[index + 1];

    if (next === undefined || next.startsWith('--')) {
      found[arg.slice(2)] = true;
    } else {
      found[arg.slice(2)] = next;
      index++;
    }
  }

  return found;
}

// ---------------------------------------------------------------------------------------
// Play.

const base64url = (value) => Buffer.from(value).toString('base64url');

/** The service account's key, from FLUXON_PLAY_KEY, or null when there's none. */
function playKey() {
  const file = process.env.FLUXON_PLAY_KEY;

  if (!file) {
    return null;
  }

  if (!fs.existsSync(file)) {
    throw new Error('the Play key file named is not there');
  }

  try {
    const key = JSON.parse(fs.readFileSync(file, 'utf8'));

    if (!key.client_email || !key.private_key) {
      throw new Error('missing');
    }

    return key;
  } catch {
    throw new Error("the Play key isn't a service account's JSON key file");
  }
}

async function accessToken(key, scope = 'https://www.googleapis.com/auth/androidpublisher') {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: key.client_email,
    scope,
    aud: key.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key).toString('base64url');
  const response = await fetch(claims.aud, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok || !body.access_token) {
    const error = new Error(`Google refused the service account (${response.status} ${body.error || ''}). Check the key and that the account still exists.`);

    error.status = response.status;
    throw error;
  }

  return body.access_token;
}

async function call(token, url, { method = 'GET', json, bytes } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    body: json ? JSON.stringify(json) : bytes,
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};

  if (!response.ok) {
    const error = new Error((body.error && body.error.message) || `${method} answered ${response.status}`);

    error.status = response.status;
    throw error;
  }

  return body;
}

/** What Node hides inside "fetch failed": the cause's code and message. */
function describe(error) {
  const cause = error.cause;
  const detail = cause ? [cause.code, cause.message].filter(Boolean).join(': ') : '';

  return detail ? `${error.message} (${detail})` : error.message;
}

/** Play's highest code for this app, read in an edit that is deleted, never committed. */
async function playHighest(key, pkg, base, ceiling) {
  const app = `${Api}/applications/${encodeURIComponent(pkg)}`;
  const token = await accessToken(key);
  const edit = await call(token, `${app}/edits`, { method: 'POST', json: {} });

  try {
    const [bundles, apks, tracks] = await Promise.all([
      call(token, `${app}/edits/${edit.id}/bundles`),
      call(token, `${app}/edits/${edit.id}/apks`).catch(() => ({})),
      call(token, `${app}/edits/${edit.id}/tracks`),
    ]);

    return highestInRange({ bundles: bundles.bundles || [], apks: apks.apks || [], tracks: tracks.tracks || [] }, base, ceiling);
  } finally {
    await call(token, `${app}/edits/${edit.id}`, { method: 'DELETE' }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------
// The commands.

async function number(args) {
  const file = args.file;
  const kind = args.kind === 'gradle' || args.kind === 'pubspec' ? args.kind : 'expo';
  const text = fs.readFileSync(file, 'utf8');
  const current = readCode(text, kind) ?? 1;
  const base = Number(args.base) || 0;
  const ceiling = args.ceiling ? Number(args.ceiling) : null;
  let storeHighest = null;

  if (args.store) {
    let key = null;

    try {
      key = playKey();
    } catch (error) {
      say(`couldn't read the Play key: ${error.message}. Going on without asking Play.`);
    }

    if (!key) {
      say("fluxon.yaml names no Play key, so Play wasn't asked which version codes it holds.");
    } else {
      try {
        storeHighest = await playHighest(key, args.package, base, ceiling);
        say(storeHighest === null ? 'Play holds no version code for this app yet.' : `Play holds version codes up to ${storeHighest} for this app.`);
      } catch (error) {
        say(`couldn't ask Play which version codes it holds (${error.status === undefined ? describe(error) : error.message}). Going on; Play refuses a repeat at upload.`);
      }
    }
  }

  const next = decideCode({ current, bump: args.bump === true, storeHighest });

  if (next === current && readCode(text, kind) !== null) {
    say(`version code ${current} stands.`);

    return 0;
  }

  fs.writeFileSync(file, writeCode(text, kind, next));
  say(`version code ${current} -> ${next} in ${path.basename(file)}.`);

  // The generated Gradle file, when the prebuild has already made one: it carries the
  // code into a build that doesn't prebuild again.
  if (typeof args.also === 'string' && fs.existsSync(args.also)) {
    const generated = fs.readFileSync(args.also, 'utf8');

    if (readCode(generated, 'gradle') !== null) {
      fs.writeFileSync(args.also, writeCode(generated, 'gradle', next));
    }
  }

  return 0;
}

/** The JDK's keytool: JAVA_HOME's, else whichever is on PATH. */
function keytool() {
  const home = process.env.JAVA_HOME;
  const name = process.platform === 'win32' ? 'keytool.exe' : 'keytool';
  const candidate = home ? path.join(home, 'bin', name) : null;

  return candidate && fs.existsSync(candidate) ? candidate : 'keytool';
}

/** The SHA-256 line of a keytool listing, or null. Never printed. */
const sha256Of = (output) => {
  const match = /SHA256:\s*([0-9A-F:]+)/i.exec(output || '');

  return match ? match[1].toUpperCase() : null;
};

function quiet(program, args) {
  try {
    return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return error.stdout || '';
  }
}

function check(args) {
  const strict = args.strict === true;
  const bundle = newest(args['aab-dir'], '.aab');

  if (!bundle) {
    say('no .aab to check.');

    return strict ? 1 : 0;
  }

  const tool = keytool();
  const signer = sha256Of(quiet(tool, ['-printcert', '-jarfile', bundle]));

  if (!signer) {
    say("couldn't read who signed the bundle (keytool, from a JDK, is needed).");

    return strict ? 1 : 0;
  }

  const debugKeystores = [path.join(os.homedir(), '.android', 'debug.keystore'), path.join(args['android-root'] || '.', 'app', 'debug.keystore')];
  const debug = debugKeystores
    .filter((file) => fs.existsSync(file))
    .map((file) => sha256Of(quiet(tool, ['-list', '-v', '-keystore', file, '-alias', 'androiddebugkey', '-storepass', 'android'])))
    .filter(Boolean);

  if (debug.includes(signer)) {
    say('the bundle is signed with the DEBUG key. Play refuses it: name an upload key in fluxon.yaml (signing:).');

    return strict ? 1 : 0;
  }

  say('the bundle is signed, and not with the debug key.');

  return 0;
}

async function upload(args) {
  const bundle = newest(args['aab-dir'], '.aab');

  if (!bundle) {
    say('no .aab to upload.');

    return 1;
  }

  let key;

  try {
    key = playKey();
  } catch (error) {
    say(`couldn't read the Play key: ${error.message}.`);

    return 1;
  }

  if (!key) {
    say('fluxon.yaml names no Play key (play: { key: ... }), so nothing can be uploaded.');

    return 1;
  }

  const pkg = args.package;
  const track = typeof args.track === 'string' ? args.track : 'internal';
  const notes = typeof args.notes === 'string' ? args.notes : undefined;
  const app = `${Api}/applications/${encodeURIComponent(pkg)}`;
  const megabytes = (fs.statSync(bundle).size / 1024 / 1024).toFixed(0);

  const once = async () => {
    try {
      const token = await accessToken(key);
      const edit = await call(token, `${app}/edits`, { method: 'POST', json: {} });

      say(`uploading ${path.basename(bundle)} (${megabytes} MB) to Play...`);

      const uploaded = await call(token, `${UploadApi}/applications/${encodeURIComponent(pkg)}/edits/${edit.id}/bundles?uploadType=media`, {
        method: 'POST',
        bytes: fs.readFileSync(bundle),
      });
      const release = (status) => ({
        track,
        releases: [{ status, versionCodes: [String(uploaded.versionCode)], ...(notes ? { releaseNotes: [{ language: 'en-US', text: notes }] } : {}) }],
      });
      const trackUrl = `${app}/edits/${edit.id}/tracks/${encodeURIComponent(track)}`;
      let draft = false;

      try {
        await call(token, trackUrl, { method: 'PUT', json: release('completed') });
      } catch (error) {
        if (!/draft/i.test(error.message)) {
          throw error;
        }

        draft = true;
        await call(token, trackUrl, { method: 'PUT', json: release('draft') });
      }

      let sentForReview = true;

      try {
        await call(token, `${app}/edits/${edit.id}:commit`, { method: 'POST' });
      } catch (error) {
        if (!/changesNotSentForReview/.test(error.message || '')) {
          throw error;
        }

        sentForReview = false;
        await call(token, `${app}/edits/${edit.id}:commit?changesNotSentForReview=true`, { method: 'POST' });
      }

      if (!sentForReview) {
        say(`version code ${uploaded.versionCode} is on ${track}, not yet sent for review: Play Console > Publishing overview > Send changes for review.`);
      } else if (draft) {
        say(`version code ${uploaded.versionCode} is a draft on ${track}: Play takes only drafts by API until the app's first production release. Roll it out once in Play Console.`);
      } else {
        say(`released version code ${uploaded.versionCode} to ${track}.`);
      }

      return 0;
    } catch (error) {
      if (error.status === undefined) {
        say(`couldn't reach Play: ${describe(error)}`);

        return 'unreachable';
      }

      say(`Play refused: ${error.message}`);

      if (/permission|not authori[sz]ed|caller does not have/i.test(error.message)) {
        say('the service account needs "Release apps to testing tracks" for this app, in Play Console > Users and permissions.');
      } else if (/version code \d+ has already been used/i.test(error.message)) {
        say('every upload needs a new version code: build with "Raise the version code".');
      } else if (/package not found|not found/i.test(error.message)) {
        say("Play doesn't know this app yet: create it in Play Console and upload its first bundle by hand.");
      }

      return 1;
    }
  };

  const first = await once();

  if (first !== 'unreachable') {
    return first;
  }

  say('trying once more, with a fresh connection and a new edit...');

  const second = await once();

  return second === 'unreachable' ? 1 : second;
}

if (require.main === module) {
  const [command, ...rest] = process.argv.slice(2);
  const args = options(rest);
  const commands = { number, check, upload };
  const chosen = commands[command];

  if (!chosen) {
    console.error('play-release.cjs number|check|upload ...');
    process.exit(2);
  }

  Promise.resolve()
    .then(() => chosen(args))
    .then(
      (code) => process.exit(typeof code === 'number' ? code : 0),
      (error) => {
        say(error.message);
        process.exit(1);
      },
    );
}

module.exports = { highestInRange, decideCode, readCode, writeCode, options, accessToken, call, describe, keytool, playKey, Api };
