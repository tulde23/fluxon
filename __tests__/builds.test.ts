import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { conflicts, isProblem, isTag, nextTag, orbArgs, RecipeIds, Recipes, stopsGradleFirst, stripAnsi } from '../src/modules/builds/recipes.ts';
import { inProject } from '../src/engine/projectScope.ts';
import { detachedFiles, detachedFollow, detachedLaunch, detachedRunner, macJobFiles, macJobLog, macScript, macSlug, pruneRelease, StillRunningCode } from '../src/modules/builds/service.ts';

const Files = macJobFiles('Orbit', 'job-1');

/**
 * A Mac script `cd`s into the project's own checkout there, so it is written as a
 * project's, as a window's job is: never from whatever the machine's settings hold.
 */
const Orbit = { root: '/projects/orbit', values: { macRepo: '~/development/orbit' } };
const asOrbit = <T>(work: () => T): T => inProject(Orbit, work);
const macScriptFor = (...args: Parameters<typeof macScript>) => asOrbit(() => macScript(...args));
const detachedRunnerFor = (...args: Parameters<typeof detachedRunner>) => asOrbit(() => detachedRunner(...args));
const detachedLaunchFor = (...args: Parameters<typeof detachedLaunch>) => asOrbit(() => detachedLaunch(...args));

describe('recipes', () => {
  it('are each an existing orb command', () => {
    expect(orbArgs('androidPhone')).toEqual(['build', 'phone']);
    expect(orbArgs('androidBoth')).toEqual(['build', 'both']);
    expect(orbArgs('androidDebug')).toEqual(['build', 'debug']);
    expect(orbArgs('iosSimulator')).toEqual(['ios', 'build', '--prebuild']);
    expect(orbArgs('iosSimulatorRelease')).toEqual(['ios', 'build', '--release', '--prebuild']);
    expect(orbArgs('iosSimulatorRelease', { skipPrebuild: true })).toEqual(['ios', 'build', '--release']);
    expect(orbArgs('iosPrebuild', { clean: true })).toEqual(['ios', 'prebuild', '--clean']);
    expect(orbArgs('iosWatch', { link: true })).toEqual(['ios', 'watch', '--build']);
    expect(orbArgs('syncMac', {}, '~/development/inkstat')).toEqual(['sync', 'mac:~/development/inkstat']);
    expect(() => orbArgs('syncMac')).toThrow();
    expect(orbArgs('iosRelease', { noUpload: true })).toEqual(['ios', 'release', '--no-upload']);
  });

  it('refuse a release without a real tag, since a guessed one publishes under a name nobody chose', () => {
    expect(() => orbArgs('androidRelease')).toThrow();
    expect(() => orbArgs('androidRelease', { tag: 'latest' })).toThrow();
    expect(() => orbArgs('androidRelease', { tag: 'v1.0.0; rm -rf ~' })).toThrow();
    expect(orbArgs('androidRelease', { tag: 'v1.0.0-alpha.3', phoneOnly: true })).toEqual(['release', 'v1.0.0-alpha.3', '--phone-only']);
  });

  it('build the watch\'s Play bundle on the Wear project, never the phone\'s', () => {
    expect(orbArgs('androidWearBundle', { bump: true, skipPrebuild: true })).toEqual(['build', 'bundle', 'watch', '--bump']);
    expect(Recipes.androidWearBundle.uses).toEqual(['wear']);
  });

  it('upload to Play only when asked, after the bundle is built and checked', () => {
    expect(orbArgs('androidBundle', { bump: true, upload: true })).toEqual(['build', 'bundle', '--bump', '--upload']);
    expect(orbArgs('androidWearBundle', { upload: true })).toEqual(['build', 'bundle', 'watch', '--upload']);
    expect(orbArgs('androidBundle', { bump: true })).not.toContain('--upload');
  });

  it('build the Play bundle, bumping versionCode only when asked', () => {
    expect(orbArgs('androidBundle')).toEqual(['build', 'bundle']);
    expect(orbArgs('androidBundle', { bump: true, skipPrebuild: true })).toEqual(['build', 'bundle', '--bump', '--skip-prebuild']);
  });

  it('ignore options a recipe does not offer', () => {
    expect(orbArgs('androidPhone', { clean: true, publishOnly: true })).toEqual(['build', 'phone']);
    expect(orbArgs('iosSimulator', { noUpload: true })).toEqual(['ios', 'build', '--prebuild']);
  });

  it('refuse contradictory options', () => {
    expect(() => orbArgs('androidRelease', { tag: 'v1.0.0', phoneOnly: true, watchOnly: true })).toThrow();
    expect(() => orbArgs('iosRelease', { noUpload: true, uploadOnly: true })).toThrow();
  });

  it('put Android on this PC and Xcode on the Mac', () => {
    for (const id of RecipeIds) {
      const recipe = Recipes[id];

      expect(recipe.machine).toBe(id.startsWith('ios') ? 'mac' : 'local');
    }

    expect(RecipeIds.filter((id) => Recipes[id].needsKeychain)).toEqual(['iosRelease']);
  });

  it('accept the tags orb release publishes', () => {
    expect(isTag('v1.0.0')).toBe(true);
    expect(isTag('v1.0.0-alpha.3')).toBe(true);
    expect(isTag('1.0.0')).toBe(false);
  });
});

