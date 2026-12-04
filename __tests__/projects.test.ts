import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { inProject } from '../src/engine/projectScope.ts';
import { forgetProject, listProjects, macCheckout, MaxRecent, projectRecord, projectsFile, readProjects, recordOpened, sameFolder, scopeOf, setPinned, updateProject } from '../src/engine/projects.ts';
import { repoRoot, repoSetting } from '../src/engine/repo.ts';
import { githubAccountSetting, macHost, readSettings, useSettingsFile, writeSettings } from '../src/engine/settings.ts';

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

    // The Mac checkout is the record's now, and the settings file no longer holds one.
    expect(readSettings()).toEqual({ repo: orbit, githubAccount: 'tulde23', macHost: 'mac' });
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

  it('keep a pinned project however many are opened after it, and unpin it back onto Recent', () => {
    const kept = project('kept');
    let now = Date.parse('2026-12-03T09:00:00Z');

    // A millisecond apart each, so which is oldest never depends on how fast this runs.
    vi.useFakeTimers({ toFake: ['Date'] });
    const opened = (root: string) => {
      vi.setSystemTime((now += 1));
      recordOpened(root);
    };

    onTestFinished(() => {
      vi.useRealTimers();
    });

    opened(kept);
    expect(setPinned(kept, true).pinned).toBe(true);
    // Opening it again, or setting its Mac checkout, keeps it pinned.
    opened(kept);
    updateProject(kept, { githubAccount: 'tulde23' });

    for (let index = 0; index < MaxRecent + 5; index++) {
      opened(join(dir, `extra-${index}`));
    }

    // Every pinned one, and the newest twenty that aren't.
    expect(readProjects()).toHaveLength(MaxRecent + 1);
    expect(projectRecord(kept)).toMatchObject({ pinned: true, githubAccount: 'tulde23' });

    // Unpinned, it is the oldest of twenty-one, so the next one opened takes its place.
    expect(setPinned(kept, false).pinned).toBeUndefined();
    opened(join(dir, 'one-more'));
    expect(projectRecord(kept)).toBeUndefined();
  });

  it('pin only a project already on the list', () => {
    expect(() => setPinned(project('never-opened'), true)).toThrow(/Not a project on the list/);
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
      expect(macCheckout()).toBe('~/src/keylo');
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
    const { resetProjectValue, saveProjectValue, saveValue } = await import('../src/modules/settings/service.ts');
    const orbit = project('Orbit');

    writeSettings({ repo: orbit, githubAccount: 'tulde23' });

    inProject(scopeOf(recordOpened(orbit)), () => {
      const saved = saveProjectValue('macRepo', '~/src/orbit');

      expect(saved.check.status).toBe('ok');
      expect(saved.snapshot.project?.settings.find((state) => state.key === 'macRepo')).toMatchObject({ value: '~/src/orbit', source: 'project', saved: '~/src/orbit' });
      // The app has no Mac checkout to list, and can't save one.
      expect(saved.snapshot.settings.find((state) => state.key === 'macRepo')).toBeUndefined();
      expect(() => saveValue('macRepo', '~/development/other')).toThrow();

      // The app's GitHub account is what a project without its own uses.
      const account = saveProjectValue('githubAccount', 'jtully-svg');

      expect(account.snapshot.project?.settings.find((state) => state.key === 'githubAccount')).toMatchObject({ value: 'jtully-svg', source: 'project' });
      expect(resetProjectValue('githubAccount').project?.settings.find((state) => state.key === 'githubAccount')).toMatchObject({ value: 'tulde23', source: 'setting' });

      // Cleared, the project has no Mac checkout: there is no app value to fall back to.
      const reset = resetProjectValue('macRepo');

      expect(reset.project?.settings.find((state) => state.key === 'macRepo')).toMatchObject({ value: null, source: 'default' });
      expect(reset.project?.settings.find((state) => state.key === 'macRepo')?.saved).toBeUndefined();
      expect(() => saveProjectValue('androidSdk', 'C:/sdk')).toThrow();
    });

    expect(() => saveProjectValue('macRepo', '~/x')).toThrow();
  });
});

/*
 * The Mac checkout became only a project's own (2026-12-04). A settings file from before
 * held an app-wide one (or relied on its default, ~/development/orbit), which the settings
 * file's repository used: the first read moves it into that repository's record, once.
 */
