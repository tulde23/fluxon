/**
 * After a release build, puts its build number on master, and nothing else.
 *
 * `node - ios` on the Mac, after `orb ios release` uploaded to TestFlight: sent over ssh
 * by service.ts, from the repository there, so it needs nothing installed but Node and
 * git. `node push-build-number.cjs android <repo>` on this PC, after the App Bundle
 * recipe built the bundle for Play: the versionCode, which used to stay an uncommitted
 * edit and blocked the next pull every time master moved (twice on 2026-10-01). `node
 * push-build-number.cjs wear <repo>` after the Wear bundle: its versionCode, in
 * watch/wear/app/build.gradle.kts.
 *
 * TWO WAYS TO GET THE NUMBER THERE
 *   On master, with nothing ahead of origin/master but the bump the release committed,
 *   that commit is pushed as it is: a fast-forward, so the Mac and GitHub hold the same
 *   commit.
 *
 *   Anywhere else (a feature branch, or a master with other work on it) master gets one
 *   new commit, made on top of the latest origin/master in a temporary worktree,
 *   changing one line. Pushing the branch would carry everything else on it: that is
 *   how `feat/watch-ask-wake` came to hold build 35 while master said 31.
 *
 *   Never a force push. If master moved in the seconds between fetch and push, git
 *   refuses and this says so; the upload itself has already succeeded either way.
 *
 * AND THEN THE MAC'S OWN MASTER
 *   A Mac on master that ends up holding its own bump beside master's has two commits
 *   with one change, and its next `git pull` stops at "divergent branches" (seen
 *   2026-09-28). Wherever the two hold the same files, the Mac's master is moved onto
 *   origin's with `reset --keep`, which refuses rather than touch a change of its own.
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

/*
 * Which number, and where it lives. iOS's build number is a string in app.json and the
 * phone's versionCode a number there; the Wear app's versionCode is in its own Gradle
 * file (100001 and up), which the Wear bundle's --bump raised and nothing committed, so
 * it sat in the working tree after every Wear release (2026-10-13) and blocked the next
 * pull exactly as the phone's used to. Each has its own file, its own pattern for the
 * one-line edit, and its own commit message.
 */
const Modes = {
  ios: {
    file: 'client/app.json',
    read: (text) => Number(JSON.parse(text).expo.ios.buildNumber),
    pattern: /("buildNumber"\s*:\s*")\d+(")/,
    label: 'the iOS build number',
    machine: 'the Mac',
  },
  android: {
    file: 'client/app.json',
    read: (text) => Number(JSON.parse(text).expo.android.versionCode),
    pattern: /("versionCode"\s*:\s*)\d+()/,
    label: 'the Android version code',
    machine: 'this checkout',
  },
  wear: {
    file: 'watch/wear/app/build.gradle.kts',
    read: (text) => Number(text.match(/versionCode\s*=\s*(\d+)/)?.[1]),
    pattern: /(versionCode\s*=\s*)\d+()/,
    label: 'the Wear version code',
    machine: 'this checkout',
  },
};

const mode = Modes[process.argv[2]] ?? Modes.ios;

if (process.argv[3]) {
  process.chdir(process.argv[3]);
}

// The file as git names it (forward slashes), and as the disk does from a root.
const { file: versionFile, pattern, label, machine } = mode;
const buildNumber = mode.read;
const localPath = (root = '.') => path.join(root, ...versionFile.split('/'));

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const uploaded = buildNumber(fs.readFileSync(localPath(), 'utf8'));