describe('stopping Gradle daemons before a build', () => {
  // A daemon holding client/android breaks the prebuild that rewrites it (EBUSY).
  it('stops them before anything that builds in client/android', () => {
    for (const recipe of ['androidPhone', 'androidDebug', 'androidBundle', 'androidBoth', 'androidRelease'] as const) {
      expect(stopsGradleFirst(recipe, [])).toBe(true);
    }
  });

  it('leaves them for the Wear build and the Mac', () => {
    expect(stopsGradleFirst('androidWatch', [])).toBe(false);
    expect(stopsGradleFirst('androidWearBundle', [])).toBe(false);
    expect(stopsGradleFirst('iosRelease', [])).toBe(false);
  });

  it('leaves them while another Android build runs, which shares them', () => {
    expect(stopsGradleFirst('androidPhone', ['androidWatch'])).toBe(false);
    expect(stopsGradleFirst('androidBundle', ['androidWearBundle'])).toBe(false);
  });

  it('is not held back by a build on the Mac', () => {
    expect(stopsGradleFirst('androidBundle', ['iosRelease'])).toBe(true);
  });
});

describe('the Mac script', () => {
  it('reads the password from stdin and never names it', () => {
    const script = macScriptFor(['ios', 'release'], true, Files);

    expect(script).toContain('read -r ORB_PW');
    expect(script).toContain('security unlock-keychain');
    expect(script).toContain('unset ORB_PW');
    expect(script).not.toMatch(/unlock-keychain -p/);
    expect(script.indexOf('unset ORB_PW')).toBeLessThan(script.indexOf('exec orb'));
  });

  it('does not touch the keychain when nothing signs', () => {
    expect(macScriptFor(['ios', 'build'], false, Files)).not.toContain('keychain');
  });

  it("runs in this project's own checkout, and refuses a project that has none there", () => {
    expect(macScriptFor(['ios', 'build'], false, Files)).toContain('cd ~/development/orbit || exit 1');
    expect(detachedRunnerFor(['ios', 'release'], '/tmp/ios.log')).toContain('cd ~/development/orbit || exit 1');
    expect(() => inProject({ root: '/projects/other', values: {} }, () => macScript(['ios', 'build'], false, Files))).toThrow(/no checkout on the Mac/);
  });

  it('quotes every argument and records its pid for a cancel', () => {
    const script = macScriptFor(['ios', 'prebuild', '--clean'], false, Files);

    expect(script).toContain("exec orb 'ios' 'prebuild' '--clean'");
    expect(script).toContain('mkdir -p /tmp/fluxon/orbit/job-1 && echo $$ > /tmp/fluxon/orbit/job-1/pid');
  });
});

describe('build output', () => {
  it('finds the lines that matter, not every compiler flag named error', () => {
    expect(isProblem('/Users/x/Orbit/Foo.swift:12:4: error: cannot find X in scope')).toBe(true);
    expect(isProblem('** ARCHIVE FAILED **')).toBe(true);
    expect(isProblem('BUILD SUCCESSFUL in 4m 12s')).toBe(true);
    expect(isProblem('e: file:///app/Foo.kt:3:1 Unresolved reference')).toBe(true);
    expect(isProblem('    -Werror=return-type -fno-error-limit export CODE_SIGN_ALLOWED=NO')).toBe(false);
  });

  it('drops colour codes', () => {
    expect(stripAnsi('\u001b[32m✓\u001b[0m built')).toBe('✓ built');
  });
});

