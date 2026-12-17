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
 * NEVER SILENT ON SCREEN
 *   An update took 20 seconds or more with nothing to show for it (2026-12-03): the panel
 *   said "Checking…" through the whole download, and once Fluxon quit, the hidden step
 *   waited, installed with /S and started Fluxon with no window at all. So the download
 *   reports its bytes (`update.progress`), and the step shows a small window with a moving
 *   bar from the moment it starts until the new Fluxon's window is up.
 *
 * Only a packaged build updates: a portable one (`PORTABLE_EXECUTABLE_FILE`, set by the
 * portable launcher and nowhere else) or an installed one (its uninstaller beside it).
 * `npm run dev`, an unpacked build and `fluxon` run from elsewhere, and update with
 * `git pull`.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { app } from 'electron';

import { reopenArguments } from '../../engine/appLaunch.ts';
import settingsText from '../../../locales/en-US/settings.json';
import { on, publish } from '../../engine/events.ts';
import { findKeylo, keyloAppFor, type KeyloFound } from '../../project/keylo.ts';
import { run, text } from '../../engine/exec.ts';
import { compareVersions, newestReleaseVersion, ReleaseRepo, ReleaseTagPrefix } from '../../shared/release.ts';
import { ghEnv } from '../builds/service.ts';
import type { KeyloStart, UpdateState } from './api.ts';
import { startOutsideApp, swapCommandLine, swapWaits } from './outliveApp.ts';
import { saveValue, snapshot } from './service.ts';
import { createT } from '../../shared/i18n.ts';

const t = createT(settingsText);

/** How often the download reports its bytes. */
const ProgressMs = 500;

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

  publish('update.progress', { stage: 'finding' });

  const state = await checkForUpdate();

  if (!state.available || !state.latest) {
    throw new Error(state.problem ?? 'No newer release.');
  }

  const version = state.latest;
  const tag = `${ReleaseTagPrefix}${version}`;
  const wanted = releaseFile(copy.kind, version);
  const folder = mkdtempSync(join(tmpdir(), 'fluxon-update-'));
  const env = await ghEnv();
  let total: number | undefined;

  // The file's size, for "12.0 of 98.4 MB", asked beside the download and never holding it up.
  void run('gh', ['release', 'view', tag, '-R', ReleaseRepo, '--json', 'assets'], { timeoutMs: 30_000, env })
    .then((viewed) => {
      if (viewed.code === 0) {
        total = (JSON.parse(text(viewed)) as { assets: { name: string; size: number }[] }).assets.find((asset) => asset.name === wanted)?.size;
      }
    })
    .catch(() => undefined);

  const report = () => publish('update.progress', { stage: 'downloading', version, received: folderBytes(folder), ...(total ? { total } : {}) });
  const reporting = setInterval(report, ProgressMs);

  report();

  let downloaded: Awaited<ReturnType<typeof run>>;

  try {
    downloaded = await run('gh', ['release', 'download', tag, '-R', ReleaseRepo, '-p', wanted, '-D', folder], { timeoutMs: 10 * 60_000, env });
  } finally {
    clearInterval(reporting);
  }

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
    message: t('update.window', { version }),
    ...((keylo) => (keylo ? { keylo } : {}))(await keyloRestart()),
  });

  // Outside Fluxon's process job, or it dies with Fluxon (outliveApp.ts). If it can't be
  // started at all, Fluxon stays open and says so, with nothing replaced.
  try {
    startOutsideApp(commandLine);
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }

  publish('update.progress', { stage: 'restarting', version });
  app.quit();
}

/**
 * When Keylo started this Fluxon (`keylo launch` sets KEYLO_APP to the app's name there, and
 * KEYLO_EXE to its own path), the Keylo to start the updated one through and that name, so the
 * new Fluxon gets a launch key of its own and its builds keep reading keys without a prompt
 * each (2026-12-16). Started directly, it would have none. Undefined otherwise, or when no
 * Keylo is found: then the step starts Fluxon itself, as before.
 */
