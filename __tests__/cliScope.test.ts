import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectScopeAt, takeProjectFlag } from '../src/cliScope.ts';
import { macCheckout, projectRecord, projectsFile, requireMacCheckout } from '../src/engine/projects.ts';
import { inProject } from '../src/engine/projectScope.ts';
import { announceUnscoped, repoRoot } from '../src/engine/repo.ts';
import { useSettingsFile, writeSettings } from '../src/engine/settings.ts';
import { androidBuilds } from '../src/modules/devices/app.ts';
import { projectApps } from '../src/modules/devices/projectApps.ts';
import { settingsCli } from '../src/modules/settings/cli.ts';

/*
 * The CLI works on the project it runs in (src/cliScope.ts, 2026-12-04). Before, it had
 * no scope: run from Keylo's folder, `fluxon install` put Orbit's release APK on an
 * emulator, because the repository and Mac checkout were the settings file's.
 */

let dir: string;

const yaml = (name: string, id: string) =>
  ['fluxon: 1', `name: ${name}`, 'apps:', `  ${name.toLowerCase()}:`, '    framework: expo', '    root: .', `    android: { id: ${id} }`, ''].join('\n');

function project(name: string, id: string): string {
  const root = join(dir, name);

  mkdirSync(join(root, 'android'), { recursive: true });
  writeFileSync(join(root, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'), '');
  writeFileSync(join(root, 'app.json'), '{}');
  writeFileSync(join(root, 'fluxon.yaml'), yaml(name, id));

  return root;
}

/** An APK in the app's Gradle output folder, with Gradle's metadata naming `applicationId`. */
function apk(root: string, applicationId: string): void {
  const out = projectApps().apps[0]?.android?.outputs[0] as string;
  const folder = join(root, out, 'apk', 'release');

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'app-release.apk'), 'apk');
  writeFileSync(join(folder, 'output-metadata.json'), JSON.stringify({ applicationId, elements: [{ outputFile: 'app-release.apk', versionCode: 3 }] }));
}

let orbit: string;
let keylo: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-cli-scope-'));
  useSettingsFile(join(dir, 'settings.json'));
  orbit = project('Orbit', 'app.stayorbit');
  keylo = project('Keylo', 'com.keylo.app');

  // The settings file names Orbit, with the app-wide Mac checkout an older Fluxon saved:
  // the first read of the projects moves it into Orbit's record.
  writeSettings({ repo: orbit, macRepo: '~/development/orbit' });
});

