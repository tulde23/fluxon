/**
 * How Doctor installs what's missing (2026-12-02), as data: a package manager's command,
 * or the download page when there's no package worth trusting. No Node here, so the
 * window can show the command it would run; main works the plan out again itself and
 * never runs one a page sends.
 *
 * - **This PC on Windows: winget, always `--interactive`**, so every installer opens its
 *   own window and asks its own questions. Never silent: a silent installer's environment
 *   broadcast stalled with an emulator open, and nobody saw what it chose.
 * - **A Mac** (the Mac over ssh, or this machine when it is one): Homebrew.
 * - **Everything else is a page**: the Android SDK belongs to Android Studio's SDK Manager
 *   (Fluxon reads it from the SDK folder), Keylo and Flutter on Windows have no package
 *   Fluxon vouches for, and Xcode comes from the App Store.
 * - **A Flutter the project pins is FVM's** (flutterSdk.ts): `fvm install <version>` where
 *   FVM is, FVM's own installation page where it isn't. Never Homebrew's or the newest
 *   Flutter, which is the one the project said not to build with.
 */
import type { MachineId } from '../../shared/types.ts';
import type { CheckId } from './api.ts';

export type Installer =
  /** `command` and `args` as run; on the Mac they run in its login-less ssh shell. */
  | {
      readonly kind: 'run';
      readonly machine: MachineId;
      readonly command: string;
      readonly args: readonly string[];
      readonly shell?: boolean;
      readonly fvm?: true;

      /** The same command again with these arguments, once the first worked: Homebrew can't mix a formula and a cask in one. */
      readonly then?: readonly string[];

      /** Accepting the Android SDK's licenses on the Mac rather than installing (service.ts runs it). */
      readonly licenses?: true;

      /** What the confirm and the output show instead of the command, when the command is a whole script. */
      readonly shows?: string;
    }
  | { readonly kind: 'page'; readonly url: string };

/** What the window shows: the command as one line, or the page. */
export type InstallView = { readonly kind: 'run'; readonly line: string; readonly fvm?: true; readonly licenses?: true } | { readonly kind: 'page'; readonly url: string };

export type HostPlatform = 'win32' | 'darwin' | 'linux';

const Winget: Partial<Record<CheckId, string>> = {
  git: 'Git.Git',
  node: 'OpenJS.NodeJS.LTS',
  gh: 'GitHub.cli',
};

/** Homebrew formulae and casks, for whichever Mac it is. */
const Brew: Partial<Record<CheckId, readonly string[]>> = {
  git: ['git'],
  node: ['node'],
  gh: ['gh'],
  flutter: ['--cask', 'flutter'],
  macFlutter: ['--cask', 'flutter'],
  macPods: ['cocoapods'],
  macAdb: ['--cask', 'android-platform-tools'],
  // Android builds on the Mac (macAndroid.ts): a JDK Homebrew installs without sudo, and the SDK's command-line tools.
  macJava: ['openjdk@17'],
  macAndroidSdk: ['--cask', 'android-commandlinetools'],
};

/**
 * What must be installed before a check's own formula, in the same Install: the SDK's
 * tools need Java to run at all (sdkmanager is Java), so installing them alone left the
 * Mac with an SDK nothing could use (2026-12-02).
 */
const BrewFirst: Partial<Record<CheckId, readonly string[]>> = {
  macAndroidSdk: ['openjdk@17'],
};

const Pages: Partial<Record<CheckId, string>> = {
  adb: 'https://developer.android.com/tools/releases/platform-tools',
  emulator: 'https://developer.android.com/studio',
  avds: 'https://developer.android.com/studio/run/managing-avds',
  keylo: 'https://github.com/tulde23/keylo/releases',
  git: 'https://git-scm.com/downloads',
  node: 'https://nodejs.org/en/download',
  gh: 'https://cli.github.com/',
  flutter: 'https://docs.flutter.dev/get-started/install',
  maestro: 'https://docs.maestro.dev/getting-started/installing-maestro',
  xcode: 'https://apps.apple.com/app/xcode/id497799835',
  macFlutter: 'https://docs.flutter.dev/get-started/install/macos',
  macPods: 'https://guides.cocoapods.org/using/getting-started.html',
  macAdb: 'https://developer.android.com/tools/releases/platform-tools',
  macJava: 'https://formulae.brew.sh/formula/openjdk@17',
  macAndroidSdk: 'https://developer.android.com/studio#command-line-tools-only',
  macMaestro: 'https://docs.maestro.dev/getting-started/installing-maestro',
};

