/**
 * What each machine has and lacks, as data. The window and the CLI supply the words.
 *
 * Every check runs even when an earlier one fails, except that nothing on the Mac is
 * asked once ssh has failed: a row of "missing" under an unreachable machine would
 * say the tools are absent when the truth is that nobody could look.
 */
import type { MachineId } from '../../shared/types.ts';
import { adbVersion, listAvds } from '../../engine/android.ts';
import { macCheckout, run, runOn, runShellOnMac, text } from '../../engine/exec.ts';
import { listSimulators } from '../../engine/ios.ts';
import { localEmulator } from '../../engine/sdk.ts';
import { findKeylo, type KeyloFound } from '../../project/keylo.ts';
import type { Check } from './api.ts';

export async function runDoctor(): Promise<Check[]> {
  const [local, mac] = await Promise.all([localChecks(), macChecks()]);

  return [...local, ...mac];
}

async function localChecks(): Promise<Check[]> {
  const machine: MachineId = 'local';
  const [adb, emulator, avds, keylo] = await Promise.all([
    adbVersion(machine),
    run(localEmulator(), ['-version'], { timeoutMs: 15_000 }),
    listAvds(machine),
    findKeylo(true),
  ]);

  const emulatorVersion = /version\s+([\d.]+)/i.exec(text(emulator))?.[1];

  return [
    adb ? { machine, id: 'adb', status: 'ok', value: adb } : { machine, id: 'adb', status: 'missing' },
    emulator.code === 0
      ? { machine, id: 'emulator', status: 'ok', value: emulatorVersion }
      : { machine, id: 'emulator', status: 'missing' },
    { machine, id: 'avds', status: avds.length > 0 ? 'ok' : 'warn', value: String(avds.length) },
    keyloCheck(keylo),
  ];
}

/**
 * Keylo on this PC (2026-11-30): it holds the signing keys and the App Store Connect key
 * fluxon.yaml names, and every build that needs one reads it here, iOS ones included,
 * so the Mac needs none. Too old a Keylo counts as missing, its version shown.
 */
export function keyloCheck(keylo: KeyloFound): Check {
  const machine: MachineId = 'local';

  if (keylo.ok) {
    return { machine, id: 'keylo', status: 'ok', value: keylo.version };
  }

  return keylo.old ? { machine, id: 'keylo', status: 'missing', value: keylo.old.version } : { machine, id: 'keylo', status: 'missing' };
}

async function macChecks(): Promise<Check[]> {
  const machine: MachineId = 'mac';
  const ssh = await runShellOnMac('true', { timeoutMs: 15_000 });

  if (ssh.code !== 0) {
    return [{ machine, id: 'ssh', status: 'missing', value: ssh.stderr.trim().split(/\r?\n/).at(-1) }];
  }

  // Unquoted on purpose so `~` expands; `macCheckout()` only ever returns a path that is safe so.
  // A project with no checkout on the Mac (only the app's repository has one by default)
  // is told so, rather than checked against another project's folder.
  const repoPath = macCheckout();
  const [xcode, simulators, adb, repo] = await Promise.all([
    runOn(machine, 'xcodebuild', ['-version'], { timeoutMs: 20_000 }),
    listSimulators().catch(() => null),
    adbVersion(machine),
    repoPath === undefined ? null : runShellOnMac(`test -d ${repoPath}/.git`, { timeoutMs: 15_000 }),
  ]);

  const xcodeVersion = /^Xcode\s+(\S+)/m.exec(text(xcode))?.[1];

  return [
    { machine, id: 'ssh', status: 'ok' },
    xcode.code === 0 && xcodeVersion
      ? { machine, id: 'xcode', status: 'ok', value: xcodeVersion }
      : { machine, id: 'xcode', status: 'missing' },
    simulators
      ? { machine, id: 'simulators', status: simulators.length > 0 ? 'ok' : 'warn', value: String(simulators.length) }
      : { machine, id: 'simulators', status: 'missing' },
    // An Android SDK on the Mac is optional: iOS work needs none. So its absence warns.
    adb ? { machine, id: 'macAdb', status: 'ok', value: adb } : { machine, id: 'macAdb', status: 'warn' },
    repo === null
      ? { machine, id: 'macRepo', status: 'warn' }
      : repo.code === 0
        ? { machine, id: 'macRepo', status: 'ok', value: repoPath }
        : { machine, id: 'macRepo', status: 'missing', value: repoPath },
  ];
}
