import { describe, expect, it } from 'vitest';

import common from '../locales/en-US/common.json';
import doctor from '../locales/en-US/doctor.json';
import shell from '../locales/en-US/shell.json';
import type { CheckId } from '../src/modules/doctor/api.ts';
import { GroupIds } from '../src/shared/module.ts';
import type { DeviceKind, DeviceState } from '../src/shared/types.ts';

/*
 * Every value the engine can send has words. The views' typed keys already insist on
 * this for what they spell out; these lists are what the engine produces, so a new
 * check id or state added there fails here first.
 */
const Checks: readonly CheckId[] = ['adb', 'emulator', 'avds', 'ssh', 'xcode', 'simulators', 'macAdb', 'macRepo'];
const Kinds: readonly DeviceKind[] = ['emulator', 'simulator', 'physical'];
const States: readonly DeviceState[] = ['running', 'shutdown', 'booting', 'offline', 'unauthorized'];

describe('locales/en-US', () => {
  it('has a label and a hint for every check', () => {
    for (const id of Checks) {
      expect(doctor.checks[id].label.length).toBeGreaterThan(0);
      expect(doctor.checks[id].hint.length).toBeGreaterThan(0);
    }
  });

  it('names every kind and state', () => {
    expect(Object.keys(common.kind).sort()).toEqual([...Kinds].sort());
    expect(Object.keys(common.state).sort()).toEqual([...States].sort());
  });

  it('names every sidebar group', () => {
    expect(Object.keys(shell.groups).sort()).toEqual([...GroupIds].sort());
  });
});