describe('nextTag', () => {
  it('bumps the prerelease number, which is how releases are named today', () => {
    expect(nextTag('v1.0.0-alpha.27')).toBe('v1.0.0-alpha.28');
    expect(nextTag('v1.0.0-alpha.9')).toBe('v1.0.0-alpha.10');
  });

  it('numbers a bare label, and bumps the patch of a final release', () => {
    expect(nextTag('v1.0.0-beta')).toBe('v1.0.0-beta.1');
    expect(nextTag('v1.2.3')).toBe('v1.2.4');
  });

  it('skips a tag that already exists', () => {
    expect(nextTag('v1.0.0-alpha.27', ['v1.0.0-alpha.28', 'v1.0.0-alpha.29'])).toBe('v1.0.0-alpha.30');
  });

  it('offers nothing for a tag it does not understand', () => {
    expect(nextTag('build-2026-09-28')).toBeUndefined();
  });

  it('always offers a tag orb release accepts', () => {
    for (const latest of ['v1.0.0-alpha.27', 'v1.0.0-beta', 'v1.2.3']) {
      expect(isTag(nextTag(latest) ?? '')).toBe(true);
    }
  });
});

describe('pruning the previous release', () => {
  it('is a step after orb release, never a flag passed to it', () => {
    expect(orbArgs('androidRelease', { tag: 'v1.0.0-alpha.28', pruneOld: true, previous: 'v1.0.0-alpha.27' })).toEqual([
      'release',
      'v1.0.0-alpha.28',
    ]);
  });

  it('refuses to delete the release it just made, or anything that is not a tag', async () => {
    const said: string[] = [];

    expect(await pruneRelease('v1.0.0-alpha.28', 'v1.0.0-alpha.28', (line) => said.push(line))).toBe(false);
    expect(await pruneRelease('v1.0.0-alpha.28', 'main; rm -rf ~', (line) => said.push(line))).toBe(false);
    expect(said).toHaveLength(2);
  });
});

describe('pushing the build number to main', () => {
  const script = readFileSync(new URL('../src/modules/builds/push-build-number.cjs', import.meta.url), 'utf8');

  it('is a step after the upload, never an orb flag', () => {
    expect(orbArgs('iosRelease', { pushBuildNumber: true })).toEqual(['ios', 'release']);
  });

  it('commits one number on top of origin/main and never forces', () => {
    expect(script).toContain("'worktree', 'add', '--quiet', '--detach', dir, 'origin/main'");
    expect(script).toContain("'push', '--quiet', 'origin', 'HEAD:main'");
    expect(script).not.toContain('--force-with-lease');
    // The one forced push is to Fluxon's own branch, where main takes only pull requests
    // (2026-12-15): a retry replaces it. Main itself is never forced.
    const forced = [...script.matchAll(/'push'[^)\n]*'(?:--force|-f)'[^)\n]*/g)].map((found) => found[0]);

    expect(forced).toHaveLength(1);
    expect(forced[0]).toContain("'origin', `HEAD:refs/heads/${branch}`");
    expect(script).toContain('uploaded <= onMain');
  });
});

describe('the TestFlight job, detached under script', () => {
  it('is the only recipe that runs detached, into /tmp/ios.log', () => {
    expect(RecipeIds.filter((id) => Recipes[id].log)).toEqual(['iosRelease']);
    expect(Recipes.iosRelease.log).toBe('/tmp/ios.log');
    expect(detachedFiles('/tmp/ios.log')).toEqual({ exit: '/tmp/ios.exit', runner: '/tmp/ios.run.sh' });
  });

  it('unlocks from stdin in the launching session, then starts script in its own group', () => {
    const launch = detachedLaunchFor('/tmp/ios.log', true, Files);

    expect(launch.indexOf('read -r ORB_PW')).toBeLessThan(launch.indexOf('nohup script -q /tmp/ios.log'));
    expect(launch).toContain('set -m');
    expect(launch).not.toMatch(/unlock-keychain -p/);
  });

  it('writes a runner that holds the command and its exit code, never the password', () => {
    const runner = detachedRunnerFor(['ios', 'release', '--no-upload'], '/tmp/ios.log');

    expect(runner).toContain("orb 'ios' 'release' '--no-upload'");
    expect(runner).toContain('echo $? > /tmp/ios.exit');
    expect(runner).not.toMatch(/ORB_PW|security/);
  });

  it('follows the log from its first line and ends the last line before the exit marker', () => {
    const follow = detachedFollow('/tmp/ios.log', Files);

    expect(follow).toContain('tail -n +1 -f /tmp/ios.log');
    expect(follow).toContain('echo; echo "FLUXON_EXIT=');
  });

  it("cleans what script writes: the ^D it echoes and the pty's carriage returns", () => {
    expect(stripAnsi('^D\b\bline one\r')).toBe('line one');
    expect(stripAnsi('\u0004\b\bline one')).toBe('line one');
  });
});

