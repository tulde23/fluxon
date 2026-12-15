import { describe, expect, it } from 'vitest';

import { parseMacStats } from '../src/engine/macStats.ts';

// As a Mac answers MacStatsScript (checked 2026-12-15: 10 cores, 16 GB, 16 KB pages).
const Answer = [
  '10',
  '17179869184',
  '16384',
  '---',
  'CPU usage: 27.9% user, 12.73% sys, 60.17% idle ',
  '---',
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                                    20134.',
  'Pages active:                                 294943.',
  'Pages inactive:                               253303.',
  'Pages wired down:                             214190.',
  'Pages occupied by compressor:                 172154.',
  '---',
  '    1   0.0  14512 launchd',
  '  612  19.3 452608 mds_stores',
  ' 7781 122.4 2097152 Simulator',
  ' 8001   0.0 3145728 Xcode',
  ' 9123   2.5  24576 mdworker_shared',
  '',
].join('\n');

describe("the Mac's CPU and memory", () => {
  it('reads busy CPU from top, memory used as Activity Monitor counts it, and the busiest processes', () => {
    const sample = parseMacStats(Answer, 1)!;

    expect(sample.cores).toBe(10);
    expect(sample.memoryTotal).toBe(17179869184);
    expect(sample.cpu).toBeCloseTo(0.3983, 4);
    // Active, wired and compressed, in 16 KB pages.
    expect(sample.memoryUsed).toBe((294943 + 214190 + 172154) * 16384);
    expect(sample.processes.slice(0, 2).map((each) => [each.name, each.cpuPercent])).toEqual([
      ['Simulator', 122.4],
      ['mds_stores', 19.3],
    ]);
    // By memory too, once each: Xcode idles but holds 3 GB.
    expect(sample.processes.filter((each) => each.name === 'Xcode')).toHaveLength(1);
    expect(sample.processes.find((each) => each.name === 'Xcode')?.memoryBytes).toBe(3145728 * 1024);
  });

  it('is nothing for an answer that is not one', () => {
    expect(parseMacStats('', 1)).toBeUndefined();
    expect(parseMacStats('ssh: connect to host mac port 22: Connection refused', 1)).toBeUndefined();
  });
});