afterEach(() => {
  announceUnscoped(undefined);
  useSettingsFile(undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe('--project', () => {
  it('is taken out of the arguments wherever it is', () => {
    expect(takeProjectFlag(['install', '--project', 'D:/x', 'id'])).toEqual({ args: ['install', 'id'], folder: 'D:/x' });
    expect(takeProjectFlag(['devices', '--json'])).toEqual({ args: ['devices', '--json'] });
    expect(takeProjectFlag(['install', 'id', '--project'])).toEqual({ args: ['install', 'id'], missing: true });
    expect(takeProjectFlag(['install', '--project', '--json'])).toMatchObject({ missing: true });
  });
});

describe('the project a command runs in', () => {
  it('is the folder holding fluxon.yaml, from it or any folder below', () => {
    expect(projectScopeAt(keylo)?.root).toBe(keylo);

    mkdirSync(join(keylo, 'android', 'app'), { recursive: true });
    expect(projectScopeAt(join(keylo, 'android', 'app'))?.root).toBe(keylo);
  });

  it('is none outside every project', () => {
    mkdirSync(join(dir, 'elsewhere', '.git'), { recursive: true });

    expect(projectScopeAt(join(dir, 'elsewhere'))).toBeUndefined();
  });

  it('is the repository, never the settings file\'s', () => {
    expect(inProject(projectScopeAt(keylo), () => repoRoot())).toBe(keylo);
    expect(repoRoot()).toBe(orbit);
  });

  it('has no Mac checkout until it sets one, never the last project\'s', () => {
    inProject(projectScopeAt(keylo), () => {
      expect(macCheckout()).toBeUndefined();
      expect(() => requireMacCheckout()).toThrow(/settings project set macRepo/);
    });

    // The app's repository keeps the checkout it had, now in its own record.
    expect(inProject(projectScopeAt(orbit), () => macCheckout())).toBe('~/development/orbit');
  });

  it('takes its own Mac checkout from `settings project set`, into its record', async () => {
    const command = settingsCli.find((candidate) => candidate.name === 'settings');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      expect(await inProject(projectScopeAt(keylo), () => command?.run(['project', 'set', 'macRepo', '~/development/keylo'], false))).toBe(0);
    } finally {
      log.mockRestore();
    }

    expect(inProject(projectScopeAt(keylo), () => macCheckout())).toBe('~/development/keylo');
    expect(JSON.parse(readFileSync(projectsFile(), 'utf8')).projects).toContainEqual(expect.objectContaining({ root: keylo, macRepo: '~/development/keylo' }));

    // Orbit's is untouched, and the settings file holds none: it is no app's.
    expect(projectRecord(orbit)?.macRepo).toBe('~/development/orbit');
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).macRepo).toBeUndefined();
  });

  it('refuses the Mac checkout at app level, and says how to set it for the project', async () => {
    const command = settingsCli.find((candidate) => candidate.name === 'settings');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      expect(await command?.run(['set', 'macRepo', '~/development/other'], false)).toBe(1);
      expect(error).toHaveBeenLastCalledWith(expect.stringContaining('fluxon settings project set macRepo <path>'));
      expect(await command?.run(['unset', 'macRepo'], false)).toBe(1);

      // Listed at app level without it; in a project, as the project's own.
      expect(await command?.run([], true)).toBe(0);
      const listed = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { settings: { key: string }[] };

      expect(listed.settings.map((state) => state.key)).not.toContain('macRepo');
      expect(await inProject(projectScopeAt(orbit), () => command?.run([], true))).toBe(0);
      const scoped = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { project: { settings: { key: string; value: string | null }[] } };

      expect(scoped.project.settings).toContainEqual(expect.objectContaining({ key: 'macRepo', value: '~/development/orbit' }));
    } finally {
      error.mockRestore();
      log.mockRestore();
    }

    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toContain('development/other');
  });

  it('refuses `settings project` outside a project, and keys a project doesn\'t set', async () => {
    const command = settingsCli.find((candidate) => candidate.name === 'settings');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      expect(await command?.run(['project', 'set', 'macRepo', '~/x'], false)).toBe(1);
      expect(await inProject(projectScopeAt(keylo), () => command?.run(['project', 'set', 'androidSdk', 'D:/sdk'], false))).toBe(1);
      expect(await inProject(projectScopeAt(keylo), () => command?.run(['project', 'set', 'macRepo'], false))).toBe(2);
    } finally {
      error.mockRestore();
    }
  });

  it('says once which project an unscoped command falls back to, and never inside one', () => {
    const told: string[] = [];

    announceUnscoped((root) => told.push(root));
    inProject(projectScopeAt(keylo), () => repoRoot());
    expect(told).toEqual([]);

    repoRoot();
    repoRoot();
    expect(told).toEqual([orbit]);
  });
});

describe('builds offered for a device', () => {
  it('are the project\'s own, by the applicationId Gradle wrote', () => {
    inProject(projectScopeAt(keylo), () => {
      apk(keylo, 'com.keylo.app');
      expect(androidBuilds().map((build) => build.file.replace(/\\/g, '/'))).toEqual([expect.stringMatching(/app-release\.apk$/)]);

      // The same folder holding another app's APK: never offered as this one's.
      apk(keylo, 'app.stayorbit');
      expect(androidBuilds()).toEqual([]);

      // A suffix of the app's own id is its own (a debug build's `.debug`).
      apk(keylo, 'com.keylo.app.debug');
      expect(androidBuilds()).toHaveLength(1);
    });
  });

  it('come from the project the command runs in, not the settings file\'s', () => {
    inProject(projectScopeAt(orbit), () => apk(orbit, 'app.stayorbit'));

    expect(inProject(projectScopeAt(keylo), () => androidBuilds())).toEqual([]);
    expect(inProject(projectScopeAt(orbit), () => androidBuilds())).toHaveLength(1);
  });
});
