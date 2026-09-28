/**
 * Runs on the Mac, after `orb ios release` uploaded a build: puts that build number on
 * master, and nothing else.
 *
 * Sent to `node -` over ssh by service.ts, from the repository on the Mac, so it works
 * whatever the Mac has checked out and needs nothing installed there but Node and git.
 *
 * WHY A WORKTREE ON ORIGIN/MASTER, NOT A PUSH OF THE BRANCH
 *   `orb ios release` commits the bump on whatever branch the Mac is on, which is often
 *   a feature branch: that is how `feat/watch-ask-wake` came to hold build 35 while
 *   master still said 31, and TestFlight then refused the next build made from master.
 *   Pushing that branch to master would carry every other commit on it. So master gets
 *   one commit, made on top of the latest origin/master, changing one line.
 *
 *   Never a force push. If master moved in the seconds between fetch and push, git
 *   refuses and this says so; the upload itself has already succeeded either way.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const buildNumber = (text) => Number(JSON.parse(text).expo.ios.buildNumber);

const uploaded = buildNumber(fs.readFileSync(path.join('client', 'app.json'), 'utf8'));

git('fetch', '--quiet', 'origin', 'master');

const onMaster = buildNumber(git('show', 'origin/master:client/app.json'));

if (!Number.isInteger(uploaded) || uploaded <= onMaster) {
  console.log(`master already has build ${onMaster}; nothing to push.`);
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-build-number-'));

git('worktree', 'add', '--quiet', '--detach', dir, 'origin/master');

try {
  const file = path.join(dir, 'client', 'app.json');
  const text = fs.readFileSync(file, 'utf8');

  // A textual edit of the one value, so master's formatting is kept exactly.
  const next = text.replace(/("buildNumber"\s*:\s*")\d+(")/, `$1${uploaded}$2`);

  if (next === text) {
    throw new Error("could not find expo.ios.buildNumber in master's client/app.json");
  }

  fs.writeFileSync(file, next);
  git('-C', dir, 'commit', '--quiet', '-am', `Bump the iOS build number to ${uploaded}`);
  git('-C', dir, 'push', '--quiet', 'origin', 'HEAD:master');
  console.log(`pushed build ${uploaded} to master (was ${onMaster}).`);
} catch (error) {
  console.error(`could not push build ${uploaded} to master: ${(error.stderr || error.message || String(error)).trim()}`);
  process.exitCode = 1;
} finally {
  git('worktree', 'remove', '--force', dir);
}