const FvmPage = 'https://fvm.app/documentation/getting-started/installation';

/** Maestro's newest release, by GitHub's own redirect: the zip and the checksums file beside it. */
const MaestroRelease = 'https://github.com/mobile-dev-inc/maestro/releases/latest/download';

/**
 * Maestro on Windows (2026-12-03), as its own docs say to do it by hand: the release's zip,
 * unpacked so its bin folder is `~/.maestro/bin`, where `maestroCommand` (maestro.ts) finds
 * it with or without the PATH. The download is checked against the release's SHA-256 before
 * anything is unpacked, and an older Maestro's bin and lib are replaced only then. It needs no
 * administrator and touches no setting: Java 17, which it runs on, is Doctor's to check.
 * Single quotes only, so the script reaches PowerShell as one argument unchanged.
 */
export const MaestroInstall = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  `$base = '${MaestroRelease}'`,
  "$work = Join-Path ([IO.Path]::GetTempPath()) ('fluxon-maestro-' + [guid]::NewGuid())",
  'New-Item -ItemType Directory -Path $work | Out-Null',
  'try {',
  "  $zip = Join-Path $work 'maestro.zip'",
  "  Write-Output 'Downloading Maestro from its GitHub release (about 350 MB)...'",
  "  Invoke-WebRequest -UseBasicParsing -Uri ($base + '/maestro.zip') -OutFile $zip",
  "  $sums = (Invoke-WebRequest -UseBasicParsing -Uri ($base + '/checksums_sha256.txt')).Content",
  "  if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }",
  "  $want = [regex]::Match($sums, '([0-9a-fA-F]{64})\\s+\\*?maestro\\.zip').Groups[1].Value",
  '  $stream = [IO.File]::OpenRead($zip)',
  "  try { $have = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() }",
  "  if (-not $want -or $want -ne $have) { throw 'The download does not match the checksum Maestro published, so nothing was installed.' }",
  "  Write-Output ('Checked: SHA-256 ' + $have.ToLower())",
  "  $unpacked = Join-Path $work 'unpacked'",
  '  Add-Type -AssemblyName System.IO.Compression.FileSystem',
  '  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpacked)',
  "  $from = if (Test-Path (Join-Path $unpacked 'maestro\\bin')) { Join-Path $unpacked 'maestro' } else { $unpacked }",
  "  $dest = Join-Path $HOME '.maestro'",
  '  New-Item -ItemType Directory -Force -Path $dest | Out-Null',
  "  foreach ($part in 'bin', 'lib') { $old = Join-Path $dest $part; if (Test-Path $old) { Remove-Item -LiteralPath $old -Recurse -Force } }",
  "  Get-ChildItem -LiteralPath $from | ForEach-Object { Move-Item -LiteralPath $_.FullName -Destination $dest -Force }",
  "  Write-Output ('Installed Maestro in ' + $dest)",
  '} finally {',
  '  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue',
  '}',
].join('\n');

/** What Doctor shows for it: what it does, rather than the script. */
const MaestroInstallShows = `Download maestro.zip from ${MaestroRelease}, check its SHA-256, and unpack it to ~/.maestro`;

/** Maestro elsewhere: its own installer, which puts it in ~/.maestro/bin as well. */
const MaestroInstallUnix = 'curl -fsSL https://get.maestro.mobile.dev | bash';

/**
 * The Flutter version the open project pins, and FVM where it is: here, the command that
 * runs it (`fvm`, or the path of Pub's `fvm.bat`); on the Mac, whether `fvm` is there.
 */