describe('which builds can run together', () => {
  it('lets a watch build run beside a phone build, which share no checkout', () => {
    expect(conflicts('androidWatch', 'androidPhone')).toBe(false);
    expect(conflicts('androidWatch', 'androidDebug')).toBe(false);
  });

  it('lets the Mac build while this PC builds Android', () => {
    expect(conflicts('iosSimulator', 'androidPhone')).toBe(false);
    expect(conflicts('iosRelease', 'androidRelease')).toBe(false);
  });

  it('keeps every phone build apart, since each regenerates client/android', () => {
    for (const a of ['androidPhone', 'androidDebug', 'androidBoth', 'androidRelease'] as const) {
      for (const b of ['androidPhone', 'androidDebug', 'androidBoth', 'androidRelease'] as const) {
        expect(conflicts(a, b)).toBe(true);
      }
    }
  });

  it('keeps a both-builds job apart from a watch build', () => {
    expect(conflicts('androidBoth', 'androidWatch')).toBe(true);
    expect(conflicts('androidRelease', 'androidWatch')).toBe(true);
  });

  it('runs one thing at a time in the Mac checkout, orb sync included', () => {
    const mac = RecipeIds.filter((id) => Recipes[id].machine === 'mac');

    for (const a of [...mac, 'syncMac'] as const) {
      for (const b of [...mac, 'syncMac'] as const) {
        expect(conflicts(a, b)).toBe(true);
      }
    }
  });

  it('gives every recipe at least one checkout, so none runs unguarded', () => {
    for (const id of RecipeIds) {
      expect(Recipes[id].uses.length).toBeGreaterThan(0);
    }
  });
});

describe('a job left running on the Mac by an earlier window', () => {
  it('is checked before anything else, in both kinds of Mac job', () => {
    for (const script of [macScriptFor(['ios', 'pods'], false, Files), detachedLaunchFor('/tmp/ios.log', true, Files)]) {
      const check = script.indexOf('kill -0');

      expect(check).toBeGreaterThan(-1);
      expect(script).toContain(`exit ${StillRunningCode}`);

      // Before the unlock reads stdin, before the pid file is overwritten, and before
      // the running job's log is truncated.
      for (const later of ['security unlock-keychain', 'echo $$ >', ': > /tmp/ios.log', 'mkdir -p']) {
        if (script.includes(later)) {
          expect(check).toBeLessThan(script.indexOf(later));
        }
      }
    }
  });

  it('counts only a live orb or script process, so a reused pid cannot block builds', () => {
    expect(macScriptFor(['ios', 'pods'], false, Files)).toContain('grep -qE "orb|script"');
  });
});

describe('a Mac job in a folder of its own', () => {
  it('lives under its project and its id, in characters every shell takes as they are', () => {
    expect(macJobFiles('Orbit', 'AB12-cd34')).toEqual({ projectDir: '/tmp/fluxon/orbit', dir: '/tmp/fluxon/orbit/ab12-cd34', pid: '/tmp/fluxon/orbit/ab12-cd34/pid' });
    expect(macSlug("Jason's App!")).toBe('jason-s-app');
    expect(macSlug('***')).toBe('project');
    expect(macJobLog(Files, '/tmp/ios.log')).toBe('/tmp/fluxon/orbit/job-1/ios.log');
  });

  it('checks only this project for a job left running, and the old shared pid file, without a glob', () => {
    const script = macScriptFor(['ios', 'pods'], false, Files);

    expect(script).toContain('find /tmp/fluxon/orbit -mindepth 2 -maxdepth 2 -name pid');
    expect(script).toContain('/tmp/fluxon-build.pid');
    expect(script).not.toMatch(/\/tmp\/fluxon\/orbit\/\*/);
  });

  it('keeps /tmp/ios.log pointing at the newest release', () => {
    const log = macJobLog(Files, '/tmp/ios.log');

    expect(detachedLaunchFor(log, true, Files)).toContain(`ln -sf ${log} /tmp/ios.log`);
    expect(detachedFollow(log, Files)).toContain('kill -0 $(cat /tmp/fluxon/orbit/job-1/pid)');
  });

  it('lets two projects build on the Mac at once, and keeps one project to one build there', () => {
    expect(conflicts('iosRelease', 'iosSimulator', false)).toBe(false);
    expect(conflicts('iosRelease', 'iosSimulator', true)).toBe(true);
    expect(conflicts('androidPhone', 'androidBundle', false)).toBe(false);
  });
});
