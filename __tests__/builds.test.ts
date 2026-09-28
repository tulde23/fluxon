import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isProblem, isTag, nextTag, orbArgs, RecipeIds, Recipes, stripAnsi } from '../src/modules/builds/recipes.ts';
import { macScript, pruneRelease } from '../src/modules/builds/service.ts';

describe('recipes', () => {
  it('are each an existing orb command', () => {
    expect(orbArgs('androidPhone')).toEqual(['build', 'phone']);
    expect(orbArgs('androidBoth')).toEqual(['build', 'both']);
    expect(orbArgs('iosSimulator')).toEqual(['ios', 'build']);
    expect(orbArgs('iosSimulatorRelease')).toEqual(['ios', 'build', '--release']);
    expect(orbArgs('iosPrebuild', { clean: true })).toEqual(['ios', 'prebuild', '--clean']);
    expect(orbArgs('iosWatch', { link: true })).toEqual(['ios', 'watch', '--build']);
    expect(orbArgs('syncMac')).toEqual(['sync', 'mac:~/development/orbit']);
    expect(orbArgs('iosRelease', { noUpload: true })).toEqual(['ios', 'release', '--no-upload']);
  });

  it('refuse a release without a real tag, since a guessed one publishes under a name nobody chose', () => {
    expect(() => orbArgs('androidRelease')).toThrow();
    expect(() => orbArgs('androidRelease', { tag: 'latest' })).toThrow();
    expect(() => orbArgs('androidRelease', { tag: 'v1.0.0; rm -rf ~' })).toThrow();
    expect(orbArgs('androidRelease', { tag: 'v1.0.0-alpha.3', phoneOnly: true })).toEqual(['release', 'v1.0.0-alpha.3', '--phone-only']);
  });

  it('ignore options a recipe does not offer', () => {
    expect(orbArgs('androidPhone', { clean: true, publishOnly: true })).toEqual(['build', 'phone']);
    expect(orbArgs('iosSimulator', { noUpload: true })).toEqual(['ios', 'build']);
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

describe('the Mac script', () => {
  it('reads the password from stdin and never names it', () => {
    const script = macScript(['ios', 'release'], true);

    expect(script).toContain('read -r ORB_PW');
    expect(script).toContain('security unlock-keychain');
    expect(script).toContain('unset ORB_PW');
    expect(script).not.toMatch(/unlock-keychain -p/);
    expect(script.indexOf('unset ORB_PW')).toBeLessThan(script.indexOf('exec orb'));
  });

  it('does not touch the keychain when nothing signs', () => {
    expect(macScript(['ios', 'build'], false)).not.toContain('keychain');
  });

  it('quotes every argument and records its pid for a cancel', () => {
    const script = macScript(['ios', 'prebuild', '--clean'], false);

    expect(script).toContain("exec orb 'ios' 'prebuild' '--clean'");
    expect(script).toContain('echo $$ > /tmp/orb-insights-build.pid');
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

describe('pushing the build number to master', () => {
  const script = readFileSync(new URL('../src/modules/builds/push-build-number.cjs', import.meta.url), 'utf8');

  it('is a step after the upload, never an orb flag', () => {
    expect(orbArgs('iosRelease', { pushBuildNumber: true })).toEqual(['ios', 'release']);
  });

  it('commits one number on top of origin/master and never forces', () => {
    expect(script).toContain("'worktree', 'add', '--quiet', '--detach', dir, 'origin/master'");
    expect(script).toContain("'push', '--quiet', 'origin', 'HEAD:master'");
    expect(script).not.toContain('--force-with-lease');
    expect(script).not.toMatch(/'push'[^)]*'(?:--force|-f)'/);
    expect(script).toContain('uploaded <= onMaster');
  });
});
