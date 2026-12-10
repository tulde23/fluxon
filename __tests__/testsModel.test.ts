import { describe, expect, it } from 'vitest';

import type { RunCase, TestRun } from '../src/modules/tests/api.ts';
import { batchCounts, batchesOf, duration, flakyFlows, kindOfRun, latestOn, parseProgress, tookSeconds, trail } from '../src/modules/tests/model.ts';

let next = 0;

function run(over: Partial<TestRun> & { cases?: readonly RunCase[] }): TestRun {
  next += 1;

  return {
    id: `2026-12-0${next % 9}T10-00-00-000-phone-${next}`,
    job: `job-${next}`,
    app: 'phone',
    serial: 'emulator-5554',
    platform: 'android',
    from: 'window',
    status: 'succeeded',
    startedAt: `2026-12-10T10:${String(next).padStart(2, '0')}:00.000Z`,
    cases: [],
    recording: false,
    ...over,
  };
}

const ok = (name: string, seconds?: number): RunCase => ({ name, ok: true, ...(seconds ? { seconds } : {}) });
const bad = (name: string, message?: string): RunCase => ({ name, ok: false, ...(message ? { message } : {}) });
const flaky = (name: string): RunCase => ({ name, ok: true, flaky: true });

describe('batchesOf', () => {
  it('groups runs started together, newest batch first, a run alone its own batch', () => {
    const a = run({ batch: 'b1', serial: 'emulator-5554', startedAt: '2026-12-10T10:00:00Z', endedAt: '2026-12-10T10:05:00Z', commit: 'abc1234' });
    const b = run({ batch: 'b1', serial: 'emulator-5556', startedAt: '2026-12-10T10:00:01Z', endedAt: '2026-12-10T10:06:40Z' });
    const alone = run({ startedAt: '2026-12-10T11:00:00Z' });
    const batches = batchesOf([alone, b, a]);

    expect(batches.map((batch) => batch.runs.length)).toEqual([1, 2]);
    expect(batches[0]!.id).toBe(alone.id);
    expect(batches[1]).toMatchObject({ id: 'b1', startedAt: '2026-12-10T10:00:00Z', endedAt: '2026-12-10T10:06:40Z', commit: 'abc1234', running: false });
  });

  it('has no end while a lane runs', () => {
    const [batch] = batchesOf([run({ batch: 'b', endedAt: '2026-12-10T10:01:00Z' }), run({ batch: 'b', status: 'running' })]);

    expect(batch!.running).toBe(true);
    expect(batch!.endedAt).toBeUndefined();
  });

  it('counts passed, failed, flaky and running across lanes', () => {
    const batch = { runs: [run({ cases: [ok('a'), bad('b'), flaky('c')] }), run({ status: 'running', cases: [ok('a')] })] };

    expect(batchCounts(batch)).toEqual({ passed: 2, failed: 1, flaky: 1, running: 1 });
  });
});

describe('times', () => {
  it('reads how long, and writes it as the board does', () => {
    expect(tookSeconds('2026-12-10T10:00:00Z', '2026-12-10T10:06:40Z')).toBe(400);
    expect(tookSeconds('2026-12-10T10:00:00Z', undefined)).toBeUndefined();
    expect(duration(400)).toBe('6m 40s');
    expect(duration(14)).toBe('14s');
  });
});

describe('cells and trails', () => {
  const runs = [run({ serial: 'emulator-5554', cases: [bad('sign-in')] }), run({ serial: 'R5CT', cases: [ok('sign-in', 21)] }), run({ serial: 'emulator-5554', cases: [ok('sign-in', 18)] })];

  it("finds a flow's newest result on a device", () => {
    expect(latestOn(runs, 'sign-in', 'emulator-5554')?.found.ok).toBe(false);
    expect(latestOn(runs, 'sign-in', 'R5CT')?.found.seconds).toBe(21);
    expect(latestOn(runs, 'sign-in', 'nope')).toBeUndefined();
  });

  it('draws the last runs oldest first', () => {
    expect(trail(runs, 'sign-in')).toEqual(['passed', 'passed', 'failed']);
    expect(trail(runs, 'sign-in', 2)).toEqual(['passed', 'failed']);
  });

  it('names a device by its serial', () => {
    expect(kindOfRun({ platform: 'android', serial: 'emulator-5554' })).toBe('emulator');
    expect(kindOfRun({ platform: 'android', serial: '192.168.1.5:5555' })).toBe('phone');
    expect(kindOfRun({ platform: 'ios', serial: 'ABC' })).toBe('simulator');
  });
});

