/**
 * Raises the app's version on main, then brings a checkout onto it.
 *
 * `node set-version.cjs push <version> <repo> [--edits <json>]` on this PC: one commit on
 * top of the latest origin/main, made in a temporary worktree, changing the version in
 * every place the project writes it, pushed to main. Then this checkout follows. `node -
 * follow <version> [--edits <json>]` on the Mac, from stdin, in its repository: the Mac
 * follows.
 *
 * WHERE THE VERSION IS (`--edits`, 2026-12-01)
 *   A JSON list of { file, kind, key? }, from fluxon.yaml (src/project/versionFiles.ts):
 *   `versions.marketing` first, which is read as main's current version, then each app's
 *   own place. Kinds: `json` (a key path, `expo.version`), `lock` (an npm lock, which holds
 *   it twice: at its top and on the root package under `packages[""]`), `gradle`
 *   (versionName), `pubspec` (a Flutter app's `version: 1.2.3+45`, before the `+`, so the
 *   build number stays) and `pbxproj` (every MARKETING_VERSION). Each is a textual edit of
 *   the value, so the file's formatting (and a Windows checkout's CRLF) is kept exactly.
 *   Without `--edits`, Orbit's four places, as before: client/app.json, its package.json
 *   and lock (what #640 did by hand for 1.0.1), and the Wear OS app's Gradle file, whose
 *   name sat at 1.0.0 until 1.0.3.
 *
 * WHY
 *   Apple closes a version to new builds once it is approved. On 2026-10-31 build 89
 *   was archived at 1.0.1 a week after 1.0.1 was approved, and the upload was refused
 *   twice (90062, 90186), each after a full archive. The version had to reach main and
 *   then the Mac, whose main held its own unpushed bump to 89, so a plain pull there
 *   would have stopped at "divergent branches".
 *
 * WHAT FOLLOWING DOES
 *   Only a checkout on main moves. A main that origin's already contains fast-forwards.
 *   A main whose own commits change nothing but build numbers (a release that never
 *   reached Apple leaves exactly that) is moved onto origin's with `reset --keep`,
 *   which refuses rather than touch a change of its own; a TestFlight build asks App
 *   Store Connect for the number again either way. An uncommitted file is discarded
 *   only when it is what origin's main holds (an Android bump already pushed); any
 *   other work is left alone and named.
 *
 *   Never a force push. If main moved between fetch and push, git refuses and this
 *   says so.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const succeeds = (...args) => {
  try {
    git(...args);

    return true;
  } catch {
    return false;
  }
};
const reason = (error) => (error.stderr || error.message || String(error)).trim();
const normal = (text) => text.replace(/\r\n/g, '\n').trimEnd();

/** Orbit's places, for a project with no fluxon.yaml (versionFiles.ts `LegacyEdits`). */
const LegacyEdits = [
  { file: 'client/app.json', kind: 'json', key: 'expo.version' },
  { file: 'client/package.json', kind: 'json', key: 'version' },
  { file: 'client/package-lock.json', kind: 'lock' },
  { file: 'watch/wear/app/build.gradle.kts', kind: 'gradle' },
];

/** Gradle's `versionName "1.0"` or `versionName = "1.0"`. */
const GradleName = /(\bversionName\s*=?\s*["'])([^"']+)(["'])/;

/** A pubspec's `version: 1.2.3+45`: the name only, so the `+45` stays. */
const PubspecName = /^(version:[ \t]*["']?)([0-9][^\s+"'#]*)/m;

/** Every MARKETING_VERSION in an Xcode project, one per target and configuration. */
const PbxName = /(MARKETING_VERSION = "?)([0-9][0-9.]*)("?;)/g;

/**
 * Where the string value at a key path is in JSON text, as [start, end) of its contents,
 * or null. A scan rather than a parse, so the text is edited in place: strings and escapes
 * are skipped, and only a value under exactly these keys matches, never a same-named key
 * deeper in (an Expo plugin's settings can hold a "version" of their own).
 */
function jsonStringAt(text, keys) {
  const stack = []; // the key each open container is the value of; undefined for none
  const kinds = [];
  let key; // the key whose value comes next, in an object
  let wantKey = false;

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];

    if (c === '"') {
      let j = i + 1;

      while (j < text.length && text[j] !== '"') {
        j += text[j] === '\\' ? 2 : 1;
      }

      let k = j + 1;

      while (/\s/.test(text[k] ?? '')) {
        k += 1;
      }

      if (wantKey && kinds.at(-1) === '{' && text[k] === ':') {
        key = JSON.parse(text.slice(i, j + 1));
        wantKey = false;
        i = k;
        continue;
      }

      const at = [...stack.slice(1), key];

      if (key !== undefined && at.length === keys.length && at.every((part, index) => part === keys[index])) {
        return [i + 1, j];
      }

      key = undefined;
      i = j;
      continue;
    }

    if (c === '{' || c === '[') {
      stack.push(key);
      kinds.push(c);
      key = undefined;
      wantKey = c === '{';
    } else if (c === '}' || c === ']') {
      stack.pop();
      kinds.pop();
      key = undefined;
    } else if (c === ',') {
      key = undefined;
      wantKey = kinds.at(-1) === '{';
    }
  }

  return null;
}