function reconcileMaster() {
  if (branch !== 'master') {
    return;
  }

  git('fetch', '--quiet', 'origin', 'master');

  /*
   * The bump left uncommitted, as an Android build leaves it. Discarded, or the move
   * below refuses ("Entry '<the version file>' not uptodate") and the next pull stops the
   * same way. Only when it is the one changed file and nothing anybody wrote is lost:
   * either it is exactly what master holds, or it is exactly this build's own bump on
   * top of the commit checked out, and master has that number or a later one.
   *
   * The second case is the one that matters when both apps are built at once. On
   * 2026-10-03 the iOS release pushed build 45 while the Android bundle was building,
   * so master's app.json differed from this checkout's in the iOS line as well, the
   * first test failed, and the move refused.
   */
  const dirty = git('status', '--porcelain', '--untracked-files=no');

  if (dirty === `M ${versionFile}` || dirty === ` M ${versionFile}`) {
    const normal = (text) => text.replace(/\r\n/g, '\n').trimEnd();
    const local = normal(fs.readFileSync(localPath(), 'utf8'));
    const master = normal(git('show', `origin/master:${versionFile}`));
    const ownBump = normal(git('show', `HEAD:${versionFile}`).replace(pattern, `$1${uploaded}$2`));

    if (local === master || (local === ownBump && buildNumber(master) >= uploaded)) {
      git('checkout', '--', versionFile);
    }
  }

  if (git('rev-parse', 'HEAD') === git('rev-parse', 'origin/master')) {
    return;
  }

  // What the Mac's master has that origin's does not, measured from where they split:
  // if that is only the build number, and origin holds that number or a later one,
  // nothing of the Mac's is lost by taking origin's master, whatever else moved there.
  const base = git('merge-base', 'HEAD', 'origin/master');
  const own = git('diff', '--name-only', base, 'HEAD');
  const onMasterNow = buildNumber(git('show', `origin/master:${versionFile}`));

  if ((own === '' || own === versionFile) && onMasterNow >= uploaded) {
    git('reset', '--quiet', '--keep', 'origin/master');
    console.log(`moved ${machine}'s master onto origin/master, so its next pull does not diverge.`);
  } else {
    console.log(`${machine}'s master has work of its own beyond the build number; left as it is.`);
  }
}

function pushOwnCommit() {
  git('push', '--quiet', 'origin', 'HEAD:master');
  console.log(`pushed build ${uploaded} to master, as the commit the release made.`);
}

function pushOneLine(onMaster) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-build-number-'));

  git('worktree', 'add', '--quiet', '--detach', dir, 'origin/master');

  try {
    const file = localPath(dir);
    const text = fs.readFileSync(file, 'utf8');

    // A textual edit of the one value, so master's formatting is kept exactly.
    const next = text.replace(pattern, `$1${uploaded}$2`);

    if (next === text) {
      throw new Error(`could not find ${label} in master's ${versionFile}`);
    }

    fs.writeFileSync(file, next);
    git('-C', dir, 'commit', '--quiet', '-am', `Bump ${label} to ${uploaded}`);
    git('-C', dir, 'push', '--quiet', 'origin', 'HEAD:master');
    console.log(`pushed build ${uploaded} to master (was ${onMaster}).`);
  } finally {
    git('worktree', 'remove', '--force', dir);
  }
}

try {
  git('fetch', '--quiet', 'origin', 'master');

  const onMaster = buildNumber(git('show', `origin/master:${versionFile}`));

  if (!Number.isInteger(uploaded) || uploaded <= onMaster) {
    console.log(`master already has build ${onMaster}; nothing to push.`);
  } else if (
    branch === 'master'
    && succeeds('merge-base', '--is-ancestor', 'origin/master', 'HEAD')
    && git('diff', '--name-only', 'origin/master', 'HEAD') === versionFile
  ) {
    pushOwnCommit();
  } else {
    pushOneLine(onMaster);
  }

} catch (error) {
  console.error(`could not push build ${uploaded} to master: ${reason(error)}`);
  process.exitCode = 1;
}

/*
 * Apart from the push, and reported apart from it. When this failed it used to be
 * reported as "could not push build N to master" straight after the line saying it had
 * been pushed, and the caller then said the number "did not reach master", so a build
 * that was fine looked as if it needed redoing (2026-10-03). The number is on master
 * either way; what failed is only this checkout catching up, so the exit is still 0.
 */
if (process.exitCode !== 1) {
  try {
    reconcileMaster();
  } catch (error) {
    console.error(`build ${uploaded} is on master, but ${machine} could not be moved onto it: ${reason(error)}`);
    console.error('run git status there; pulling once the change it names is dealt with fixes it.');
  }
}
