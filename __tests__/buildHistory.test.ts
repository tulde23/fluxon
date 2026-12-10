import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSettingsFile } from '../src/engine/settings.ts';
import type { Job } from '../src/modules/builds/api.ts';
import { buildHistory, HistoryKept, recordBuild } from '../src/modules/builds/history.ts';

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
});
