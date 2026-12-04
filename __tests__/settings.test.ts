import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orbArgs } from '../src/modules/builds/recipes.ts';
import { macJobFiles, macScript } from '../src/modules/builds/service.ts';
import { macCheckout, requireMacCheckout } from '../src/engine/projects.ts';
import { inProject } from '../src/engine/projectScope.ts';
import { judge, saveValue, snapshot } from '../src/modules/settings/service.ts';
import { repoRoot, repoSetting } from '../src/engine/repo.ts';
import { localAdb, sdkSetting } from '../src/engine/sdk.ts';
import {
  clearSetting,
  macHost,
  macHostSetting,
  readSettings,
  saveSetting,
  useSettingsFile,
  writeSettings,
} from '../src/engine/settings.ts';
import { isSafeHost, isSafeMacPath } from '../src/shared/settings.ts';

const Env = ['FLUXON_MAC_HOST', 'ORB_INSIGHTS_MAC_HOST', 'ANDROID_HOME', 'ANDROID_SDK_ROOT'] as const;
const exe = process.platform === 'win32' ? '.exe' : '';

let dir: string;
let file: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-settings-'));
  file = join(dir, 'config', 'settings.json');
  useSettingsFile(file);
  savedEnv = Object.fromEntries(Env.map((name) => [name, process.env[name]]));

  for (const name of Env) {
    delete process.env[name];
  }
});

afterEach(() => {
  useSettingsFile(undefined);

  for (const name of Env) {
    if (savedEnv[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = savedEnv[name];
    }
  }

  rmSync(dir, { recursive: true, force: true });
});

/** A folder that passes for the repository: it holds client/app.json. */
function fakeRepo(name: string): string {
  const root = join(dir, name);

  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'client', 'app.json'), '{}');

  return root;
}

/** A folder that passes for an Android SDK: it holds platform-tools/adb. */
function fakeSdk(name: string): string {
  const root = join(dir, name);

  mkdirSync(join(root, 'platform-tools'), { recursive: true });
  writeFileSync(join(root, 'platform-tools', `adb${exe}`), '');

  return root;
}

describe('the settings file', () => {
  it('reads as no settings when missing, and the defaults apply', () => {
    expect(readSettings()).toEqual({});
    expect(macHostSetting()).toEqual({ key: 'macHost', value: 'mac', source: 'default' });
    // No Mac checkout by default: only a project names one.
    expect(macCheckout()).toBeUndefined();
  });

  it('reads as no settings when malformed, and never throws', () => {
    mkdirSync(join(dir, 'config'));

    for (const junk of ['{ not json', '[]', 'null', '"mac"']) {
      writeFileSync(file, junk);
      expect(readSettings()).toEqual({});
      expect(macHost()).toBe('mac');
    }
  });

  it('keeps only known keys holding non-empty strings', () => {
    mkdirSync(join(dir, 'config'));
    writeFileSync(file, JSON.stringify({ macHost: ' studio ', macRepo: 7, repo: '', other: 'x' }));

    expect(readSettings()).toEqual({ macHost: 'studio' });
  });

  it('round-trips a save through a temp file and a rename, leaving no temp file behind', () => {
    saveSetting('macHost', 'studio');
    saveSetting('githubAccount', 'tulde23');

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ macHost: 'studio', githubAccount: 'tulde23' });
    expect(readdirSync(join(dir, 'config'))).toEqual(['settings.json']);
    expect(readSettings()).toEqual({ macHost: 'studio', githubAccount: 'tulde23' });

    clearSetting('macHost');
    expect(readSettings()).toEqual({ githubAccount: 'tulde23' });
  });

  it('is read again after another process writes it, with no restart', () => {
    saveSetting('macHost', 'studio');
    expect(macHost()).toBe('studio');

    // What `fluxon settings set` does while the window is open: the same file, rewritten.
    writeFileSync(file, JSON.stringify({ macHost: 'studio-two-longer' }));
    expect(macHost()).toBe('studio-two-longer');
  });
});