/** The version a file's text holds, as `edit` says it is kept, or undefined. */
function readVersion(text, edit) {
  if (edit.kind === 'json' || edit.kind === 'lock') {
    const at = jsonStringAt(text, (edit.key || 'version').split('.'));

    return at ? text.slice(at[0], at[1]) : undefined;
  }

  const pattern = edit.kind === 'gradle' ? GradleName : edit.kind === 'pubspec' ? PubspecName : new RegExp(PbxName.source);

  return pattern.exec(text)?.[2];
}

/** The text with its version set to `version`; throws when the file holds none where `edit` says. */
function writeVersion(text, edit, version) {
  const setJson = (from, keys, required) => {
    const at = jsonStringAt(from, keys);

    if (!at) {
      if (required) {
        throw new Error(`no "${keys.join('.')}" in ${edit.file}`);
      }

      return from;
    }

    return `${from.slice(0, at[0])}${version}${from.slice(at[1])}`;
  };

  switch (edit.kind) {
    case 'json':
      return setJson(text, (edit.key || 'version').split('.'), true);
    case 'lock':
      return setJson(setJson(text, ['version'], true), ['packages', '', 'version'], false);
    case 'gradle':
    case 'pubspec': {
      const pattern = edit.kind === 'gradle' ? GradleName : PubspecName;

      if (!pattern.test(text)) {
        throw new Error(`no version in ${edit.file}`);
      }

      // The pubspec's pattern has no group after the version (its `+N` is left outside the
      // match), so the closing quote is the Gradle pattern's third group only.
      return text.replace(pattern, (...groups) => `${groups[1]}${version}${edit.kind === 'gradle' ? groups[3] : ''}`);
    }
    case 'pbxproj':
      if (!new RegExp(PbxName.source).test(text)) {
        throw new Error(`no MARKETING_VERSION in ${edit.file}`);
      }

      return text.replace(PbxName, (_match, before, _old, after) => `${before}${version}${after}`);
    default:
      throw new Error(`Fluxon doesn't know how ${edit.file} holds its version (${edit.kind})`);
  }
}

/**
 * The lines a release changes on its own: build numbers, never the version. A pubspec
 * holds both on one line, so its line counts only in a pair whose names agree (below).
 */
const NumberLine = /^\s*("buildNumber"|"versionCode"|versionCode\s*=|CURRENT_PROJECT_VERSION = )/;
const PubspecLine = /^version:[ \t]*["']?([0-9][^\s+"'#]*)\+\d+/;

const isVersion = (value) => /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value ?? '');

/** Negative, zero or positive, as `a` is below, at or above `b`, part by part. */
function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);

  for (let i = 0; i < 3; i += 1) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) {
      return (left[i] ?? 0) - (right[i] ?? 0);
    }
  }

  return 0;
}

let Edits = LegacyEdits;

const mainVersion = () => {
  const first = Edits[0];

  return first ? readVersion(git('show', `origin/main:${first.file}`), first) : undefined;
};

// <push-main> The same in set-version.cjs and push-build-number.cjs (they run alone on the Mac); a test holds them together.
/**
 * Pushes HEAD of `dir` to main. Where main takes changes only by pull request (GitHub's
 * protected branch, GH006, or a ruleset, GH013), the same commit goes to `branch` instead,
 * and one line says so, from which Fluxon opens the pull request as the project's account:
 * the token stays on the PC. Never forced onto main; the branch is Fluxon's own and holds only
 * this change, so a retry may replace it. 'main' or 'branch'; any other refusal throws.
 */
