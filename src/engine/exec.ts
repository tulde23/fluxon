/**
 * Running a command on this PC or on the MacBook.
 *
 * The Mac is reached with the system `ssh` and the host alias from ~/.ssh/config
 * (`mac` unless FLUXON_MAC_HOST or Settings says otherwise; see settings.ts), so
 * fluxon holds no key and no password: whatever `ssh mac` already does, it does.
 *
 * Commands are argument arrays, never strings, on this side. The one place a string is
 * built is the remote command line ssh has to be given, and every argument in it is
 * single-quoted by `shellQuote`; the callers also validate anything that came from
 * outside (serials, UDIDs, AVD names) before it gets this far.
 */
import { type ChildProcess, spawn } from 'node:child_process';

import type { MachineId } from '../shared/types.ts';
import { macHost } from './settings.ts';

export { macHost } from './settings.ts';
export { macCheckout, NoMacCheckout, requireMacCheckout } from './projects.ts';

export interface RunResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export interface RunOptions {
  /** Default 30 s. A command still running then is killed and reported as failed. */
  readonly timeoutMs?: number;

  /** Written to the command's stdin, then closed: how a file reaches the Mac without scp. */
  readonly input?: string | Buffer;

  /** Added to the inherited environment, for this command only. */
  readonly env?: Readonly<Record<string, string>>;

  /** The folder it runs in; Fluxon's own otherwise. */
  readonly cwd?: string;
}

/**
 * The Mac's PATH for a non-interactive ssh session, which reads no profile: Homebrew
 * and the Android SDK are not on it otherwise, and `adb` would look missing on a Mac
 * that has it. `xcrun` is in /usr/bin and needs nothing.
 */
export const MacPath =
  'export PATH="$HOME/Library/Android/sdk/platform-tools:$HOME/Library/Android/sdk/emulator:'
  + '/opt/homebrew/bin:/usr/local/bin:$PATH";';

/** POSIX single quoting: safe for any string, including ones holding quotes. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function run(command: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: options.env ? { ...process.env, ...options.env } : undefined,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });

    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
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
  return runShellOn(macHost(), line, options);
}

/**
 * The same on a host named explicitly: how Settings tests a host before it is saved.
 * The caller validates it (`isSafeHost`); it is an argument to ssh, never a shell word.
 */
export function runShellOn(host: string, line: string, options: RunOptions = {}): Promise<RunResult> {
  return run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `${MacPath} ${line}`], options);
}

export const text = (result: RunResult): string => result.stdout.toString('utf8');

export const SshOptions = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15'];

/**
 * A long-running command on either machine, for output that arrives over time: a log
 * stream, a recording. The caller owns the process and must kill it.
 *
 * On the Mac the remote command is `exec`ed, so killing the ssh client closes the pipe
 * and the remote process dies on its next write. That suits a log stream, which writes
 * constantly; a recorder, which writes nothing to stdout, is stopped explicitly instead
 * (see capture.ts).
 */
export function spawnOn(machine: MachineId, command: string, args: readonly string[]): ChildProcess {
  if (machine === 'local') {
    return spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  const remote = `${MacPath} exec ${[command, ...args].map(shellQuote).join(' ')}`;

  return spawn('ssh', [...SshOptions, macHost(), remote], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Splits a stream into lines as they arrive, holding back a partial last line. */
export function onLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let pending = '';

  stream.on('data', (chunk: Buffer) => {
    const parts = (pending + chunk.toString('utf8')).split(/\r?\n/);

    pending = parts.pop() ?? '';
    parts.filter((line) => line.length > 0).forEach(onLine);
  });
  stream.on('end', () => {
    if (pending.length > 0) {
      onLine(pending);
    }
  });
}

/**
 * Calls `done` once with a process's exit code. Normally that's at 'close', once its
 * output has drained; but a process can leave a descendant holding its stdout and
 * stderr after it exits. The Gradle daemon does: `gradlew` hands it the pipes and it
 * outlives the build, so 'close' never comes and a finished job read as running until
 * the daemon was killed (2026-11-30). So `drainMs` after 'exit' the streams are let go
 * and `done` is called anyway.
 */
export function onFinished(child: ChildProcess, done: (code: number) => void, drainMs = 1_000): void {
  let settled = false;
  let timer: NodeJS.Timeout | undefined;
  const settle = (code: number | null) => {
    if (settled) {
      return;
    }

    settled = true;
    clearTimeout(timer);
    done(code ?? -1);
  };

  child.on('close', settle);
  child.on('exit', (code) => {
    timer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(code);
    }, drainMs);
  });
}