describe('precedence: environment, then saved setting, then default', () => {
  it('takes each in turn, and shows a saved value the environment overrides', () => {
    expect(macHostSetting().source).toBe('default');

    writeSettings({ macHost: 'studio' });
    expect(macHostSetting()).toEqual({ key: 'macHost', value: 'studio', source: 'setting', saved: 'studio', savedStatus: 'inEffect' });

    process.env['FLUXON_MAC_HOST'] = 'laptop';
    expect(macHostSetting()).toEqual({
      key: 'macHost',
      value: 'laptop',
      source: 'env',
      envName: 'FLUXON_MAC_HOST',
      saved: 'studio',
      savedStatus: 'overridden',
    });
    expect(macHost()).toBe('laptop');
  });

  it('passes over an unsafe variable rather than putting it on a command line, and says so', () => {
    writeSettings({ macHost: 'studio' });
    process.env['FLUXON_MAC_HOST'] = '-oProxyCommand=calc';

    const state = macHostSetting();

    expect(state.value).toBe('studio');
    expect(state.source).toBe('setting');
    expect(state.ignoredEnv).toBe('FLUXON_MAC_HOST');
  });

  it('falls back to the default when the saved value is no longer usable', () => {
    mkdirSync(join(dir, 'config'));
    writeFileSync(file, JSON.stringify({ macHost: '-oProxyCommand=calc' }));

    expect(macHost()).toBe('mac');
    expect(snapshot().settings.find((state) => state.key === 'macHost')?.savedStatus).toBe('invalid');
  });

  it('applies to the repository folder, and the walk-up is the default', () => {
    // Outside the Orbit repository since Fluxon left it (2026-11-24), the walk-up finds
    // nothing and the default is null; inside one, it is that repository.
    const walked = repoSetting().value;
    const saved = fakeRepo('elsewhere');

    writeSettings({ repo: saved });
    expect(repoSetting()).toMatchObject({ value: saved, source: 'setting' });
    expect(repoRoot()).toBe(saved);

    // Deleted after saving: the walk-up applies again, and the page says why.
    rmSync(saved, { recursive: true });
    expect(repoSetting()).toMatchObject({ value: walked, source: 'default', savedStatus: 'invalid' });
  });

  it('applies to the Android SDK, with ANDROID_HOME ahead of the saved folder', () => {
    const saved = fakeSdk('saved-sdk');
    const env = fakeSdk('env-sdk');

    writeSettings({ androidSdk: saved });
    expect(sdkSetting()).toMatchObject({ value: saved, source: 'setting' });
    expect(localAdb()).toBe(join(saved, 'platform-tools', `adb${exe}`));

    process.env['ANDROID_HOME'] = env;
    expect(sdkSetting()).toMatchObject({ value: env, source: 'env', envName: 'ANDROID_HOME', savedStatus: 'overridden' });
    expect(localAdb()).toBe(join(env, 'platform-tools', `adb${exe}`));
  });
});

describe('judging a value', () => {
  it('accepts a host or alias and refuses anything ssh could read as an option', () => {
    for (const ok of ['mac', 'studio.local', 'me@studio', 'mac-mini_2']) {
      expect(isSafeHost(ok)).toBe(true);
    }

    for (const bad of ['', '-oProxyCommand=calc', '-v', 'mac;reboot', 'mac host', '$(id)', 'a'.repeat(121)]) {
      expect(isSafeHost(bad)).toBe(false);
    }
  });

  it('accepts a Mac path only when nothing in it needs quoting', () => {
    for (const ok of ['~/development/orbit', '/Users/me/src/orbit', '~/src/orbit-2.0']) {
      expect(isSafeMacPath(ok)).toBe(true);
    }

    for (const bad of ['', '~', 'development/orbit', '~/my orbit', '~/x;reboot', '~/$(id)', "~/it's", '~/a/../b', '~user/orbit']) {
      expect(isSafeMacPath(bad)).toBe(false);
    }
  });

  it('judges each kind', () => {
    const repo = fakeRepo('repo');
    const sdk = fakeSdk('sdk');

    expect(judge('repo', repo)).toEqual({ key: 'repo', status: 'ok', value: repo });
    expect(judge('repo', sdk).status).toBe('notFound');
    expect(judge('repo', 'relative/folder').status).toBe('notAbsolute');
    expect(judge('repo', '   ').status).toBe('empty');
    expect(judge('androidSdk', sdk).status).toBe('ok');
    expect(judge('androidSdk', repo).status).toBe('notFound');
    expect(judge('macHost', 'studio').status).toBe('ok');
    expect(judge('macHost', '-oProxyCommand=calc').status).toBe('unsafe');
    expect(judge('macRepo', '~/src/orbit/')).toEqual({ key: 'macRepo', status: 'ok', value: '~/src/orbit' });
    expect(judge('macRepo', '~/src orbit').status).toBe('unsafe');
  });

  it('saves only what it judges ok', () => {
    const notRepo = join(dir, 'empty');

    mkdirSync(notRepo);
    expect(saveValue('repo', notRepo).check.status).toBe('notFound');
    expect(readSettings()).toEqual({});

    expect(saveValue('macHost', 'studio').check.status).toBe('ok');
    expect(readSettings()).toEqual({ macHost: 'studio' });

    // The Mac checkout is no app's: it is refused here, and lists only per project.
    expect(() => saveValue('macRepo', '~/src/orbit/')).toThrow(/settings project set macRepo/);
    expect(readSettings()).toEqual({ macHost: 'studio' });
    expect(snapshot().settings.map((state) => state.key)).toEqual(['repo', 'androidSdk', 'macHost', 'githubAccount']);
  });
});

