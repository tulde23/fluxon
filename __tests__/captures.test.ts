import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addCapture, deleteCapture, isInside, KeepDays, listCaptures, mediaFile, mediaUrl, pruneRecordings, testsRoot, updateCapture } from '../src/engine/captures.ts';
import { useSettingsFile } from '../src/engine/settings.ts';
import { flakiness, type TestRun } from '../src/modules/tests/api.ts';
import { flakyFlows } from '../src/modules/tests/cli.ts';
import { cutStretches } from '../src/ui/RecordingPlayer.tsx';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-captures-'));
  useSettingsFile(join(dir, 'settings.json'));
});

afterEach(() => {
  useSettingsFile(undefined);
  rmSync(dir, { recursive: true, force: true });
});

/** A test run's folder, as the job runner leaves it. */
function run(name: string, record: object, recording = true): string {
  const folder = join(testsRoot(), name);

  mkdirSync(join(folder, 'recording'), { recursive: true });
  writeFileSync(join(folder, 'run.json'), JSON.stringify({ project: 'P', recording, ...record }));

  if (recording) {
    writeFileSync(join(folder, 'recording', 'part-0.mp4'), 'x');
  }

  return folder;
}

describe('the captures library', () => {
  it('lists what Devices saved and each test run’s recording, newest first, for one project', () => {
    const shot = join(dir, 'Downloads', 'a.png');

    mkdirSync(join(dir, 'Downloads'));
    writeFileSync(shot, 'png');
    addCapture({ kind: 'screenshot', source: 'hand', name: 'Home', file: shot, project: 'P', at: '2026-12-01T10:00:00Z' });
    addCapture({ kind: 'screenshot', source: 'hand', name: 'Other', file: shot, project: 'Q', at: '2026-12-01T11:00:00Z' });
    run('2026-12-02T10-00-00-000Z-phone', { startedAt: '2026-12-02T10:00:00Z', flows: ['login.yaml'], cases: [{ name: 'login', ok: false }] });

    const found = listCaptures('P');

    expect(found.map((each) => each.name)).toEqual(['login', 'Home']);
    expect(found[0]).toMatchObject({ id: 'run:2026-12-02T10-00-00-000Z-phone', kind: 'video', source: 'test' });
  });

  it('keeps a run’s recording in its run.json, and renames only what Devices saved', () => {
    const folder = run('2026-12-02T10-00-00-000Z-phone', { startedAt: '2026-12-02T10:00:00Z' });

    updateCapture('run:2026-12-02T10-00-00-000Z-phone', { kept: true });

    expect(JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')).kept).toBe(true);
  });

  it('deletes only a file inside the folders it is given', () => {
    const outside = join(dir, 'elsewhere.png');

    writeFileSync(outside, 'png');

    const added = addCapture({ kind: 'screenshot', source: 'hand', name: 'Mine', file: outside });

    expect(() => deleteCapture(added.id, [join(dir, 'Downloads')])).toThrow();
    expect(existsSync(outside)).toBe(true);

    deleteCapture(added.id, [dir]);
    expect(existsSync(outside)).toBe(false);
  });

  it('prunes a test recording past its days unless kept, and nothing else', () => {
    const now = Date.parse('2026-12-30T00:00:00Z');
    const old = run('2026-12-01T00-00-00-000Z-phone', { startedAt: '2026-12-01T00:00:00Z' });
    const kept = run('2026-12-01T00-00-01-000Z-phone', { startedAt: '2026-12-01T00:00:01Z', kept: true });
    const recent = run('2026-12-29T00-00-00-000Z-phone', { startedAt: new Date(now - (KeepDays - 1) * 86_400_000).toISOString() });

    expect(pruneRecordings(now)).toBe(1);
    expect(existsSync(join(old, 'recording'))).toBe(false);
    expect(existsSync(join(old, 'run.json'))).toBe(true);
    expect(existsSync(join(kept, 'recording'))).toBe(true);
    expect(existsSync(join(recent, 'recording'))).toBe(true);
  });
});

describe('fluxon-media', () => {
  it('serves only a known kind of file inside the folders it is given', () => {
    const root = join(dir, 'tests');
    const video = join(root, 'run', 'recording', 'part-0.mp4');

    expect(mediaFile(mediaUrl(video), [root])).toBe(video);
    expect(mediaFile(mediaUrl(join(dir, 'secret.mp4')), [root])).toBeUndefined();
    expect(mediaFile(mediaUrl(join(root, 'run', 'run.json')), [root])).toBeUndefined();
    expect(mediaFile(mediaUrl(join(root, 'page.html')), [root])).toBeUndefined();
    expect(mediaFile(`fluxon-media://file/${encodeURIComponent(join(root, '..', 'secret.png'))}`, [root])).toBeUndefined();
    expect(mediaFile('https://example.com/a.png', [root])).toBeUndefined();
    expect(isInside(root, join(root, 'a', 'b.png'))).toBe(true);
  });
});

const runOf = (serial: string, commit: string, cases: TestRun['cases'], startedAt: string): TestRun => ({
  id: startedAt,
  job: startedAt,
  app: 'phone',
  serial,
  platform: 'android',
  commit,
  from: 'window',
  status: 'failed',
  startedAt,
  cases,
  recording: false,
});

describe('flaky flows', () => {
  it('is flaky when it passed and failed on one commit and device, or passed only on a retry', () => {
    const runs = [
      runOf('a', 'c1', [{ name: 'login', ok: true }, { name: 'map', ok: false }, { name: 'trip', ok: true, flaky: true }], '3'),
      runOf('a', 'c1', [{ name: 'login', ok: false }, { name: 'map', ok: false }], '2'),
      runOf('b', 'c0', [{ name: 'map', ok: true }], '1'),
    ];

    expect(flakiness(runs, 'login')).toBe('flaky');
    expect(flakiness(runs, 'trip')).toBe('flaky');
    expect(flakiness(runs, 'map')).toBe('failing');
    expect(flakiness(runs, 'nope')).toBe('unknown');
    expect(flakyFlows(runs).map((each) => each.flow).sort()).toEqual(['login', 'trip']);
  });
});

describe('walkthrough cuts', () => {
  it('keeps a second either side of a long wait, and joins what touches', () => {
    expect(cutStretches([0, 1_000, 6_000], 0, 2, 7_000, true)).toEqual([
      [0, 2_000],
      [5_000, 7_000],
    ]);
    expect(cutStretches([0, 1_000, 6_000], 1, 1, 7_000, false)).toEqual([[1_000, 6_000]]);
  });
});