describe('moving the app-wide Mac checkout into its project', () => {
  /** projects.json as a Fluxon from before the move wrote it: records, and no marker. */
  function olderProjects(records: readonly object[]): void {
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(projectsFile(), JSON.stringify({ projects: records }));
  }

  const onDisk = () => JSON.parse(readFileSync(projectsFile(), 'utf8')) as { macCheckoutMoved?: boolean; projects: { root: string; macRepo?: string }[] };

  it('gives the settings file\'s repository the app-wide checkout, and takes it out of the settings file', () => {
    const orbit = project('Orbit');
    const keylo = project('Keylo');

    olderProjects([
      { root: orbit, githubAccount: 'tulde23', lastOpened: '2026-12-01T00:00:00.000Z', pinned: true },
      { root: keylo, lastOpened: '2026-12-02T00:00:00.000Z' },
    ]);
    writeSettings({ repo: orbit, macHost: 'nomac.invalid', macRepo: '~/src/orbit' });

    expect(projectRecord(orbit)).toEqual({ root: orbit, macRepo: '~/src/orbit', githubAccount: 'tulde23', lastOpened: '2026-12-01T00:00:00.000Z', pinned: true });
    expect(projectRecord(keylo)?.macRepo).toBeUndefined();
    expect(onDisk().macCheckoutMoved).toBe(true);
    expect(readSettings()).toEqual({ repo: orbit, macHost: 'nomac.invalid' });
    inProject(scopeOf(projectRecord(orbit)!), () => expect(macCheckout()).toBe('~/src/orbit'));
    inProject(scopeOf(projectRecord(keylo)!), () => expect(macCheckout()).toBeUndefined());
  });

  it('gives it the old default when no app-wide checkout was saved, since that is what it used', () => {
    const orbit = project('Orbit');

    olderProjects([{ root: orbit, lastOpened: '2026-12-01T00:00:00.000Z' }]);
    writeSettings({ repo: orbit });

    expect(projectRecord(orbit)?.macRepo).toBe('~/development/orbit');
  });

  it('gives it the old default in place of an app-wide checkout that was never usable', () => {
    const orbit = project('Orbit');

    olderProjects([{ root: orbit, lastOpened: '2026-12-01T00:00:00.000Z' }]);
    writeSettings({ repo: orbit, macRepo: '~/my orbit; rm -rf ~' });

    expect(projectRecord(orbit)?.macRepo).toBe('~/development/orbit');
    expect(readSettings().macRepo).toBeUndefined();
  });

  it('leaves a project that already names its own checkout as it is', () => {
    const orbit = project('Orbit');

    olderProjects([{ root: orbit, macRepo: '~/src/mine', lastOpened: '2026-12-01T00:00:00.000Z' }]);
    writeSettings({ repo: orbit, macRepo: '~/src/orbit' });

    expect(projectRecord(orbit)?.macRepo).toBe('~/src/mine');
    expect(readSettings().macRepo).toBeUndefined();
  });

  it('happens once: a checkout cleared from the project afterwards stays cleared', () => {
    const orbit = project('Orbit');

    olderProjects([{ root: orbit, lastOpened: '2026-12-01T00:00:00.000Z' }]);
    writeSettings({ repo: orbit });
    expect(projectRecord(orbit)?.macRepo).toBe('~/development/orbit');

    updateProject(orbit, { macRepo: null });

    expect(readProjects()).toEqual([{ root: orbit, lastOpened: '2026-12-01T00:00:00.000Z' }]);
    expect(projectRecord(orbit)?.macRepo).toBeUndefined();
    expect(onDisk().macCheckoutMoved).toBe(true);
  });

  it('drops an app-wide checkout written back after the move without giving it to anyone', () => {
    const orbit = project('Orbit');

    olderProjects([{ root: orbit, lastOpened: '2026-12-01T00:00:00.000Z' }]);
    writeSettings({ repo: orbit });
    readProjects();
    updateProject(orbit, { macRepo: null });

    // As an older Fluxon, still installed somewhere, would save it.
    writeSettings({ repo: orbit, macRepo: '~/src/elsewhere' });

    expect(projectRecord(orbit)?.macRepo).toBeUndefined();
    expect(readSettings().macRepo).toBeUndefined();
  });

  it('puts the repository back on the list, at the bottom, when it had been taken off', () => {
    const orbit = project('Orbit');
    const keylo = project('Keylo');

    olderProjects([{ root: keylo, lastOpened: '2026-12-02T00:00:00.000Z' }]);
    writeSettings({ repo: orbit, macRepo: '~/src/orbit' });

    expect(readProjects()).toEqual([
      { root: keylo, lastOpened: '2026-12-02T00:00:00.000Z' },
      { root: orbit, macRepo: '~/src/orbit', lastOpened: new Date(0).toISOString() },
    ]);
    expect(listProjects().map((summary) => summary.name)).toEqual(['Keylo', 'Orbit']);
  });

  it('takes an app-wide checkout with no repository to give it to out of the settings file', () => {
    const keylo = project('Keylo');

    olderProjects([{ root: keylo, lastOpened: '2026-12-02T00:00:00.000Z' }]);
    writeSettings({ macRepo: '~/src/orbit' });

    expect(readProjects()).toEqual([{ root: keylo, lastOpened: '2026-12-02T00:00:00.000Z' }]);
    expect(readSettings()).toEqual({});
  });

  it('is part of the first run, which adopts the repository with the default it used', () => {
    const orbit = project('Orbit');

    writeSettings({ repo: orbit });

    expect(readProjects()).toMatchObject([{ root: orbit, macRepo: '~/development/orbit' }]);
    expect(onDisk().macCheckoutMoved).toBe(true);
  });
});
