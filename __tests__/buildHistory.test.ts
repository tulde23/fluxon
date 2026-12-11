import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSettingsFile } from '../src/engine/settings.ts';
import { buildsToClear, isClearAge, isOlder, type Job } from '../src/modules/builds/api.ts';
import { buildHistory, clearHistory, historyLog, HistoryKept, recordBuild, stepsOf, summarize } from '../src/modules/builds/history.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fluxon-builds-'));
  useSettingsFile(join(dir, 'settings.json'));
});

afterEach(() => {
  useSettingsFile(undefined);
  rmSync(dir, { recursive: true, force: true });
});

const job = (id: string, extra: Partial<Job> = {}): Job => ({
  id,
  recipe: 'fluxon',
  run: { kind: 'android', app: 'phone', variant: 'debug' } as Job['run'],
  project: 'P',
  machine: 'local',
  command: 'gradle',
  status: 'succeeded',
  startedAt: `2026-12-10T10:00:${id.padStart(2, '0')}Z`,
  endedAt: `2026-12-10T10:01:${id.padStart(2, '0')}Z`,
  ...extra,
});

describe("Builds' history", () => {
  it('keeps finished builds per project, newest first, once each', () => {
    recordBuild(job('1'));
    recordBuild(job('2', { project: 'Q' }));
    recordBuild(job('3', { status: 'failed' }));
    recordBuild(job('3', { status: 'failed' }));

    expect(buildHistory('P').map((each) => each.id)).toEqual(['3', '1']);
  });

  it('leaves out a running build and a test run, whose own folder is its history', () => {
    recordBuild(job('1', { status: 'running' }));
    recordBuild(job('2', { run: { kind: 'test', device: 'emulator-5554' } as Job['run'] }));

    expect(buildHistory('P')).toEqual([]);
  });

  it('keeps only the newest few hundred', () => {
    for (let index = 0; index < HistoryKept + 5; index += 1) {
      recordBuild(job(String(index)));
    }

    expect(buildHistory('P')).toHaveLength(HistoryKept);
  });

  it('reads an old record, kept before summaries, as it was', () => {
    recordBuild(job('1'));

    expect(buildHistory('P')[0]).toMatchObject({ id: '1', summary: { from: 'window' } });
  });

  it("keeps a build's log, and what it said, for a restart", () => {
    const lines = ['fluxon: gradle', 'BUILD SUCCESSFUL', 'fluxon: version code 90231 -> 90232 in app.json.', 'fluxon: released version code 90232 to internal.', 'pushed build 90232 to main (was 90231).'];

    recordBuild(job('1', { run: { kind: 'android', app: 'phone', variant: 'bundle', on: 'auto' } as Job['run'] }), lines, { from: 'cli', version: '1.0.4' });

    expect(buildHistory('P')[0]?.summary).toEqual({ from: 'cli', version: '1.0.4', number: '90232', uploaded: 'internal', pushed: true, steps: ['gradle'], auto: true, log: true });
    expect(historyLog('1')).toEqual(lines);
    expect(historyLog('2')).toBeNull();
    expect(historyLog('../settings')).toBeNull();
  });
});

describe('What a build log says', () => {
  it('names the steps Fluxon announced, never its sentences', () => {
    expect(stepsOf(['fluxon: hook beforeBuild', 'fluxon: signed with orbit/android-signing, from Keylo.', '> Task :app:bundleRelease', 'fluxon: gradle'])).toEqual(['hook beforeBuild', 'gradle']);
  });

  it("gives why Play refused an upload, and only when nothing went", () => {
    expect(summarize(['fluxon: version code 12 stands.', 'fluxon: Play refused: fetch failed'])).toEqual({ number: '12', refused: 'fetch failed' });
  });

  it('reads a TestFlight upload and its build number', () => {
    expect(summarize(['fluxon: build number', 'build number 92 -> 93 (App Store Connect\'s highest: 92)', 'fluxon: uploaded 1.0.4 (93). App Store Connect processes it'])).toMatchObject({ version: '1.0.4', number: '93', uploaded: 'testflight' });
  });
});

describe('Clear history', () => {
  const day = 24 * 3600 * 1000;
  const now = Date.parse('2026-12-11T12:00:00Z');
  const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();

  it('takes the project\'s builds older than the age, and those naming no project', () => {
    const builds = [
      { id: 'a', project: 'P', startedAt: at(0.5) },
      { id: 'b', project: 'P', startedAt: at(3) },
      { id: 'c', project: 'P', startedAt: at(10) },
      { id: 'd', project: 'P', startedAt: at(40) },
      { id: 'e', project: 'Q', startedAt: at(40) },
      { id: 'f', startedAt: at(40) },
    ];
    const ids = (age: Parameters<typeof buildsToClear>[2]) => buildsToClear(builds, 'P', age, now).map((each) => each.id);

    expect(ids('day')).toEqual(['b', 'c', 'd', 'f']);
    expect(ids('week')).toEqual(['c', 'd', 'f']);
    expect(ids('twoWeeks')).toEqual(['d', 'f']);
    expect(ids('month')).toEqual(['d', 'f']);
    expect(ids('all')).toEqual(['a', 'b', 'c', 'd', 'f']);
    expect(isClearAge('week')).toBe(true);
    expect(isClearAge('year')).toBe(false);
  });

  it('removes them and their logs, and leaves other projects\' history', () => {
    recordBuild(job('1', { startedAt: at(10) }), ['old line']);
    recordBuild(job('2', { startedAt: at(0.1) }), ['new line']);
    recordBuild(job('3', { project: 'Q', startedAt: at(10) }), ['other line']);

    expect(clearHistory('P', 'week', now)).toBe(1);
    expect(buildHistory('P').map((each) => each.id)).toEqual(['2']);
    expect(historyLog('1')).toBeNull();
    expect(historyLog('2')).toEqual(['new line']);
    expect(buildHistory('Q').map((each) => each.id)).toEqual(['3']);
    expect(historyLog('3')).toEqual(['other line']);

    expect(clearHistory('P', 'week', now)).toBe(0);
    expect(clearHistory('P', 'all', now)).toBe(1);
    expect(buildHistory('P')).toEqual([]);
  });
});

describe('Clear outputs', () => {
  it('judges a file by when it was written, and takes every file for everything', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');

    expect(isOlder('2026-12-11T00:00:00Z', 'day', now)).toBe(false);
    expect(isOlder('2026-12-09T00:00:00Z', 'day', now)).toBe(true);
    expect(isOlder('2026-12-09T00:00:00Z', 'week', now)).toBe(false);
    expect(isOlder('2026-11-01T00:00:00Z', 'month', now)).toBe(true);
    expect(isOlder('2026-12-11T11:59:00Z', 'all', now)).toBe(true);
  });
});
