/**
 * Fluxon updating itself from its GitHub releases (2026-11-20). Main process only.
 *
 * `.github/workflows/release.yml` publishes every build of `main` as a release of
 * `tulde23/fluxon` tagged `fluxon-v<version>`, with the installer and the portable .exe
 * attached. This asks `gh` for the newest one, and to update, downloads the kind this copy
 * is (`thisCopy`): an installed Fluxon runs the new installer silently into its own
 * folder; a portable one puts the new .exe where it is, under the same name, so a pinned
 * taskbar icon or a shortcut still opens it.
 *
 * WHY gh AND NOT electron-updater
 *   The repository is private, so any download needs a token, and electron-updater would
 *   have to hold one. `gh` already holds the owner's (see `ghEnv`), as the Builds and
 *   GitHub tabs use it, so nothing new is stored. electron-updater also does not update
 *   a portable .exe at all.
 *
 * HOW THE .exe IS REPLACED
 *   Not by this process. It used to rename its own running .exe to `<name>.old` and copy
 *   the new one in, then start it. Two things broke that with several windows open
 *   (2026-11-24): the rename failed with EBUSY whenever another process held the file
 *   (the portable launcher, a second launch handing itself over), and the new .exe, started
 *   before this one had finished quitting, found the single-instance lock still held,
 *   handed itself to the process on its way out and exited. So now the download is handed
 *   to a PowerShell step (`Swap`), started outside Electron's process job (outliveApp.ts;
 *   a `detached` child is killed when Electron quits, which on 2026-11-25 left Fluxon
 *   closed with nothing installed), and this process quits. The step waits for it
 *   and its launcher to exit, then either runs the installer silently (`/S`, into the
 *   folder this copy is installed in) or copies the new .exe over the old, retrying while
 *   the file is still held, and starts Fluxon with a `--project` for every window that was
 *   open. If that never succeeds it starts the old one, so an update never leaves no Fluxon.
 *
 * Only a packaged build updates: a portable one (`PORTABLE_EXECUTABLE_FILE`, set by the
 * portable launcher and nowhere else) or an installed one (its uninstaller beside it).
 * `npm run dev`, an unpacked build and `fluxon` run from elsewhere, and update with
 * `git pull`.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { app } from 'electron';

import { reopenArguments } from '../../engine/appLaunch.ts';
import { on } from '../../engine/events.ts';
import { run, text } from '../../engine/exec.ts';
import { compareVersions, newestReleaseVersion, ReleaseRepo, ReleaseTagPrefix } from '../../shared/release.ts';
import { ghEnv } from '../builds/service.ts';
import type { UpdateState } from './api.ts';
import { startOutsideApp, swapCommandLine, swapWaits } from './outliveApp.ts';
import { saveValue, snapshot } from './service.ts';

/** How often a running window asks again. Releases come with merges, a few a day at most. */
export const UpdateCheckMs = 6 * 60 * 60 * 1000;

/** What kind of copy this is, and so which release file updates it and how. */
export interface ThisCopy {
  readonly kind: 'installed' | 'portable';

  /** The .exe a shortcut opens: the portable file, or the installed Fluxon.exe. */
  readonly exe: string;
}

/** The release file that updates a copy of this kind (electron-builder.yml's names). */
export const releaseFile = (kind: ThisCopy['kind'], version: string): string =>
  kind === 'installed' ? `fluxon-setup-${version}.exe` : `fluxon-${version}.exe`;

/** The uninstaller the installer puts beside Fluxon.exe: what marks a copy as installed. */
const Uninstaller = 'Uninstall Fluxon.exe';

function thisCopy(): ThisCopy | undefined {
  const portable = process.env['PORTABLE_EXECUTABLE_FILE'];

  if (portable) {
    return { kind: 'portable', exe: portable };
  }

  if (app.isPackaged && process.platform === 'win32' && existsSync(join(dirname(process.execPath), Uninstaller))) {
    return { kind: 'installed', exe: process.execPath };
  }

  return undefined;
}

/** The portable .exe, whose `.old` an earlier updater may have left beside it. */
const portableExe = (): string | undefined => process.env['PORTABLE_EXECUTABLE_FILE'] || undefined;

let last: UpdateState | null = null;

/** The projects open in windows now, from the windows' own announcements (src/main/windows.ts). */
let openRoots: readonly string[] = [];

on('windows.changed', ({ open }) => {
  openRoots = open.map((project) => project.root);
});

/** What was last found, without asking GitHub again. */
export function lastUpdateState(): UpdateState | null {
  return last;
}

/** Asks GitHub for the newest Fluxon release and compares it with this one. Never throws. */
export async function checkForUpdate(): Promise<UpdateState> {
  const current = app.getVersion();
  const canApply = thisCopy() !== undefined;

  try {
    // Fluxon's repository, never the project's (release.ts).
    const listed = await run('gh', ['release', 'list', '-R', ReleaseRepo, '--limit', '100', '--json', 'tagName,isDraft'], {
      timeoutMs: 30_000,
      env: await ghEnv(),
    });

    if (listed.code !== 0) {
      throw new Error(listed.stderr.trim() || 'gh could not list the releases.');
    }

    const tags = (JSON.parse(text(listed)) as { tagName: string; isDraft: boolean }[])
      .filter((release) => !release.isDraft)
      .map((release) => release.tagName);
    const latest = newestReleaseVersion(tags);

    last = { current, latest, available: latest !== null && compareVersions(latest, current) > 0, canApply };
  } catch (error) {
    last = { current, latest: null, available: false, canApply, problem: error instanceof Error ? error.message : String(error) };
  }

  return last;
}