export async function keyloRestart(env: NodeJS.ProcessEnv = process.env, find: () => Promise<KeyloFound> = findKeylo): Promise<{ readonly path: string; readonly app: string } | undefined> {
  const name = env['KEYLO_APP']?.trim();

  // Goes on a command line in quotes, so never a name holding one.
  if (!name || name.includes('"')) {
    return undefined;
  }

  const own = env['KEYLO_EXE'];

  if (own && !own.includes('"') && existsSync(own)) {
    return { path: own, app: name };
  }

  try {
    const found = await find();

    return found.ok && !found.path.includes('"') ? { path: found.path, app: name } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether Fluxon should have been started through Keylo and wasn't (2026-12-17): it's on Keylo's
 * Apps page, but something started it directly (its folder, an old shortcut, `fluxon open`), so it
 * has no launch key and every read asks. Null when Keylo started it, doesn't know this copy, or
 * isn't found, and for a copy the restart step can't start (from the source, a Mac). Never throws.
 * `keylo apps` reads only names and paths, so it asks for no identity check.
 */
export async function keyloStart(
  env: NodeJS.ProcessEnv = process.env,
  exe: string | undefined = thisCopy()?.exe,
  find: () => Promise<KeyloFound> = findKeylo,
  runner: typeof run = run,
): Promise<(KeyloStart & { readonly path: string }) | null> {
  if (!exe || env['KEYLO_APP'] || env['KEYLO_ACCESS_KEY']) {
    return null;
  }

  try {
    const keylo = await find();

    if (!keylo.ok || keylo.path.includes('"')) {
      return null;
    }

    const listed = await runner(keylo.path, ['apps', '--json'], { timeoutMs: 15_000 });
    const name = listed.code === 0 ? keyloAppFor(text(listed), exe) : undefined;

    return name ? { app: name, path: keylo.path } : null;
  } catch {
    return null;
  }
}

/**
 * Closes Fluxon and starts it again through Keylo, with every project that was open. The same
 * step as an update's, replacing nothing: it must start after this process has gone, or the new
 * Fluxon hands itself to this one. Declined in Keylo, Fluxon starts directly, as it was.
 */
export async function restartThroughKeylo(): Promise<void> {
  const copy = thisCopy();
  const keylo = await keyloStart();

  if (!copy || !keylo) {
    throw new Error(t('keyloStart.gone'));
  }

  const folder = mkdtempSync(join(tmpdir(), 'fluxon-restart-'));
  const script = join(folder, 'swap.ps1');

  try {
    writeFileSync(script, Swap, 'utf8');
    startOutsideApp(
      swapCommandLine({
        script,
        mode: 'restart',
        // Nothing to install: the step deletes the folder this is in when it's done.
        source: script,
        target: copy.exe,
        waits: swapWaits(copy.kind, process.pid, process.ppid),
        reopen: reopenArguments(openRoots).join('|'),
        message: t('keyloStart.window'),
        keylo: { path: keylo.path, app: keylo.app },
      }),
    );
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }

  app.quit();
}

/** What gh has written into the download folder so far (it may write under a temporary name). */
function folderBytes(folder: string): number {
  try {
    return readdirSync(folder).reduce((sum, name) => {
      try {
        return sum + statSync(join(folder, name)).size;
      } catch {
        return sum;
      }
    }, 0);
  } catch {
    return 0;
  }
}

/**
 * The detached step that puts the new version in place once Fluxon has quit (see the top
 * of this file). `-Mode installed` runs the installer silently into the folder `-Target`
 * is in; `-Mode portable` copies the .exe over `-Target`; `-Mode restart` replaces nothing
 * (`restartThroughKeylo`). `-Waits` is this process, and
 * for a portable copy its parent (the launcher); `-Reopen` the
 * `--project=<folder>` arguments joined with `|`, which no Windows path holds, or `none`;
 * `-Message` what its window says; `-Keylo` and `-KeyloApp` the Keylo that started this Fluxon
 * and its name for it (`keyloRestart`), or `none`: the new one is started through it then,
 * and directly if Keylo declines or fails, so there is always a Fluxon afterwards.
 * Started outside Fluxon's process job (outliveApp.ts), or it would die as Fluxon quits.
 *
 * Its window is a WinForms form with a marquee bar, kept moving by `Pump` while the step
 * waits, so nothing here blocks: the waits poll, and the installer runs with -PassThru
 * instead of -Wait. It closes once the new Fluxon has a window, or has handed itself to
 * another and exited, or after 30 seconds. If the form can't be made, the update goes on
 * without it: a window is never worth a failed update.
 */
export const Swap = String.raw`param([string]$Mode, [string]$Source, [string]$Target, [string]$Waits, [string]$Reopen, [string]$Message, [string]$Keylo = 'none', [string]$KeyloApp = 'none')
$form = $null
try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'Fluxon'
  $form.FormBorderStyle = 'FixedDialog'
  $form.ControlBox = $false
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true
  $form.ClientSize = New-Object System.Drawing.Size(380, 96)
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $Message
  $label.SetBounds(16, 14, 348, 36)
  $bar = New-Object System.Windows.Forms.ProgressBar
  $bar.Style = 'Marquee'
  $bar.MarqueeAnimationSpeed = 30
  $bar.SetBounds(16, 58, 348, 18)
  $form.Controls.AddRange(@($label, $bar))
  $form.Show()
  $form.Refresh()
} catch { $form = $null }
function Pump([int]$ms) {
  $end = [DateTime]::UtcNow.AddMilliseconds($ms)
  do { if ($form) { [System.Windows.Forms.Application]::DoEvents() }; Start-Sleep -Milliseconds 50 } while ([DateTime]::UtcNow -lt $end)
}
function Until([scriptblock]$Done, [int]$Seconds) {
  $end = [DateTime]::UtcNow.AddSeconds($Seconds)
  while (-not (& $Done) -and [DateTime]::UtcNow -lt $end) { Pump 100 }
}
foreach ($id in $Waits -split ',') { if ($id) { Until { -not (Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue) } 120 } }
if ($Mode -eq 'installed') {
  # NSIS: /S is silent, and /D= (last, unquoted) is the folder to install into.
  $installer = Start-Process -FilePath $Source -ArgumentList @('/S', ('/D=' + (Split-Path -Parent $Target))) -PassThru
  Until { $installer.HasExited } 600
} elseif ($Mode -eq 'portable') {
  $copied = $false
  for ($try = 0; $try -lt 120 -and -not $copied; $try++) {
    try { Copy-Item -LiteralPath $Source -Destination $Target -Force -ErrorAction Stop; $copied = $true } catch { Pump 1000 }
  }
}
$arguments = @($Reopen -split '\|' | Where-Object { $_ -and $_ -ne 'none' } | ForEach-Object { '"' + $_ + '"' })
$started = $null
$viaKeylo = $false
if ($Keylo -ne 'none' -and $KeyloApp -ne 'none') {
  # Started by Keylo: start the new one through it, so it gets a launch key of its own. Nothing of
  # the old one's run may reach it (Keylo refuses a launch from inside a launched app). Keylo asks
  # once to approve the new version, so the window steps back while it does.
  foreach ($name in @('KEYLO_ACCESS_KEY', 'KEYLO_APP', 'KEYLO_EXE', 'KEYLO_NO_AMBIENT', 'KEYLO_DESKTOP_RUN', 'KEYLO_SHELL_KEY')) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
  if ($form) { $form.TopMost = $false }
  $launch = @('launch', ('"' + $KeyloApp + '"'))
  if ($arguments.Count -gt 0) { $launch += @('--') + $arguments }
  try { $started = Start-Process -FilePath $Keylo -ArgumentList $launch -WindowStyle Hidden -PassThru -ErrorAction Stop; $null = $started.Handle } catch { $started = $null }
  if ($started) {
    # keylo has no window and waits for Fluxon to close, so the new Fluxon's own window is looked for.
    $names = @([System.IO.Path]::GetFileNameWithoutExtension($Target), 'Fluxon') | Select-Object -Unique
    Until { $started.HasExited -or (Get-Process -Name $names -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }) } 180
    # Declined, or Keylo couldn't start it: Fluxon starts without Keylo, so there is always one.
    if ($started.HasExited -and $started.ExitCode -ne 0) { $started = $null } else { $viaKeylo = $true }
  }
}
if (-not $started) {
  if ($arguments.Count -gt 0) { $started = Start-Process -FilePath $Target -ArgumentList $arguments -PassThru } else { $started = Start-Process -FilePath $Target -PassThru }
}
if ($form -and $started -and -not $viaKeylo) { Until { $started.Refresh(); $started.HasExited -or $started.MainWindowHandle -ne [IntPtr]::Zero } 30 }
if ($form) { $form.Close(); $form.Dispose() }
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