describe('flakyFlows', () => {
  const now = new Date('2026-12-10T18:00:00Z');

  it('calls a flow that passed and failed on one commit and device flaky, with where it happens', () => {
    const runs = [
      run({ commit: 'c1', serial: 'emulator-5554', cases: [bad('start-trip', 'assertVisible "ETA"')] }),
      run({ commit: 'c1', serial: 'emulator-5554', cases: [ok('start-trip')] }),
      run({ commit: 'c1', serial: 'emulator-5554', cases: [bad('start-trip', 'assertVisible "ETA"')] }),
      run({ commit: 'c1', serial: 'R5CT', cases: [ok('start-trip')] }),
    ];
    const [entry] = flakyFlows(runs, now);

    expect(entry).toMatchObject({ flow: 'start-trip', kind: 'flaky', unsteady: 2, of: 4, sameStep: 'assertVisible "ETA"', onlyDevice: 'emulator-5554' });
  });

  it('calls a run of failures that began today after passes a new failure, and says how many passes came before', () => {
    const runs = [
      run({ commit: 'c2', startedAt: '2026-12-10T10:00:00Z', serial: 'SIM', platform: 'ios', deviceName: 'iPhone 17', cases: [bad('accept-invite')] }),
      run({ commit: 'c1', startedAt: '2026-12-09T10:00:00Z', serial: 'SIM', platform: 'ios', cases: [ok('accept-invite')] }),
      run({ commit: 'c0', startedAt: '2026-12-08T10:00:00Z', serial: 'SIM', platform: 'ios', cases: [ok('accept-invite')] }),
    ];
    const [entry] = flakyFlows(runs, now);

    expect(entry).toMatchObject({ kind: 'newFailure', passesBefore: 2, failingCommit: 'c2', lastPass: 'c1', since: '2026-12-10T10:00:00Z' });
  });

  it('says failing since the first of an older run of failures, and leaves steady flows out', () => {
    const runs = [
      run({ commit: 'c3', startedAt: '2026-12-10T10:00:00Z', cases: [bad('create-circle'), ok('sign-in')] }),
      run({ commit: 'c2', startedAt: '2026-12-08T10:00:00Z', cases: [bad('create-circle'), ok('sign-in')] }),
      run({ commit: 'c1', startedAt: '2026-12-07T10:00:00Z', cases: [ok('create-circle'), ok('sign-in')] }),
    ];
    const entries = flakyFlows(runs, now);

    expect(entries.map((entry) => entry.flow)).toEqual(['create-circle']);
    expect(entries[0]).toMatchObject({ kind: 'failing', since: '2026-12-08T10:00:00Z', failingCommit: 'c2', lastPass: 'c1' });
  });
});

describe('parseProgress', () => {
  it("reads Maestro's per-flow results, the flow running and its step", () => {
    const lines = [
      'Running on emulator-5554',
      '[Passed] sign-in (18s)',
      '[Failed] create-circle (12s) (Element not found: Text matching regex: Invite someone)',
      ' > Flow start-trip',
      'Launch app "com.example"... COMPLETED',
      'Tap on "Start trip"... RUNNING',
    ];
    const { flows, done } = parseProgress(lines, ['sign-in', 'create-circle', 'start-trip', 'sign-out']);

    expect(done).toBe(2);
    expect(flows).toEqual([
      { name: 'sign-in', state: 'passed', seconds: 18 },
      { name: 'create-circle', state: 'failed', seconds: 12, note: 'Element not found: Text matching regex: Invite someone' },
      { name: 'start-trip', state: 'running', note: 'Tap on "Start trip"' },
      { name: 'sign-out', state: 'waiting' },
    ]);
  });

  it("marks a flow that passes on the retry flaky, and takes fluxon's closing lines over all", () => {
    const lines = ['[Failed] start-trip (40s) (ETA not visible)', 'fluxon: retrying the failed flow once', '[Passed] start-trip (44s)'];

    expect(parseProgress(lines, ['start-trip']).flows[0]).toMatchObject({ state: 'flaky', retried: true });

    const closing = ['fluxon: passed sign-in (18.2 s)', 'fluxon: FAILED invite (9.0 s): openLink: Safari opened instead', 'fluxon: passed on retry trip (44.0 s)'];

    expect(parseProgress(closing, []).flows).toEqual([
      { name: 'sign-in', state: 'passed', seconds: 18.2 },
      { name: 'invite', state: 'failed', seconds: 9, note: 'openLink: Safari opened instead' },
      { name: 'trip', state: 'flaky', seconds: 44, retried: true },
    ]);
  });

  it('ignores colour codes', () => {
    expect(parseProgress(['\u001b[32m[Passed] a (1s)\u001b[0m'], ['a']).flows[0]!.state).toBe('passed');
  });
});

describe('a new flow', async () => {
  const { flowFileName, flowTemplate, CommitPattern } = await import('../src/modules/tests/service.ts');
  const { describeFlow } = await import('../src/project/maestro.ts');

  it('names its file from its name, letters, digits and dashes only', () => {
    expect(flowFileName('Sign in, then out!')).toBe('sign-in-then-out.yaml');
    expect(flowFileName('../../etc')).toBe('etc.yaml');
    expect(flowFileName('***')).toBeUndefined();
  });

  it('writes a flow Maestro and the tab both read: its name, and the comment as its description', () => {
    const flow = describeFlow('sign-in.yaml', flowTemplate('Sign "in"', 'com.example.app'));

    expect(flow.name).toBe('Sign in');
    expect(flow.description).toMatch(/what this flow checks/);
    expect(flow.steps).toContain('launchApp');
  });

  it('takes a commit as hex only', () => {
    expect(CommitPattern.test('7c1e2a4')).toBe(true);
    expect(CommitPattern.test('--all')).toBe(false);
    expect(CommitPattern.test('HEAD~1')).toBe(false);
  });
});
