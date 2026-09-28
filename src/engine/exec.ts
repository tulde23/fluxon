/**
 * Running a command on this PC or on the MacBook.
 *
 * The Mac is reached with the system `ssh` and the host alias from ~/.ssh/config
 * (`mac` unless ORB_INSIGHTS_MAC_HOST says otherwise), so orb-insights holds no key and
 * no password: whatever `ssh mac` already does, it does.
 *
 * Commands are argument arrays, never strings, on this side. The one place a string is
 * built is the remote command line ssh has to be given, and every argument in it is
 * single-quoted by `shellQuote`; the callers also validate anything that came from
 * outside (serials, UDIDs, AVD names) before it gets this far.
 */
import { spawn } from 'node:child_process';

import type { MachineId } from '../shared/types.ts';

export interface RunResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export interface RunOptions {
  /** Default 30 s. A command still running then is killed and reported as failed. */
  readonly timeoutMs?: number;
}

export const macHost = (): string => process.env['ORB_INSIGHTS_MAC_HOST']?.trim() || 'mac';

/**
 * The Mac's PATH for a non-interactive ssh session, which reads no profile: Homebrew
 * and the Android SDK are not on it otherwise, and `adb` would look missing on a Mac
 * that has it. `xcrun` is in /usr/bin and needs nothing.
 */
const MacPath =
  'export PATH="$HOME/Library/Android/sdk/platform-tools:$HOME/Library/Android/sdk/emulator:'
  + '/opt/homebrew/bin:/usr/local/bin:$PATH";';

/** POSIX single quoting: safe for any string, including ones holding quotes. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function run(command: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    let settled = false;

    const finish = (result: RunResult) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      child.kill();
      finish({ code: -1, stdout: Buffer.concat(out), stderr: `${err}\n(timed out)`.trim() });
    }, options.timeoutMs ?? 30_000);

    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });

    // A missing executable is an 'error' event rather than an exit code.
    child.on('error', (error) => finish({ code: -1, stdout: Buffer.alloc(0), stderr: error.message }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }));
  });
}

/**
 * The same command on either machine. On the Mac, through ssh with BatchMode, so a
 * missing key fails at once instead of waiting for a password nobody will type.
 */
export function runOn(
  machine: MachineId,
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  if (machine === 'local') {
    return run(command, args, options);
  }

  const remote = `${MacPath} ${[command, ...args].map(shellQuote).join(' ')}`;

  return run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', macHost(), remote], options);
}

/** A raw shell line on the Mac, for the few things that need a pipe or a temp file. */
export function runShellOnMac(line: string, options: RunOptions = {}): Promise<RunResult> {
  return run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', macHost(), `${MacPath} ${line}`], options);
}

export const text = (result: RunResult): string => result.stdout.toString('utf8');
