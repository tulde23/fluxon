/**
 * iOS simulators, on the MacBook only, through `xcrun simctl` over ssh.
 *
 * Addressed by UDID. `simctl io … screenshot -` does not write to stdout, whatever it
 * looks like: it writes a file literally named `-` in the home directory (found the
 * hard way on 2026-09-28). So a screenshot goes to a temp file on the Mac, is copied
 * back over the same ssh connection, and the file is removed.
 */
import { runOn, runShellOnMac, shellQuote, text } from './exec.ts';
import { isPng, isUdid, parseSimctlDevices, parseSimulatorTurn, type Simulator } from './parse.ts';

/**
 * How far a simulator is turned, in quarter turns clockwise, as Simulator's window shows it
 * (parse.ts `parseSimulatorTurn`): its screenshots and recordings never turn, so this is how
 * far to turn them. Read whole and parsed here, so no udid reaches the Mac's shell; 0 when
 * the Mac can't say.
 */
export async function simulatorTurn(udid: string): Promise<number> {
  const result = await runOn('mac', 'defaults', ['read', 'com.apple.iphonesimulator', 'DevicePreferences']);

  return result.code === 0 ? parseSimulatorTurn(text(result), udid) : 0;
}

export async function listSimulators(): Promise<Simulator[]> {
  const result = await runOn('mac', 'xcrun', ['simctl', 'list', 'devices', 'available', '-j'], {
    timeoutMs: 20_000,
  });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'simctl list failed');
  }

  return parseSimctlDevices(text(result));
}

/** How long a simulator may take to say Booted, and then to start its home screen. */
export const SimulatorBootMs = 180_000;
export const SimulatorReadyMs = 60_000;

/** What `waitForSimulator` asks the Mac, and how it waits: real ones here, stand-ins in the tests. */
export interface SimulatorWait {
  /** The simulator's state from `simctl list devices -j`, or undefined when that couldn't be read. */
  readonly state: () => Promise<string | undefined>;

  /** Whether the OS inside has started its home screen. */
  readonly ready: () => Promise<boolean>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
  readonly bootMs?: number;
  readonly readyMs?: number;
}

/**
 * Waits, bounded, for a simulator to boot: its state Booted in `simctl list`, then its
 * home screen up. **Never `simctl bootstatus`**, which over ssh waited past three minutes
 * with no end while `simctl boot` had returned (2026-12-04, Keylo's spike): every ask
 * here is a short call that answers. Booted not reached in `bootMs` is an error saying
 * so; a home screen not confirmed in `readyMs` isn't, since the simulator is booted and
 * only the check is unsure (`ready: false`, which the CLI says).
 */
export async function waitForSimulator(udid: string, how: SimulatorWait): Promise<{ readonly ready: boolean }> {
  const now = how.now ?? Date.now;
  const sleep = how.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = how.pollMs ?? 2_000;
  const bootMs = how.bootMs ?? SimulatorBootMs;
  const started = now();
  let last: string | undefined;

  for (;;) {
    last = (await how.state()) ?? last;

    if (last === 'Booted') {
      break;
    }

    if (now() - started >= bootMs) {
      throw new Error(`Simulator ${udid} did not boot within ${Math.round(bootMs / 1000)} s (${last ? `still ${last}` : 'the Mac did not say its state'}). Look at the Mac, or shut it down and boot it again.`);
    }

    await sleep(pollMs);
  }

  const readyBy = now() + (how.readyMs ?? SimulatorReadyMs);

  for (;;) {
    if (await how.ready()) {
      return { ready: true };
    }

    if (now() >= readyBy) {
      return { ready: false };
    }

    await sleep(pollMs);
  }
}

/** One simulator's state in `simctl list devices -j`: Shutdown, Booting, Booted. */
export function simulatorState(json: string, udid: string): string | undefined {
  try {
    const parsed = JSON.parse(json) as { devices?: Record<string, { udid?: string; state?: string }[]> };

    return Object.values(parsed.devices ?? {})
      .flat()
      .find((sim) => sim.udid === udid)?.state;
  } catch {
    return undefined;
  }
}

/**
 * Boots a simulator and waits until it is up (`waitForSimulator`), bounded. Booting one
 * already booted is not an error here.
 */
export async function bootSimulator(udid: string): Promise<{ readonly ready: boolean }> {
  if (!isUdid(udid)) {
    throw new Error(`Not a simulator UDID: ${udid}`);
  }

  await runOn('mac', 'xcrun', ['simctl', 'boot', udid], { timeoutMs: 60_000 });

  // Opening Simulator.app puts the device on the Mac's screen, which is where
  // somebody at the Mac will look; booting alone leaves it headless.
  await runShellOnMac('open -a Simulator', { timeoutMs: 15_000 });

  return waitForSimulator(udid, {
    state: async () => {
      const result = await runOn('mac', 'xcrun', ['simctl', 'list', 'devices', '-j'], { timeoutMs: 20_000 });

      return result.code === 0 ? simulatorState(text(result), udid) : undefined;
    },
    // SpringBoard is the home screen: running means the OS has finished starting.
    ready: async () => {
      const result = await runOn('mac', 'xcrun', ['simctl', 'spawn', udid, 'launchctl', 'list'], { timeoutMs: 15_000 });

      return result.code === 0 && /com\.apple\.springboard/i.test(text(result));
    },
  });
}

/**
 * Erases a simulator back to a new one's state (2026-12-11, `simctl erase`): every app,
 * setting and file on it. It must be shut down first; simctl refuses a booted one.
 */
export async function eraseSimulator(udid: string): Promise<void> {
  if (!isUdid(udid)) {
    throw new Error(`Not a simulator UDID: ${udid}`);
  }

  const result = await runOn('mac', 'xcrun', ['simctl', 'erase', udid], { timeoutMs: 120_000 });

  if (result.code !== 0) {
    throw new Error(text(result).trim() || 'simctl could not erase it');
  }
}

export async function simulatorScreenshot(udid: string): Promise<Buffer> {
  if (!isUdid(udid)) {
    throw new Error(`Not a simulator UDID: ${udid}`);
  }

  // The removal is after `;`, not `&&`, so a failed capture still cleans up.
  const line =
    `T=$(mktemp -t fluxon) && xcrun simctl io ${shellQuote(udid)} screenshot --type=png "$T" >/dev/null 2>&1`
    + ' && cat "$T"; rm -f "$T"';

  const result = await runShellOnMac(line, { timeoutMs: 30_000 });

  if (!isPng(result.stdout)) {
    throw new Error(result.stderr.trim() || 'simctl returned no image');
  }

  return result.stdout;
}