export interface PinnedInstall {
  readonly version: string;
  readonly localFvm?: string;
  readonly macFvm: boolean;
}

/** The checks about the Mac, which are installed there. */
const MacChecks: ReadonlySet<CheckId> = new Set(['ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods', 'macJava', 'macAndroidSdk', 'macMaestro']);

/**
 * How to install what a check found missing, or undefined when nothing installs it (ssh,
 * the Mac's checkout, a simulator runtime: those are set up, not installed).
 * `local` is this machine's platform and package manager; `macBrew` whether the Mac has
 * Homebrew; `pinned` the Flutter the open project pins, if it pins one.
 */
export function installerFor(
  id: CheckId,
  local: { readonly platform: HostPlatform; readonly manager: boolean },
  macBrew: boolean,
  pinned?: PinnedInstall,
  state: { readonly sdkUnlicensed?: boolean } = {},
): Installer | undefined {
  const page = Pages[id];
  const asPage = page ? ({ kind: 'page', url: page } as const) : undefined;

  // The SDK is there and only its licenses aren't accepted: nothing to install, one thing to accept.
  if (id === 'macAndroidSdk' && state.sdkUnlicensed) {
    return { kind: 'run', machine: 'mac', command: 'sdkmanager', args: ['--licenses'], licenses: true };
  }

  if (pinned && id === 'macFlutter') {
    return pinned.macFvm ? { kind: 'run', machine: 'mac', command: 'fvm', args: ['install', pinned.version], fvm: true } : { kind: 'page', url: FvmPage };
  }

  if (pinned && id === 'flutter') {
    // fvm is a batch file on Windows, which only a shell runs.
    return pinned.localFvm
      ? { kind: 'run', machine: 'local', command: pinned.localFvm, args: ['install', pinned.version], fvm: true, ...(local.platform === 'win32' ? { shell: true } : {}) }
      : { kind: 'page', url: FvmPage };
  }

  // Maestro on the Mac, for iOS simulators: its own installer there, into ~/.maestro/bin.
  if (id === 'macMaestro') {
    return { kind: 'run', machine: 'mac', command: 'bash', args: ['-c', MaestroInstallUnix], shows: MaestroInstallUnix };
  }

  if (MacChecks.has(id)) {
    const formula = Brew[id];

    const first = BrewFirst[id];

    if (!formula || !macBrew) {
      return asPage;
    }

    return first ? { kind: 'run', machine: 'mac', command: 'brew', args: ['install', ...first], then: ['install', ...formula] } : { kind: 'run', machine: 'mac', command: 'brew', args: ['install', ...formula] };
  }

  // Maestro has no package on winget: its own release, checked and unpacked (MaestroInstall).
  if (id === 'maestro') {
    return local.platform === 'win32'
      ? { kind: 'run', machine: 'local', command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', MaestroInstall], shows: MaestroInstallShows }
      : { kind: 'run', machine: 'local', command: 'bash', args: ['-c', MaestroInstallUnix], shows: MaestroInstallUnix };
  }

  if (local.manager && local.platform === 'win32' && Winget[id]) {
    return {
      kind: 'run',
      machine: 'local',
      command: 'winget',
      args: ['install', '--id', Winget[id] as string, '--exact', '--interactive', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'],
    };
  }

  if (local.manager && local.platform === 'darwin' && Brew[id]) {
    return { kind: 'run', machine: 'local', command: 'brew', args: ['install', ...(Brew[id] as readonly string[])] };
  }

  return asPage;
}

export const installView = (installer: Installer): InstallView =>
  installer.kind === 'page'
    ? installer
    : {
        kind: 'run',
        line: installer.shows ?? [commandLine(installer.command, installer.args), ...(installer.then ? [commandLine(installer.command, installer.then)] : [])].join(' && '),
        ...(installer.fvm ? { fvm: true } : {}),
        ...(installer.licenses ? { licenses: true } : {}),
      };

const commandLine = (command: string, args: readonly string[]): string => [/\s/.test(command) ? `"${command}"` : command, ...args].join(' ');
