import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inProject } from '../src/engine/projectScope.ts';
import { scopeOf } from '../src/engine/projects.ts';
import { readProjectFile, saveProjectFile } from '../src/modules/settings/projectFile.ts';

let dir: string;

/** Run as a tab on this folder would: every request in its project's scope. */
const inTab = <T>(work: () => T): T => inProject(scopeOf({ root: dir, lastOpened: new Date().toISOString() }), work);

const Text = ['# Ink, kept by hand: this comment stays.', 'fluxon: 1', 'name: Ink', '', 'apps:', '  ink:', '    framework: android', '    root: .', '    android: { id: app.ink }', ''].join('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-project-file-'));
  mkdirSync(join(dir, 'app'));
  writeFileSync(join(dir, 'fluxon.yaml'), Text);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Settings' project file", () => {
  it('reads the file with what Fluxon read from it', () => {
    const view = inTab(readProjectFile);

    expect(view.exists).toBe(true);
    expect(view.text).toBe(Text);
    expect(view.project?.apps.map((app) => app.key)).toEqual(['ink']);
    expect(view.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
  });

  it('saves exactly what was typed, comments and all', () => {
    const view = inTab(readProjectFile);
    const changed = Text.replace('name: Ink', 'name: Ink Two   # renamed');
    const saved = inTab(() => saveProjectFile(changed, view.stamp));

    expect(readFileSync(join(dir, 'fluxon.yaml'), 'utf8')).toBe(changed);
    expect(saved.project?.name).toBe('Ink Two');
  });

  it('never saves a file with an error', () => {
    const view = inTab(readProjectFile);

    expect(() => inTab(() => saveProjectFile(Text.replace('framework: android', 'framework: cordova'), view.stamp))).toThrow(/errors/);
    expect(readFileSync(join(dir, 'fluxon.yaml'), 'utf8')).toBe(Text);
  });

  it('never saves over a file that changed on disk since it was read', () => {
    const view = inTab(readProjectFile);

    writeFileSync(join(dir, 'fluxon.yaml'), Text.replace('name: Ink', 'name: Edited elsewhere'));

    expect(() => inTab(() => saveProjectFile(Text.replace('name: Ink', 'name: Mine'), view.stamp))).toThrow(/changed on disk/);
    expect(readFileSync(join(dir, 'fluxon.yaml'), 'utf8')).toContain('Edited elsewhere');
  });
});
