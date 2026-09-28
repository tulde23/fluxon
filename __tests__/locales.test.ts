import { describe, expect, it } from 'vitest';

import app from '../locales/en-US/app.json';
import type { CheckId, DeviceKind, DeviceState } from '../src/shared/types.ts';

/*
 * Every value the engine can send has words in the locale file. The window's typed
 * keys already insist on this for what it spells out; these lists are what the engine
 * produces, so a new check id or state added there fails here first.
 */
const Checks: readonly CheckId[] = ['adb', 'emulator', 'avds', 'ssh', 'xcode', 'simulators', 'macAdb', 'macRepo'];
const Kinds: readonly DeviceKind[] = ['emulator', 'simulator', 'physical'];
const States: readonly DeviceState[] = ['running', 'shutdown', 'booting', 'offline', 'unauthorized'];

describe('locales/en-US/app.json', () => {
  it('has a label and a hint for every check', () => {
    for (const id of Checks) {
      expect(app.doctor.checks[id].label.length).toBeGreaterThan(0);
      expect(app.doctor.checks[id].hint.length).toBeGreaterThan(0);
    }
  });

  it('names every kind and state', () => {
    expect(Object.keys(app.kind).sort()).toEqual([...Kinds].sort());
    expect(Object.keys(app.state).sort()).toEqual([...States].sort());
  });
});
