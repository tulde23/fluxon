/**
 * After a release build, puts its build number on main, and nothing else.
 *
 * `node - ios` on the Mac, after `orb ios release` uploaded to TestFlight: sent over ssh
 * by service.ts, from the repository there, so it needs nothing installed but Node and
 * git. `node push-build-number.cjs android <repo>` on this PC, after the App Bundle
 * recipe built the bundle for Play: the versionCode, which used to stay an uncommitted
 * edit and blocked the next pull every time main moved (twice on 2026-10-01). `node
 * push-build-number.cjs wear <repo>` after the Wear bundle: its versionCode, in
 * watch/wear/app/build.gradle.kts.
 *
 * TWO WAYS TO GET THE NUMBER THERE
 *   On main, with nothing ahead of origin/main but the bump the release committed,
 *   that commit is pushed as it is: a fast-forward, so the Mac and GitHub hold the same
 *   commit.
 *
 *   Anywhere else (a feature branch, or a main with other work on it) main gets one
 *   new commit, made on top of the latest origin/main in a temporary worktree,
 *   changing one line. Pushing the branch would carry everything else on it: that is
 *   how `feat/watch-ask-wake` came to hold build 35 while main said 31.
 *
 *   Never a force push. If main moved in the seconds between fetch and push, git
 *   refuses and this says so; the upload itself has already succeeded either way.
 *
 * AND THEN THE MAC'S OWN MAIN
 *   A Mac on main that ends up holding its own bump beside main's has two commits
 *   with one change, and its next `git pull` stops at "divergent branches" (seen
 *   2026-09-28). Wherever the two hold the same files, the Mac's main is moved onto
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

/*
 * Any project's version code, for a fluxon.yaml build (2026-11-25):
 * `node push-build-number.cjs file <repo> <file relative to it> expo|gradle|pubspec`. An
 * Expo app.json holds it as "versionCode", a Gradle file as `versionCode 5` or `= 5`, a
 * Flutter app's pubspec.yaml as the `+5` of `version: 1.2.3+5`.
 */
