import { describe, expect, it } from 'vitest';

import type { TestRun } from '../src/modules/tests/api.ts';
import { lastResults } from '../src/modules/tests/model.ts';

const run = (id: string, serial: string, ok: boolean, flaky = false) =>
  ({ id, serial, deviceName: serial, cases: [{ name: 'Login', ok, flaky }] }) as unknown as TestRun;

describe('a flow\'s Last run', () => {
  it('takes each device\'s newest result once, worst first', () => {
    // Newest first, as history gives them.
    const results = lastResults([run('3', 'pixel', true), run('2', 'iphone', false), run('1', 'pixel', false), run('0', 'ipad', true, true)], 'Login');

    expect(results.map((each) => [each.serial, each.mark, each.runId])).toEqual([
      ['iphone', 'failed', '2'],
      ['ipad', 'flaky', '0'],
      ['pixel', 'passed', '3'],
    ]);
  });

  it('is empty for a flow nobody ran', () => {
    expect(lastResults([run('1', 'pixel', true)], 'Signup')).toEqual([]);
  });
});
