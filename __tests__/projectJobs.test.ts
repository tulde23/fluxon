import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inProject } from '../src/engine/projectScope.ts';
import { macCheckout, macRepoSetting, projectRecord, scopeOf } from '../src/engine/projects.ts';
import { useSettingsFile, writeSettings } from '../src/engine/settings.ts';
import { isOrbRecipe } from '../src/modules/builds/api.ts';
import { projectJobTitle } from '../src/modules/builds/ProjectRecipes.tsx';
import { orbWorkspaces, planProjectJob, projectRecipes } from '../src/modules/builds/service.ts';

let dir: string;

const windows = process.platform === 'win32';
const key = (path: string) => (windows ? path.toLowerCase() : path);

function project(yaml: string | undefined, orb = false): string {
  const root = join(dir, 'project');

  mkdirSync(join(root, 'android'), { recursive: true });
  writeFileSync(join(root, 'android', windows ? 'gradlew.bat' : 'gradlew'), '');
  writeFileSync(join(root, 'app.json'), '{}');

  if (yaml) {
    writeFileSync(join(root, 'fluxon.yaml'), yaml);
  } else {
    // Without fluxon.yaml, only Orbit's layout makes a folder a project.
    mkdirSync(join(root, 'client'), { recursive: true });
    writeFileSync(join(root, 'client', 'app.json'), '{}');
  }

  if (orb) {
    mkdirSync(join(root, 'tools', 'orbit-cli'), { recursive: true });
    writeFileSync(join(root, 'tools', 'orbit-cli', 'orb.mjs'), '');
  }

  return root;
}

const Ink = ['fluxon: 1', 'name: InkStat', 'apps:', '  inkstat:', '    framework: expo', '    root: .', '    android: { id: com.inkstat.app }', 'recipes:', '  seed: node scripts/seed.mjs', '  pods: { run: pod install, platform: ios }', ''].join('\n');

const scope = (root: string) => ({ root, values: { repo: root } });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-jobs-'));
  useSettingsFile(join(dir, 'settings.json'));
});

afterEach(() => {
  useSettingsFile(undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe('a project\'s recipes from fluxon.yaml', () => {
  it('lists its Android apps, whose key signs them, its recipes, and whether orb is there', () => {
    const root = project(Ink);

    inProject(scope(root), () => {
      expect(projectRecipes()).toMatchObject({
        problems: 0,
        orb: false,
        apps: [{ key: 'inkstat', framework: 'expo', android: { id: 'com.inkstat.app', signer: 'project' } }],
        recipes: [
          { name: 'seed', platform: 'android' },
          { name: 'pods', platform: 'ios' },
        ],
      });
    });
  });

  it('says when there is no fluxon.yaml, and offers orb only where orb is', () => {
    const root = project(undefined, true);

    inProject(scope(root), () => {
      expect(projectRecipes()).toEqual({ file: null, problems: 0, apps: [], recipes: [], orb: true, mac: false });
    });
  });

  it('plans an Android build in its Gradle project, and a recipe where it runs', async () => {
    const root = project(Ink);

    await inProject(scope(root), async () => {
      const android = await planProjectJob({ kind: 'android', app: 'inkstat', variant: 'debug' });
      const local = await planProjectJob({ kind: 'recipe', name: 'seed' });
      const mac = await inProject({ root, values: { repo: root, macRepo: '~/development/inkstat' } }, () => planProjectJob({ kind: 'recipe', name: 'pods' }));

      expect(android).toMatchObject({ machine: 'local', command: 'fluxon build inkstat android debug', workspaces: [key(join(root, 'android'))] });
      expect(local).toMatchObject({ machine: 'local', command: 'node scripts/seed.mjs', workspaces: [`recipe:${key(root)}:seed`] });
      expect(mac).toMatchObject({ machine: 'mac', workspaces: [`mac:${key(root)}`] });
      expect('steps' in mac && mac.steps[0]?.args.at(-1)).toContain('cd ~/development/inkstat || exit 1; pod install');
      // Without a checkout of its own on the Mac, an iOS recipe has nowhere to run.
      expect(await planProjectJob({ kind: 'recipe', name: 'pods' })).toEqual({ problem: 'noMacCheckout' });
      expect(await planProjectJob({ kind: 'recipe', name: 'gone' })).toEqual({ problem: 'noRecipe' });
    });
  });

  it('refuses a project with no fluxon.yaml, or one with errors', async () => {
    await inProject(scope(project(undefined)), async () => {
      expect(await planProjectJob({ kind: 'android', app: 'inkstat', variant: 'debug' })).toEqual({ problem: 'noProjectFile' });
    });

    writeFileSync(join(dir, 'project', 'fluxon.yaml'), 'fluxon: 1\nname: X\napps: { a: { framework: cordova, root: ., android: { id: a.b } } }\n');

    await inProject(scope(join(dir, 'project')), async () => {
      expect(await planProjectJob({ kind: 'android', app: 'a', variant: 'debug' })).toEqual({ problem: 'projectProblems' });
    });
  });

  it('keys an orb recipe by the same places, so the two kinds of job wait for each other', () => {
    const root = join(dir, 'orbit');

    expect(orbWorkspaces('androidPhone', root)).toEqual([key(join(root, 'client', 'android'))]);
    expect(orbWorkspaces('androidBoth', root)).toEqual([key(join(root, 'client', 'android')), key(join(root, 'watch', 'wear'))]);
    expect(orbWorkspaces('iosRelease', root)).toEqual([`mac:${key(root)}`]);
  });

  it('names a fluxon job by what it runs, and tells it apart from orb\'s', () => {
    expect(projectJobTitle({ kind: 'android', app: 'inkstat', variant: 'bundle' })).toBe('inkstat · App Bundle');
    expect(projectJobTitle({ kind: 'recipe', name: 'seed' })).toBe('seed');
    expect(isOrbRecipe('fluxon')).toBe(false);
    expect(isOrbRecipe('androidPhone')).toBe(true);
  });

  it("gives a project only its own Mac checkout: the old app-wide one is the app's repository's record's, and no default", () => {
    const orbit = join(dir, 'orbit');
    const other = project(Ink);

    mkdirSync(join(orbit, 'client'), { recursive: true });
    writeFileSync(join(orbit, 'client', 'app.json'), '{}');
    writeSettings({ repo: orbit, macRepo: '~/src/orbit' });

    // Unscoped, it is the settings file's repository's own, from its record.
    expect(macCheckout()).toBe('~/src/orbit');
    inProject(scopeOf(projectRecord(orbit) ?? { root: orbit, lastOpened: '' }), () => expect(macCheckout()).toBe('~/src/orbit'));
    // A scope naming no checkout has none, whichever project it is.
    inProject({ root: orbit, values: { repo: orbit } }, () => expect(macCheckout()).toBeUndefined());
    inProject(scope(other), () => {
      expect(macCheckout()).toBeUndefined();
      expect(macRepoSetting()).toEqual({ key: 'macRepo', value: null, source: 'default' });
    });
    inProject({ root: other, values: { repo: other, macRepo: '~/src/inkstat' } }, () => expect(macCheckout()).toBe('~/src/inkstat'));
  });
});
