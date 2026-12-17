/**
 * Starting a process that outlives Fluxon, for the updater (update.ts), on Windows.
 *
 * WHY NOT spawn({ detached: true })
 *   Electron keeps its child processes in a Windows job that ends with the app, so a
 *   "detached" child is killed the moment Fluxon quits. The update's PowerShell step was
 *   started that way: Fluxon closed, the step died before it could install anything,
 *   and nothing came back (2026-11-25, twice, 0.1.13 to 0.1.14). Proven with a bare
 *   Electron app: a detached child never outlived app.quit(); one made by WMI and one
 *   made through cmd's `start` did, both in the desktop's own session, so the Fluxon the
 *   step starts afterwards shows on screen.
 *
 * SO
 *   WMI first (Win32_Process.Create): Windows makes the process itself, outside the
 *   app's job. Then cmd's `start`, which also got out in that test. The command line goes
 *   through the environment, never through a second layer of quoting.
 */
import { spawnSync } from 'node:child_process';

/** One argument on a Windows command line. Paths here never hold a quote or end in a backslash. */
const quoted = (value: string): string => `"${value}"`;

export interface SwapLaunch {
  readonly script: string;

  /** Which copy to update, or `restart`: replace nothing, only start Fluxon again. */
  readonly mode: 'installed' | 'portable' | 'restart';
  readonly source: string;
  readonly target: string;

  /** Process ids the step waits for before it touches anything. */
  readonly waits: readonly number[];

  /** `--project=<folder>` arguments joined with `|`, or empty. */
  readonly reopen: string;

  /** What the step's window says while Fluxon is closed (update.window). */
  readonly message: string;

  /**
   * When Keylo started this Fluxon (`KEYLO_APP`): the Keylo to start the new one through and the
   * app's name there, so it keeps riding Keylo's unlock (update.ts `keyloRestart`).
   */
  readonly keylo?: { readonly path: string; readonly app: string };
}

/** The update step's whole command line, as Windows will run it. */
export function swapCommandLine(launch: SwapLaunch): string {
  return [
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    quoted(launch.script),
    '-Mode',
    launch.mode,
    '-Source',
    quoted(launch.source),
    '-Target',
    quoted(launch.target),
    '-Waits',
    quoted(launch.waits.join(',')),
    '-Reopen',
    quoted(launch.reopen || 'none'),
    '-Message',
    // Locale text, so a quote can't be ruled out the way it is for paths.
    quoted(launch.message.replace(/"/g, "'")),
    '-Keylo',
    quoted(launch.keylo?.path ?? 'none'),
    '-KeyloApp',
    // A Keylo app name is the user's, so a quote can't be ruled out: keyloRestart refuses one.
    quoted(launch.keylo?.app.replace(/"/g, "'") ?? 'none'),
  ].join(' ');
}

/**
 * What the update waits for: Fluxon, and for a portable copy its launcher too, which
 * holds the .exe until Fluxon has gone. Never an installed copy's parent: that is Explorer
 * or a terminal, which doesn't exit, and the step would sit out its two-minute timeout.
 */
export const swapWaits = (mode: 'installed' | 'portable', pid: number, ppid: number): number[] => (mode === 'portable' ? [pid, ppid] : [pid]);

// Stop on any error, and an empty answer is a failure: `exit` of nothing is 0, which
// read a WMI that never made the process as success, and Fluxon quit into nothing.
const Wmi =
  "$ErrorActionPreference = 'Stop'; "
  + '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:FLUXON_OUTLIVE }; '
  + 'if ($null -eq $r -or $null -eq $r.ProcessId) { exit 9 }; exit [int]$r.ReturnValue';

/**
 * Starts `commandLine` so it survives this process. Returns how, or throws when neither
 * way worked, so the caller can stay open and say so rather than quit into nothing.
 */
export function startOutsideApp(commandLine: string): 'wmi' | 'cmd' {
  const env = { ...process.env, FLUXON_OUTLIVE: commandLine };
  const wmi = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', Wmi], {
    env,
    windowsHide: true,
    timeout: 30_000,
    encoding: 'utf8',
  });

  if (wmi.status === 0) {
    return 'wmi';
  }

  // `start "" /b %FLUXON_OUTLIVE%`: cmd expands the variable and starts it, and the child
  // got out of the app's job in testing. Verbatim, so Node adds no quoting of its own. No
  // pipes: the child would inherit them, and waiting for cmd would then wait for the
  // update step, which waits for Fluxon to exit, which never comes.
  const cmd = spawnSync('cmd.exe', ['/d', '/s', '/c', '"start "" /b %FLUXON_OUTLIVE%"'], {
    env,
    windowsHide: true,
    windowsVerbatimArguments: true,
    timeout: 30_000,
    stdio: 'ignore',
  });

  if (cmd.status === 0) {
    return 'cmd';
  }

  throw new Error(`Couldn't start the update step (WMI: ${wmi.stderr?.trim() || `exit ${wmi.status}`}; cmd: exit ${cmd.status ?? cmd.error?.message}).`);
}