/**
 * Downloads the newest release, swaps it in for the running .exe and starts it. Quits
 * this one on success; throws, leaving everything as it was, on failure.
 */
export async function applyUpdate(): Promise<void> {
  const copy = thisCopy();

  if (!copy) {
    throw new Error('Only the packaged Fluxon updates itself. This one runs from the source: git pull instead.');
  }

  const state = await checkForUpdate();

  if (!state.available || !state.latest) {
    throw new Error(state.problem ?? 'No newer release.');
  }

  const wanted = releaseFile(copy.kind, state.latest);
  const folder = mkdtempSync(join(tmpdir(), 'fluxon-update-'));
  const downloaded = await run(
    'gh',
    ['release', 'download', `${ReleaseTagPrefix}${state.latest}`, '-R', ReleaseRepo, '-p', wanted, '-D', folder],
    { timeoutMs: 10 * 60_000, env: await ghEnv() },
  );
  const file = readdirSync(folder).find((name) => name === wanted);

  if (downloaded.code !== 0 || !file) {
    rmSync(folder, { recursive: true, force: true });
    throw new Error(downloaded.stderr.trim() || `The release has no ${wanted} attached.`);
  }

  keepRepository();

  const script = join(folder, 'swap.ps1');

  writeFileSync(script, Swap, 'utf8');

  // Taken now: each window that closes as this one quits announces itself gone.
  const reopen = reopenArguments(openRoots).join('|');
  const commandLine = swapCommandLine({
    script,
    mode: copy.kind,
    source: join(folder, file),
    target: copy.exe,
    waits: swapWaits(copy.kind, process.pid, process.ppid),
    reopen,
  });

  // Outside Fluxon's process job, or it dies with Fluxon (outliveApp.ts). If it can't be
  // started at all, Fluxon stays open and says so, with nothing replaced.
  try {
    startOutsideApp(commandLine);
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }

  app.quit();
}

/**
 * The detached step that puts the new version in place once Fluxon has quit (see the top
 * of this file). `-Mode installed` runs the installer silently into the folder `-Target`
 * is in; `-Mode portable` copies the .exe over `-Target`. `-Waits` is this process, and
 * for a portable copy its parent (the launcher); `-Reopen` the
 * `--project=<folder>` arguments joined with `|`, which no Windows path holds, or `none`.
 * Started outside Fluxon's process job (outliveApp.ts), or it would die as Fluxon quits.
 */
export const Swap = String.raw`param([string]$Mode, [string]$Source, [string]$Target, [string]$Waits, [string]$Reopen)
foreach ($id in $Waits -split ',') { if ($id) { Wait-Process -Id ([int]$id) -Timeout 120 -ErrorAction SilentlyContinue } }
if ($Mode -eq 'installed') {
  # NSIS: /S is silent, and /D= (last, unquoted) is the folder to install into.
  Start-Process -FilePath $Source -ArgumentList @('/S', ('/D=' + (Split-Path -Parent $Target))) -Wait
} else {
  $copied = $false
  for ($try = 0; $try -lt 120 -and -not $copied; $try++) {
    try { Copy-Item -LiteralPath $Source -Destination $Target -Force -ErrorAction Stop; $copied = $true } catch { Start-Sleep -Seconds 1 }
  }
}
$arguments = @($Reopen -split '\|' | Where-Object { $_ -and $_ -ne 'none' } | ForEach-Object { '"' + $_ + '"' })
if ($arguments.Count -gt 0) { Start-Process -FilePath $Target -ArgumentList $arguments } else { Start-Process -FilePath $Target }
Remove-Item -LiteralPath (Split-Path -Parent $Source) -Recurse -Force -ErrorAction SilentlyContinue
`;

/**
 * Saves the repository folder in use when it is only the default. A release is built on
 * GitHub's runner, so the folder baked into it (`builtFrom`) is the runner's, not this
 * PC's: without a saved value, the updated window would start not knowing where the
 * repository is.
 */
function keepRepository(): void {
  const repo = snapshot().settings.find((state) => state.key === 'repo');

  if (repo?.source === 'default' && repo.value) {
    saveValue('repo', repo.value);
  }
}

/**
 * Deletes the `.old` an update by an earlier Fluxon left beside this .exe. The previous process may still be
 * exiting, so it tries for a minute and then leaves it for the next start.
 */
export function removeReplacedExe(): void {
  const target = portableExe();

  if (!target) {
    return;
  }

  const old = `${target}.old`;
  let tries = 0;

  const attempt = () => {
    if (!existsSync(old)) {
      return;
    }

    try {
      rmSync(old, { force: true });
    } catch {
      tries += 1;

      if (tries < 30) {
        setTimeout(attempt, 2000);
      }
    }
  };

  attempt();
}
