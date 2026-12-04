import { describe, expect, it } from 'vitest';

import { simulatorState, waitForSimulator } from '../src/engine/ios.ts';

/*
 * Booting a simulator waits, bounded, by asking `simctl list` (2026-12-04): `simctl
 * bootstatus` over ssh waited past three minutes with no end. A fake clock stands in for
 * the Mac's: each sleep moves it on.
 */
const Udid = '6F1B1E4A-2C3D-4E5F-8A9B-0C1D2E3F4A5B';

function clock() {
  let at = 0;

  return { now: () => at, sleep: async (ms: number) => void (at += ms), at: () => at };
}

describe('waiting for a simulator to boot', () => {
  it('returns once it says Booted and its home screen is up', async () => {
    const time = clock();
    const states = ['Shutdown', 'Booting', 'Booting', 'Booted'];
    let readyAsks = 0;

    const done = await waitForSimulator(Udid, {
      state: async () => states.shift(),
      ready: async () => ++readyAsks >= 2,
      now: time.now,
      sleep: time.sleep,
      pollMs: 1_000,
    });

    expect(done).toEqual({ ready: true });
    expect(time.at()).toBe(4_000);
  });

  it('fails with a clear error when it never says Booted', async () => {
    const time = clock();

    await expect(
      waitForSimulator(Udid, { state: async () => 'Booting', ready: async () => true, now: time.now, sleep: time.sleep, pollMs: 2_000, bootMs: 30_000 }),
    ).rejects.toThrow(/did not boot within 30 s \(still Booting\)/);
    expect(time.at()).toBe(30_000);
  });

  it('keeps the last state it was told when an ask fails, and says when it never was', async () => {
    const time = clock();
    const answers: (string | undefined)[] = ['Booting'];

    await expect(
      waitForSimulator(Udid, { state: async () => answers.shift(), ready: async () => true, now: time.now, sleep: time.sleep, bootMs: 10_000 }),
    ).rejects.toThrow(/still Booting/);

    await expect(
      waitForSimulator(Udid, { state: async () => undefined, ready: async () => true, now: clock().now, sleep: clock().sleep, bootMs: 0 }),
    ).rejects.toThrow(/the Mac did not say its state/);
  });

  it('says booted but not confirmed ready, rather than failing, when the home screen check never answers yes', async () => {
    const time = clock();

    const done = await waitForSimulator(Udid, { state: async () => 'Booted', ready: async () => false, now: time.now, sleep: time.sleep, pollMs: 5_000, readyMs: 20_000 });

    expect(done).toEqual({ ready: false });
    expect(time.at()).toBe(20_000);
  });

  it('reads one simulator\'s state from simctl list devices -j', () => {
    const json = JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
          { udid: 'AAAAAAAA-0000-0000-0000-000000000000', state: 'Shutdown' },
          { udid: Udid, state: 'Booting' },
        ],
      },
    });

    expect(simulatorState(json, Udid)).toBe('Booting');
    expect(simulatorState(json, 'BBBBBBBB-0000-0000-0000-000000000000')).toBeUndefined();
    expect(simulatorState('not json', Udid)).toBeUndefined();
  });
});
