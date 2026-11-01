/**
 * Raises the app's version on main, then brings a checkout onto it.
 *
 * `node set-version.cjs push <version> <repo>` on this PC: one commit on top of the
 * latest origin/main, made in a temporary worktree, changing `expo.version` in
 * client/app.json, the version in client/package.json and its lock (what #640 did by
 * hand for 1.0.1) and the Wear OS app's `versionName`, pushed to main. Then this checkout follows. `node - follow
 * <version>` on the Mac, from stdin, in its repository: the Mac follows.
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
 *   which refuses rather than touch a change of its own; `orb ios release` asks App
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

const AppJson = 'client/app.json';

/*
 * The four places the version is written, each a textual edit of one value so the
 * file's formatting (and a Windows checkout's CRLF) is kept exactly. The lock holds it
 * twice: at its top, and on the root package under `packages[""]`. The iPhone, the
 * Apple Watch and the Android phone all take `expo.version` at prebuild; the Wear OS
 * app is its own Gradle project, and its name sat at 1.0.0 until 1.0.3.
 */
const Edits = [
  { file: AppJson, patterns: [/("version"\s*:\s*")[^"]*(")/] },
  { file: 'client/package.json', patterns: [/("version"\s*:\s*")[^"]*(")/] },
  {
    file: 'client/package-lock.json',
    patterns: [/("version"\s*:\s*")[^"]*(")/, /("packages"\s*:\s*\{\s*""\s*:\s*\{[^{}]*?"version"\s*:\s*")[^"]*(")/],
  },
  { file: 'watch/wear/app/build.gradle.kts', patterns: [/(versionName\s*=\s*")[^"]*(")/] },
];

/** The lines a release changes on its own: build numbers, never the version. */
const NumberLine = /^\s*("buildNumber"|"versionCode"|versionCode\s*=)/;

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

const versionIn = (text) => JSON.parse(text).expo.version;
const mainVersion = () => versionIn(git('show', `origin/main:${AppJson}`));

function pushVersion(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-version-'));

  git('worktree', 'add', '--quiet', '--detach', dir, 'origin/main');

  try {
    for (const { file, patterns } of Edits) {
      const full = path.join(dir, ...file.split('/'));
      let text = fs.readFileSync(full, 'utf8');

      for (const pattern of patterns) {
        if (!pattern.test(text)) {
          throw new Error(`could not find the version in main's ${file}`);
        }

        text = text.replace(pattern, `$1${version}$2`);
      }

      fs.writeFileSync(full, text);
    }

    git('-C', dir, 'commit', '--quiet', '-am', `Raise the app version to ${version}`);
    git('-C', dir, 'push', '--quiet', 'origin', 'HEAD:main');
  } finally {
    git('worktree', 'remove', '--force', dir);
  }
}

/** Whether every change between two commits is a build-number line. */
function onlyNumbers(from, to) {
  const diff = git('diff', '--unified=0', from, to);

  return diff
    .split('\n')
    .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
    .every((line) => NumberLine.test(line.slice(1)));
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

const [mode, version, repo] = process.argv.slice(2);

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

    if (compareVersions(version, current) <= 0) {
      throw new Error(`main is already at ${current}; a version only goes up`);
    }

    pushVersion(version);
    console.log(`pushed ${version} to main (was ${current}).`);
  }

  if (!follow(mode === 'push' ? 'this PC' : 'the Mac')) {
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`could not set the version: ${reason(error)}`);
  process.exitCode = 1;
}