function fileMode(file, kind) {
  // The same reading and writing as the build's version-code step (play-release.cjs), so
  // the two agree on where the number is. Above all, an Expo app.json with no versionCode
  // yet (Expo's default is 1) gets one in expo.android exactly, found by key path, as the
  // build added it: a plain replace found nothing in main's file and refused (2026-11-25,
  // InkStat's first upload through Fluxon). Beside this script when packaged, in
  // src/project when run from source; loaded only here, since the Mac's iOS mode runs
  // this script from stdin with nothing beside it.
  const release = [path.join(__dirname, 'play-release.cjs'), path.join(__dirname, '..', '..', 'project', 'play-release.cjs')]
    .filter((candidate) => fs.existsSync(candidate))
    .map((candidate) => require(candidate))[0];

  if (!release) {
    throw new Error("Fluxon's play-release.cjs is missing beside push-build-number.cjs");
  }

  const which = kind === 'gradle' || kind === 'pubspec' ? kind : 'expo';

  return {
    file,
    read: (text) => release.readCode(text, which) ?? 1,
    write: (text, value) => release.writeCode(text, which, value),
    pattern: which === 'gradle' ? /(versionCode\s*=?\s*)\d+()/ : which === 'pubspec' ? /^(version:[ \t]*["']?[0-9][^\s+"'#]*\+)\d+()/m : /("versionCode"\s*:\s*)\d+()/,
    label: 'the Android version code',
    machine: 'this checkout',
  };
}

const mode = process.argv[2] === 'file' ? fileMode(String(process.argv[4] ?? '').replace(/\\/g, '/'), process.argv[5]) : (Modes[process.argv[2]] ?? Modes.ios);

if (process.argv[3]) {
  process.chdir(process.argv[3]);
}

// The file as git names it (forward slashes), and as the disk does from a root.
const { file: versionFile, pattern, label, machine } = mode;
const buildNumber = mode.read;

// The number written into a file's text: the file mode's own writer (which can add a
// missing versionCode), else the pattern's one-number replace.
const withNumber = (text, value) => (mode.write ? mode.write(text, value) : text.replace(pattern, `$1${value}$2`));
const localPath = (root = '.') => path.join(root, ...versionFile.split('/'));

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const uploaded = buildNumber(fs.readFileSync(localPath(), 'utf8'));

function reconcileMain() {
  if (branch !== 'main') {
    return;
  }

  git('fetch', '--quiet', 'origin', 'main');

  /*
   * The bump left uncommitted, as an Android build leaves it. Discarded, or the move
   * below refuses ("Entry '<the version file>' not uptodate") and the next pull stops the
   * same way. Only when nothing anybody wrote in it is lost: either it is exactly what
   * main holds, or it is exactly this build's own bump on top of the commit checked
   * out, and main has that number or a later one.
   *
   * The second case is the one that matters when both apps are built at once. On
   * 2026-10-03 the iOS release pushed build 45 while the Android bundle was building,
   * so main's app.json differed from this checkout's in the iOS line as well, the
   * first test failed, and the move refused.
   *
   * Other changed files don't stop it: only this file is discarded, and `reset --keep`
   * below keeps every other change, refusing only where main changed the same file.
   * Until 2026-12-09 this needed the version file to be the only change, and a build
   * hook almost always leaves another: Keylo's Rust step rewrote a generated header,
   * identical but for its line endings, which git counts as modified on Windows, so
   * every Keylo bundle left app.json's bump behind and the next pull stopped on it.
   */
  const dirty = git('diff', 'HEAD', '--name-only').split('\n');

  if (dirty.includes(versionFile)) {
    const normal = (text) => text.replace(/\r\n/g, '\n').trimEnd();
    const local = normal(fs.readFileSync(localPath(), 'utf8'));
    const main = normal(git('show', `origin/main:${versionFile}`));
    const ownBump = normal(withNumber(git('show', `HEAD:${versionFile}`), uploaded));

    if (local === main || (local === ownBump && buildNumber(main) >= uploaded)) {
      git('checkout', 'HEAD', '--', versionFile);
    }
  }

  if (git('rev-parse', 'HEAD') === git('rev-parse', 'origin/main')) {
    return;
  }

  // What the Mac's main has that origin's does not, measured from where they split:
  // if that is only the build number, and origin holds that number or a later one,
  // nothing of the Mac's is lost by taking origin's main, whatever else moved there.
  const base = git('merge-base', 'HEAD', 'origin/main');
  const own = git('diff', '--name-only', base, 'HEAD');
  const onMainNow = buildNumber(git('show', `origin/main:${versionFile}`));

  if ((own === '' || own === versionFile) && onMainNow >= uploaded) {
    git('reset', '--quiet', '--keep', 'origin/main');
    console.log(`moved ${machine}'s main onto origin/main, so its next pull does not diverge.`);
  } else {
    console.log(`${machine}'s main has work of its own beyond the build number; left as it is.`);
  }
}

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

/** Where a pull request carries the number: `fluxon/<label as words>-<number>`. */
const numberBranch = () => `fluxon/${label.replace(/^the /, '').replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${uploaded}`;

function pushOwnCommit() {
  if (pushMain('.', numberBranch(), `Bump ${label} to ${uploaded}`) === 'branch') {
    console.log(`main takes changes only by pull request: build ${uploaded} is on the branch ${numberBranch()}; merge it before the next upload.`);

    return;
  }

  console.log(`pushed build ${uploaded} to main, as the commit the release made.`);
}

function pushOneLine(onMain) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-build-number-'));

  git('worktree', 'add', '--quiet', '--detach', dir, 'origin/main');

  try {
    const file = localPath(dir);
    const text = fs.readFileSync(file, 'utf8');

    // A textual edit of the one value, so main's formatting is kept exactly.
    const next = withNumber(text, uploaded);

    if (next === text) {
      throw new Error(`could not find ${label} in main's ${versionFile}`);
    }

    fs.writeFileSync(file, next);
    git('-C', dir, 'commit', '--quiet', '-am', `Bump ${label} to ${uploaded}`);
    if (pushMain(dir, numberBranch(), `Bump ${label} to ${uploaded}`) === 'branch') {
      console.log(`main takes changes only by pull request: build ${uploaded} (main has ${onMain}) is on the branch ${numberBranch()}; merge it before the next upload.`);

      return;
    }

    console.log(`pushed build ${uploaded} to main (was ${onMain}).`);
  } finally {
    git('worktree', 'remove', '--force', dir);
  }
}

try {
  git('fetch', '--quiet', 'origin', 'main');

  const onMain = buildNumber(git('show', `origin/main:${versionFile}`));

  if (!Number.isInteger(uploaded) || uploaded <= onMain) {
    console.log(`main already has build ${onMain}; nothing to push.`);
  } else if (
    branch === 'main'
    && succeeds('merge-base', '--is-ancestor', 'origin/main', 'HEAD')
    && git('diff', '--name-only', 'origin/main', 'HEAD') === versionFile
  ) {
    pushOwnCommit();
  } else {
    pushOneLine(onMain);
  }

} catch (error) {
  console.error(`could not push build ${uploaded} to main: ${reason(error)}`);
  process.exitCode = 1;
}

/*
 * Apart from the push, and reported apart from it. When this failed it used to be
 * reported as "could not push build N to main" straight after the line saying it had
 * been pushed, and the caller then said the number "did not reach main", so a build
 * that was fine looked as if it needed redoing (2026-10-03). The number is on main
 * either way; what failed is only this checkout catching up, so the exit is still 0.
 */
if (process.exitCode !== 1) {
  try {
    reconcileMain();
  } catch (error) {
    console.error(`build ${uploaded} is on main, but ${machine} could not be moved onto it: ${reason(error)}`);
    console.error('run git status there; pulling once the change it names is dealt with fixes it.');
  }
}
