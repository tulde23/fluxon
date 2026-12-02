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
  xcode: 'https://apps.apple.com/app/xcode/id497799835',
  macFlutter: 'https://docs.flutter.dev/get-started/install/macos',
  macPods: 'https://guides.cocoapods.org/using/getting-started.html',
  macAdb: 'https://developer.android.com/tools/releases/platform-tools',
  macJava: 'https://formulae.brew.sh/formula/openjdk@17',
  macAndroidSdk: 'https://developer.android.com/studio#command-line-tools-only',
};

const FvmPage = 'https://fvm.app/documentation/getting-started/installation';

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
const MacChecks: ReadonlySet<CheckId> = new Set(['ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods', 'macJava', 'macAndroidSdk']);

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

  if (MacChecks.has(id)) {
    const formula = Brew[id];

    const first = BrewFirst[id];

    if (!formula || !macBrew) {
      return asPage;
    }

    return first ? { kind: 'run', machine: 'mac', command: 'brew', args: ['install', ...first], then: ['install', ...formula] } : { kind: 'run', machine: 'mac', command: 'brew', args: ['install', ...formula] };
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
        line: [commandLine(installer.command, installer.args), ...(installer.then ? [commandLine(installer.command, installer.then)] : [])].join(' && '),
        ...(installer.fvm ? { fvm: true } : {}),
        ...(installer.licenses ? { licenses: true } : {}),
      };

const commandLine = (command: string, args: readonly string[]): string => [/\s/.test(command) ? `"${command}"` : command, ...args].join(' ');
