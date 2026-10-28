/**
 * Installing an APK on an Android device with progress, through the package manager's
 * own session commands rather than `adb install` (2026-10-28).
 *
 * `adb install` says nothing until it is finished, and a 29 MB watch build over a Pixel
 * Watch's Wi-Fi takes about five minutes, so Install looked like it had done nothing.
 * `adb install` is itself these three steps (create a session, write the APK into it,
 * commit), and doing them here lets this side feed the file in and count it.
 *
 * - **The write goes through `adb exec-in`, never `adb shell`.** On Windows `adb shell`
 *   alters binary stdin: the device reported every byte streamed, and the commit refused
 *   the result with `INSTALL_PARSE_FAILED_NOT_APK`. `exec-in` passes bytes untouched.
 * - **`exec-in` returns before the device has closed the file**, so the first commit can
 *   answer `Files still open`. It is asked again until it answers anything else.
 * - **Progress is bytes handed to adb**, which back-pressure keeps within a buffer of the
 *   device: on the emulator it climbed in steps over three seconds, not all at once.
 *
 * Measured on the Wear emulator: a 37 MB debug build written in 2.9 s, then refused at
 * commit with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, the same answer `adb install` gives.
 */
import { spawn } from 'node:child_process';
import { createReadStream, statSync } from 'node:fs';

import { run, type RunResult, shellQuote, text } from './exec.ts';
import { isSafeName } from './parse.ts';

/** Where an install has got to: the steps, and the device's own words at each. */
export type InstallStep =
  | { readonly kind: 'session' }
  | { readonly kind: 'sending'; readonly sent: number; readonly total: number }
  | { readonly kind: 'committing' }
  | { readonly kind: 'output'; readonly line: string };

/** How long the write may go without a byte moving before it is given up as stalled. */
const StallMs = 60_000;

/** How long a commit is asked again while the device still holds the file open. */
const CommitWaitMs = 30_000;

/** How often progress is reported while sending: often enough to move, rarely enough to read. */
const ReportMs = 250;

/** The session id from `install-create`'s `Success: created install session [1234]`. */
export function parseSessionId(output: string): string | null {
  return /created install session \[(\d+)\]/.exec(output)?.[1] ?? null;
}

/** The line that decides a commit: `Success`, `Failure [...]`, or the exception's message. */
export function commitAnswer(output: string): string {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  return (
    lines.find((line) => line === 'Success' || line.startsWith('Failure'))
    ?? lines.find((line) => /Exception:/.test(line))
    ?? lines[0]
    ?? ''
  );
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Installs `apk` over whatever is on the device (`-r`), reporting each step. Throws with
 * the device's own answer when anything refuses, after abandoning the session.
 */
export async function installApk(adb: string, serial: string, apk: string, report: (step: InstallStep) => void): Promise<void> {
  if (!isSafeName(serial)) {
    throw new Error(`Not an adb serial: ${serial}`);
  }

  const total = statSync(apk).size;
  const shell = (line: string, timeoutMs = 30_000) => run(adb, ['-s', serial, 'shell', line], { timeoutMs });
  const said = (result: RunResult) => `${text(result)}\n${result.stderr}`.trim();

  report({ kind: 'session' });

  const created = said(await shell(`cmd package install-create -r -S ${total}`));
  const session = parseSessionId(created);

  report({ kind: 'output', line: created.split(/\r?\n/)[0] ?? '' });

  if (!session) {
    throw new Error(created || 'The device did not open an install session');
  }

  try {
    await write(adb, serial, session, apk, total, report);

    report({ kind: 'committing' });

    const started = Date.now();
    let answer = '';

    for (;;) {
      answer = commitAnswer(said(await shell(`cmd package install-commit ${shellQuote(session)}`)));

      if (!/Files still open/.test(answer) || Date.now() - started > CommitWaitMs) {
        break;
      }

      await pause(250);
    }

    report({ kind: 'output', line: answer });

    if (answer !== 'Success') {
      throw new Error(answer || 'The device did not answer the commit');
    }
  } catch (error) {
    // Nothing to do if it fails: a committed or already-abandoned session refuses this.
    await shell(`cmd package install-abandon ${shellQuote(session)}`).catch(() => undefined);

    throw error;
  }
}

function write(
  adb: string,
  serial: string,
  session: string,
  apk: string,
  total: number,
  report: (step: InstallStep) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(adb, ['-s', serial, 'exec-in', `cmd package install-write -S ${total} ${shellQuote(session)} base.apk -`], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const source = createReadStream(apk);
    let sent = 0;
    let movedAt = Date.now();
    let err = '';
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearInterval(tick);
      source.destroy();
      report({ kind: 'sending', sent, total });

      if (error) {
        child.kill();
        reject(error);
      } else {
        resolve();
      }
    };

    const tick = setInterval(() => {
      report({ kind: 'sending', sent, total });

      if (Date.now() - movedAt > StallMs) {
        finish(new Error(`Nothing was sent for ${StallMs / 1000} seconds; the device stopped answering`));
      }
    }, ReportMs);

    source.on('data', (chunk) => {
      sent += chunk.length;
      movedAt = Date.now();
    });
    source.on('error', (error) => finish(error));

    // adb closes its stdin once it has read the declared size, and the last write can land
    // after that; the size check below is what says whether everything went.
    child.stdin.on('error', () => undefined);
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(err.trim() || `adb exec-in exited with ${code}`));
      } else if (sent < total) {
        finish(new Error(`Only ${sent} of ${total} bytes were sent`));
      } else {
        finish();
      }
    });

    // A first report at nothing sent, so the window and the CLI time the rate from here.
    report({ kind: 'sending', sent: 0, total });
    source.pipe(child.stdin);
  });
}
