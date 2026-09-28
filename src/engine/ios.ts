/**
 * iOS simulators, on the MacBook only, through `xcrun simctl` over ssh.
 *
 * Addressed by UDID. `simctl io … screenshot -` does not write to stdout, whatever it
 * looks like: it writes a file literally named `-` in the home directory (found the
 * hard way on 2026-09-28). So a screenshot goes to a temp file on the Mac, is copied
 * back over the same ssh connection, and the file is removed.
 */
import { runOn, runShellOnMac, shellQuote, text } from './exec.ts';
import { isPng, isUdid, parseSimctlDevices, type Simulator } from './parse.ts';

export async function listSimulators(): Promise<Simulator[]> {
  const result = await runOn('mac', 'xcrun', ['simctl', 'list', 'devices', 'available', '-j'], {
    timeoutMs: 20_000,
  });

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'simctl list failed');
  }

  return parseSimctlDevices(text(result));
}

/**
 * Boots a simulator and waits for `bootstatus`, which returns only once the OS inside
 * has finished starting. Booting one already booted is not an error here.
 */
export async function bootSimulator(udid: string): Promise<void> {
  if (!isUdid(udid)) {
    throw new Error(`Not a simulator UDID: ${udid}`);
  }

  await runOn('mac', 'xcrun', ['simctl', 'boot', udid], { timeoutMs: 60_000 });

  // Opening Simulator.app puts the device on the Mac's screen, which is where
  // somebody at the Mac will look; booting alone leaves it headless.
  await runShellOnMac('open -a Simulator', { timeoutMs: 15_000 });

  const status = await runOn('mac', 'xcrun', ['simctl', 'bootstatus', udid, '-b'], { timeoutMs: 240_000 });

  if (status.code !== 0) {
    throw new Error(status.stderr.trim() || 'simulator did not finish booting');
  }
}

export async function simulatorScreenshot(udid: string): Promise<Buffer> {
  if (!isUdid(udid)) {
    throw new Error(`Not a simulator UDID: ${udid}`);
  }

  // The removal is after `;`, not `&&`, so a failed capture still cleans up.
  const line =
    `T=$(mktemp -t orb-insights) && xcrun simctl io ${shellQuote(udid)} screenshot --type=png "$T" >/dev/null 2>&1`
    + ' && cat "$T"; rm -f "$T"';

  const result = await runShellOnMac(line, { timeoutMs: 30_000 });

  if (!isPng(result.stdout)) {
    throw new Error(result.stderr.trim() || 'simctl returned no image');
  }

  return result.stdout;
}