describe('the Mac checkout', () => {
  it("is the project's own, which the builds read", () => {
    const orbit = join(dir, 'orbit');

    inProject({ root: orbit, values: { repo: orbit, macRepo: '~/src/orbit' } }, () => {
      expect(macScript(['ios', 'build'], false, macJobFiles('Orbit', 'job-1'))).toContain('cd ~/src/orbit || exit 1');
      expect(orbArgs('syncMac', {}, requireMacCheckout())).toEqual(['sync', 'mac:~/src/orbit']);
    });
  });

  it('has no default, so a project without one never builds from another folder', () => {
    const keylo = join(dir, 'keylo');

    inProject({ root: keylo, values: { repo: keylo } }, () => {
      expect(() => macScript(['ios', 'build'], false, macJobFiles('Keylo', 'job-1'))).toThrow(/settings project set macRepo/);
      expect(() => orbArgs('syncMac')).toThrow();
    });
  });

  it('is written down once, in shared/settings.ts', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const files = (readdirSync(src, { recursive: true }) as string[])
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .map((name) => join(src, name));
    const holding = files.filter((path) => readFileSync(path, 'utf8').includes('development/orbit'));

    expect(holding.map((path) => relative(src, path).replace(/\\/g, '/'))).toEqual(['shared/settings.ts']);

    // The two constants it replaced are gone.
    for (const path of files) {
      expect(readFileSync(path, 'utf8')).not.toMatch(/export const (MacRepo|MacRepoPath)\b/);
    }
  });
});

describe('the rename from orb-insights', () => {
  const ConfigVar = process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME';
  let savedConfig: string | undefined;

  beforeEach(() => {
    if (process.platform === 'darwin') {
      return;
    }

    savedConfig = process.env[ConfigVar];
    process.env[ConfigVar] = join(dir, 'base');
    useSettingsFile(undefined);
  });

  afterEach(() => {
    if (savedConfig === undefined) {
      delete process.env[ConfigVar];
    } else {
      process.env[ConfigVar] = savedConfig;
    }
  });

  // macOS keeps settings under the home folder, which no variable moves.
  it.skipIf(process.platform === 'darwin')('copies Orb Studio’s settings across once, and leaves the old file', () => {
    const legacy = join(dir, 'base', 'orb-insights', 'settings.json');

    mkdirSync(join(dir, 'base', 'orb-insights'), { recursive: true });
    writeFileSync(legacy, JSON.stringify({ macHost: 'studio' }));

    expect(readSettings()).toEqual({ macHost: 'studio' });
    expect(readFileSync(join(dir, 'base', 'fluxon', 'settings.json'), 'utf8')).toContain('studio');
    expect(readFileSync(legacy, 'utf8')).toContain('studio');

    // Fluxon's own file wins from then on; the old one is never read again.
    writeFileSync(legacy, JSON.stringify({ macHost: 'other' }));
    expect(readSettings()).toEqual({ macHost: 'studio' });
  });

  it.skipIf(process.platform === 'darwin')('starts empty when there was no Orb Studio', () => {
    expect(readSettings()).toEqual({});
  });

  it('still honours the old environment variable, after the new one', () => {
    useSettingsFile(file);
    process.env['ORB_INSIGHTS_MAC_HOST'] = 'old';
    expect(macHost()).toBe('old');

    process.env['FLUXON_MAC_HOST'] = 'new';
    expect(macHost()).toBe('new');
  });
});
