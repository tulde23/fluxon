import { describe, expect, it } from 'vitest';

import { BusyWithinMs, type DaemonReading, DaemonTracker, HistoryKept, psSeconds } from '../src/modules/builds/daemonStats.ts';

const reading = (pid: number, cpuSeconds: number | null, kind: 'gradle' | 'kotlin' = 'gradle', version: string | null = '8.14.3'): DaemonReading => ({
  pid,
  kind,
  version: kind === 'kotlin' ? null : version,
  threads: 100,
  memoryMb: 1024,
  startedAt: null,
  cpuSeconds,
});

describe('the Gradle daemons, reading by reading', () => {
  it('has no CPU on its first reading, then its share of the whole PC between two', () => {
    const tracker = new DaemonTracker(4);

    expect(tracker.update([reading(1, 10)], 0, false)[0]).toMatchObject({ cpuPercent: null, history: [], busy: false });

    // 2 seconds of one core in 2 seconds is a whole core: a quarter of 4.
    const second = tracker.update([reading(1, 12)], 2_000, false)[0];

    expect(second?.cpuPercent).toBe(25);
    expect(second?.history).toEqual([25]);
    expect(second?.busy).toBe(true);
  });

  it('counts idle time from its last work, or "at least" from when it was first seen', () => {
    const tracker = new DaemonTracker(1);

    tracker.update([reading(1, 0)], 0, false);
    expect(tracker.update([reading(1, 0)], 60_000, false)[0]).toMatchObject({ busy: false, idleSeconds: 60, idleAtLeast: true });

    tracker.update([reading(1, 5)], 62_000, false);
    const later = tracker.update([reading(1, 5)], 62_000 + BusyWithinMs + 10_000, false)[0];

    expect(later).toMatchObject({ busy: false, idleSeconds: 30, idleAtLeast: false });
  });

  it('keeps a minute of readings and forgets a daemon that is gone', () => {
    const tracker = new DaemonTracker(1);

    for (let index = 0; index <= HistoryKept + 5; index += 1) {
      tracker.update([reading(1, index * 0.01)], index * 2_000, false);
    }

    expect(tracker.update([reading(1, 1)], 100_000, false)[0]?.history).toHaveLength(HistoryKept);

    tracker.update([], 102_000, false);
    expect(tracker.update([reading(1, 5)], 104_000, false)[0]?.cpuPercent).toBeNull();
  });

  it('while a build runs, locks what it may use: the working version, Kotlin, and all when none works yet', () => {
    const tracker = new DaemonTracker(1);
    const first = [reading(1, 0), reading(2, 0, 'gradle', '8.10.2'), reading(3, 0, 'kotlin'), reading(4, 0, 'gradle', '8.14.3')];

    tracker.update(first, 0, false);

    const nothingWorks = tracker.update(first, 2_000, true);

    expect(nothingWorks.every((daemon) => daemon.locked)).toBe(true);

    // pid 1 works (8.14.3): another 8.14.3 and the Kotlin daemon stay locked, 8.10.2 doesn't.
    const working = tracker.update([reading(1, 1), reading(2, 0, 'gradle', '8.10.2'), reading(3, 0, 'kotlin'), reading(4, 0, 'gradle', '8.14.3')], 4_000, true);

    expect(working.map((daemon) => [daemon.pid, daemon.locked])).toEqual([
      [1, true],
      [2, false],
      [3, true],
      [4, true],
    ]);
    expect(tracker.update(first.map((each) => ({ ...each, cpuSeconds: 1 })), 6_000, false).every((daemon) => !daemon.locked)).toBe(true);
  });
});

describe("ps's time column", () => {
  it('reads Linux and macOS forms', () => {
    expect(psSeconds('00:01:23')).toBe(83);
    expect(psSeconds('1-02:03:04')).toBe(93_784);
    expect(psSeconds('0:01.50')).toBe(1.5);
    expect(psSeconds('n/a')).toBeNull();
  });
});
