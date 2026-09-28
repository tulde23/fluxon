/**
 * What each machine has and lacks, as data. The window and the CLI supply the words.
 *
 * Every check runs even when an earlier one fails, except that nothing on the Mac is
 * asked once ssh has failed: a row of "missing" under an unreachable machine would
 * say the tools are absent when the truth is that nobody could look.
 */
import type { MachineId } from '../../shared/types.ts';
import { adbVersion, listAvds } from '../../engine/android.ts';
import { run, runOn, runShellOnMac, text } from '../../engine/exec.ts';
import { listSimulators } from '../../engine/ios.ts';
import { localEmulator } from '../../engine/sdk.ts';
import type { Check } from './api.ts';

/** Where the repository is on the Mac (CLAUDE.md, "Reaching the machines"). */
export const MacRepoPath = '~/development/orbit';

export async function runDoctor(): Promise<Check[]> {
  const [local, mac] = await Promise.all([localChecks(), macChecks()]);

  return [...local, ...mac];
}

async function localChecks(): Promise<Check[]> {
  const machine: MachineId = 'local';
  const [adb, emulator, avds] = await Promise.all([
    adbVersion(machine),
    run(localEmulator(), ['-version'], { timeoutMs: 15_000 }),
    listAvds(machine),
  ]);

  const emulatorVersion = /version\s+([\d.]+)/i.exec(text(emulator))?.[1];

  return [
    adb ? { machine, id: 'adb', status: 'ok', value: adb } : { machine, id: 'adb', status: 'missing' },
    emulator.code === 0
      ? { machine, id: 'emulator', status: 'ok', value: emulatorVersion }
      : { machine, id: 'emulator', status: 'missing' },
    { machine, id: 'avds', status: avds.length > 0 ? 'ok' : 'warn', value: String(avds.length) },
  ];
}

async function macChecks(): Promise<Check[]> {
  const machine: MachineId = 'mac';
  const ssh = await runShellOnMac('true', { timeoutMs: 15_000 });

  if (ssh.code !== 0) {
    return [{ machine, id: 'ssh', status: 'missing', value: ssh.stderr.trim().split(/\r?\n/).at(-1) }];
  }

  const [xcode, simulators, adb, repo] = await Promise.all([
    runOn(machine, 'xcodebuild', ['-version'], { timeoutMs: 20_000 }),
    listSimulators().catch(() => null),
    adbVersion(machine),
    runShellOnMac(`test -d ${MacRepoPath}/.git`, { timeoutMs: 15_000 }),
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
    repo.code === 0
      ? { machine, id: 'macRepo', status: 'ok', value: MacRepoPath }
      : { machine, id: 'macRepo', status: 'missing', value: MacRepoPath },
  ];
}
