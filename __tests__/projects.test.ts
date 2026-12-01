import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inProject } from '../src/engine/projectScope.ts';
import { forgetProject, listProjects, MaxRecent, projectRecord, readProjects, recordOpened, sameFolder, scopeOf, updateProject } from '../src/engine/projects.ts';
import { repoRoot, repoSetting } from '../src/engine/repo.ts';
import { githubAccountSetting, macCheckout, macHost, macRepo, useSettingsFile, writeSettings } from '../src/engine/settings.ts';

let dir: string;

function project(name: string, yaml?: string): string {
  const root = join(dir, name);

  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'fluxon.yaml'), yaml ?? `fluxon: 1\nname: ${name}\napps: {}\n`);

  return root;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-projects-'));
  useSettingsFile(join(dir, 'config', 'settings.json'));
});

afterEach(() => {
  useSettingsFile(undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe('project records', () => {
  it('take over the one repository the settings named, with its Mac checkout and account', () => {
    const orbit = project('Orbit');

    writeSettings({ repo: orbit, macRepo: '~/src/orbit', githubAccount: 'tulde23', macHost: 'mac' });

    expect(readProjects()).toMatchObject([{ root: orbit, macRepo: '~/src/orbit', githubAccount: 'tulde23' }]);
    expect(listProjects()[0]).toMatchObject({ name: 'Orbit', available: true, hasProjectFile: true });
  });

  it('start empty when there was no repository', () => {
    expect(readProjects()).toEqual([]);
  });

  it('put the newest first, keep at most twenty, and match folders without case on Windows', () => {
    const a = project('a');
    const b = project('b');

    recordOpened(a);
    recordOpened(b);
    recordOpened(process.platform === 'win32' ? a.toUpperCase() : a);

    expect(listProjects().map((summary) => summary.name)).toEqual(['a', 'b']);

    for (let index = 0; index < MaxRecent + 5; index++) {
      recordOpened(join(dir, `extra-${index}`));
    }

    expect(readProjects()).toHaveLength(MaxRecent);
  });

  it('set and clear what a project sets for itself, and refuse what is not safe', () => {
    const orbit = project('Orbit');

    recordOpened(orbit);
    updateProject(orbit, { macRepo: '~/development/orbit', githubAccount: 'tulde23' });
    expect(projectRecord(orbit)).toMatchObject({ macRepo: '~/development/orbit', githubAccount: 'tulde23' });

    updateProject(orbit, { githubAccount: null });
    expect(projectRecord(orbit)?.githubAccount).toBeUndefined();
    expect(projectRecord(orbit)?.macRepo).toBe('~/development/orbit');

    expect(() => updateProject(orbit, { macRepo: '~/x; rm -rf ~' })).toThrow();
    forgetProject(orbit);
    expect(projectRecord(orbit)).toBeUndefined();
  });

  it('say when a folder has gone, and name one without a fluxon.yaml by its folder', () => {
    const gone = join(dir, 'gone');
    const legacy = join(dir, 'Legacy');
    const fresh = join(dir, 'fresh');

    mkdirSync(join(legacy, 'client'), { recursive: true });
    writeFileSync(join(legacy, 'client', 'app.json'), '{}');
    mkdirSync(join(fresh, 'lib'), { recursive: true });
    recordOpened(gone);
    recordOpened(legacy);
    recordOpened(fresh);

    // A folder never set up, or left half way through, still opens: into the setup steps.
    expect(listProjects().map(({ name, available, hasProjectFile }) => ({ name, available, hasProjectFile }))).toEqual([
      { name: 'fresh', available: true, hasProjectFile: false },
      { name: 'Legacy', available: true, hasProjectFile: false },
      { name: 'gone', available: false, hasProjectFile: false },
    ]);
  });
});

describe('a window\'s project scope', () => {
  it('answers settings for the project while its work runs, and for the machine outside it', async () => {
    const orbit = project('Orbit');
    const keylo = project('Keylo');

    writeSettings({ repo: orbit, githubAccount: 'tulde23' });

    const scope = scopeOf(updateProject(keylo, { macRepo: '~/src/keylo', githubAccount: 'jtully-svg' }));

    await inProject(scope, async () => {
      // Across an await, as a build's later steps are.
      await new Promise((resolve) => setTimeout(resolve, 5));

      expect(sameFolder(repoRoot(), keylo)).toBe(true);
      expect(repoSetting().source).toBe('project');
      expect(macRepo()).toBe('~/src/keylo');
      expect(githubAccountSetting().value).toBe('jtully-svg');
    });

    expect(sameFolder(repoRoot(), orbit)).toBe(true);
    expect(repoSetting().source).toBe('setting');
    expect(githubAccountSetting().value).toBe('tulde23');
  });

  it('falls back to the machine for anything the project leaves unset, but the Mac checkout, which is a project’s own', () => {
    const keylo = project('Keylo');

    writeSettings({ macHost: 'studio', macRepo: '~/development/default' });

    inProject(scopeOf(recordOpened(keylo)), () => {
      expect(macHost()).toBe('studio');
      expect(macCheckout()).toBeUndefined();
    });
  });
});

describe('Settings in a project window', () => {
  it('lists the app’s values apart from the project’s, and saves each where it belongs', async () => {
    const { resetProjectValue, saveProjectValue, saveValue, snapshot } = await import('../src/modules/settings/service.ts');
    const orbit = project('Orbit');

    writeSettings({ repo: orbit, macRepo: '~/development/default' });

    inProject(scopeOf(recordOpened(orbit)), () => {
      const saved = saveProjectValue('macRepo', '~/src/orbit');

      expect(saved.check.status).toBe('ok');
      expect(saved.snapshot.project?.settings.find((state) => state.key === 'macRepo')).toMatchObject({ value: '~/src/orbit', source: 'project', saved: '~/src/orbit' });
      expect(saved.snapshot.settings.find((state) => state.key === 'macRepo')).toMatchObject({ value: '~/development/default', source: 'setting' });

      // The app's save goes to the settings file, and the project keeps its own.
      saveValue('macRepo', '~/development/other');
      expect(snapshot().project?.settings.find((state) => state.key === 'macRepo')?.value).toBe('~/src/orbit');

      const reset = resetProjectValue('macRepo');

      expect(reset.project?.settings.find((state) => state.key === 'macRepo')).toMatchObject({ value: '~/development/other', source: 'setting' });
      expect(reset.project?.settings.find((state) => state.key === 'macRepo')?.saved).toBeUndefined();
      expect(() => saveProjectValue('androidSdk', 'C:/sdk')).toThrow();
    });

    expect(() => saveProjectValue('macRepo', '~/x')).toThrow();
  });
});