function pushMain(dir, branch, title) {
  try {
    execFileSync('git', ['-C', dir, 'push', '--quiet', 'origin', 'HEAD:main'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    return 'main';
  } catch (error) {
    const said = `${error.stderr || ''}${error.stdout || ''}`;

    if (!/GH006|GH013|protected branch|repository rule|pull request/i.test(said)) {
      throw error;
    }
  }

  execFileSync('git', ['-C', dir, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`fluxon: pull-request ${branch} :: ${title}`);

  return 'branch';
}
// </push-main>

/** One commit on the latest main, pushed there or, where main takes pull requests, to a branch: 'main' or 'branch'. */
function pushVersion(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxon-version-'));

  git('worktree', 'add', '--quiet', '--detach', dir, 'origin/main');

  try {
    for (const edit of Edits) {
      const full = path.join(dir, ...edit.file.split('/'));

      if (!fs.existsSync(full)) {
        throw new Error(`main has no ${edit.file}`);
      }

      fs.writeFileSync(full, writeVersion(fs.readFileSync(full, 'utf8'), edit, version));
    }

    git('-C', dir, 'commit', '--quiet', '-am', `Raise the app version to ${version}`);

    return pushMain(dir, `fluxon/version-${version}`, `Raise the app version to ${version}`);
  } finally {
    git('worktree', 'remove', '--force', dir);
  }
}

/** Whether every change between two commits is a build-number line. */
function onlyNumbers(from, to) {
  const diff = git('diff', '--unified=0', from, to);
  const changed = diff.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));
  const rest = changed.filter((line) => !NumberLine.test(line.slice(1)));

  // What's left must be pubspec lines whose build number alone moved: as many removed as
  // added, carrying the same names.
  const names = (sign) =>
    rest
      .filter((line) => line[0] === sign)
      .map((line) => PubspecLine.exec(line.slice(1))?.[1])
      .sort();
  const removed = names('-');
  const added = names('+');

  return removed.every(Boolean) && added.every(Boolean) && removed.length === added.length && removed.every((name, index) => name === added[index]);
}

function follow(machine) {
  git('fetch', '--quiet', 'origin', 'main');

  const onMain = mainVersion();
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');

  if (branch !== 'main') {
    console.log(`${machine} is on ${branch}, not main; left as it is. Put it on main to build ${onMain}.`);

    return true;
  }

  // Uncommitted files that are exactly what origin's main holds: a bump already pushed.
  // Untrimmed: `git()` would take the leading space of " M <file>" and the name with it.
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' });

  for (const line of status.split('\n').filter(Boolean)) {
    const file = line.slice(3);

    if (succeeds('cat-file', '-e', `origin/main:${file}`)
      && normal(fs.readFileSync(file, 'utf8')) === normal(git('show', `origin/main:${file}`))) {
      git('checkout', '--', file);
      console.log(`discarded ${file}, which only repeated what main already holds.`);
    }
  }

  const head = git('rev-parse', 'HEAD');

  if (head === git('rev-parse', 'origin/main')) {
    console.log(`${machine} is on main at ${onMain}.`);

    return true;
  }

  if (succeeds('merge-base', '--is-ancestor', 'HEAD', 'origin/main')) {
    if (!succeeds('merge', '--ff-only', '--quiet', 'origin/main')) {
      console.log(`${machine} could not fast-forward; run git status there.`);

      return false;
    }

    console.log(`${machine} moved forward onto main at ${onMain}.`);

    return true;
  }

  const base = git('merge-base', 'HEAD', 'origin/main');

  if (onlyNumbers(base, 'HEAD')) {
    if (!succeeds('reset', '--quiet', '--keep', 'origin/main')) {
      console.log(`${machine} has uncommitted changes that main's commits touch; run git status there.`);

      return false;
    }

    console.log(`${machine}'s main held only an unpushed build number; moved onto main at ${onMain}.`);

    return true;
  }

  console.log(`${machine}'s main has work of its own beyond build numbers; left as it is.`);

  return false;
}

/** The positional arguments, and `--edits <json>` wherever it is. */
function parseArgs(argv) {
  const positional = [];
  let edits;

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--edits') {
      edits = JSON.parse(argv[i + 1] ?? '[]');
      i += 1;
    } else {
      positional.push(argv[i]);
    }
  }

  return { positional, edits };
}

function main() {
  const { positional, edits } = parseArgs(process.argv.slice(2));
  const [mode, version, repo] = positional;

  if (Array.isArray(edits) && edits.length > 0) {
    Edits = edits;
  }

  if (repo) {
    process.chdir(repo);
  }

  try {
    if (mode === 'push') {
      if (!isVersion(version)) {
        throw new Error(`"${version}" is not a version like 1.0.2`);
      }

      git('fetch', '--quiet', 'origin', 'main');

      const current = mainVersion();

      if (!current) {
        throw new Error(`main's ${Edits[0]?.file ?? 'project'} holds no version Fluxon can read`);
      }

      if (isVersion(current) && compareVersions(version, current) <= 0) {
        throw new Error(`main is already at ${current}; a version only goes up`);
      }

      if (pushVersion(version) === 'branch') {
        // Main takes it only by pull request: nothing on main yet, so neither checkout moves.
        console.log(`main takes changes only by pull request: ${version} (was ${current}) is on the branch fluxon/version-${version}. Merge its pull request, then pull.`);
        process.exitCode = 3;

        return;
      }

      console.log(`pushed ${version} to main (was ${current}): ${Edits.map((edit) => edit.file).join(', ')}.`);
    }

    if (!follow(mode === 'push' ? 'this PC' : 'the Mac')) {
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`could not set the version: ${reason(error)}`);
    process.exitCode = 1;
  }
}

// Run as a script (`node set-version.cjs`, or `node -` with it on stdin); required by the
// tests for its readers and writers.
if (require.main === module || module.id === '[stdin]') {
  main();
}

module.exports = { jsonStringAt, readVersion, writeVersion, onlyNumbers, parseArgs, pushMain };
