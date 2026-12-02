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
 */
import type { MachineId } from '../../shared/types.ts';
import type { CheckId } from './api.ts';

export type Installer =
  /** `command` and `args` as run; on the Mac they run in its login-less ssh shell. */
  | { readonly kind: 'run'; readonly machine: MachineId; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: 'page'; readonly url: string };

/** What the window shows: the command as one line, or the page. */
export type InstallView = { readonly kind: 'run'; readonly line: string } | { readonly kind: 'page'; readonly url: string };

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
};

/** The checks about the Mac, which are installed there. */
const MacChecks: ReadonlySet<CheckId> = new Set(['ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods']);

/**
 * How to install what a check found missing, or undefined when nothing installs it (ssh,
 * the Mac's checkout, a simulator runtime: those are set up, not installed).
 * `local` is this machine's platform and package manager; `macBrew` whether the Mac has
 * Homebrew.
 */
export function installerFor(id: CheckId, local: { readonly platform: HostPlatform; readonly manager: boolean }, macBrew: boolean): Installer | undefined {
  const page = Pages[id];
  const asPage = page ? ({ kind: 'page', url: page } as const) : undefined;

  if (MacChecks.has(id)) {
    const formula = Brew[id];

    return formula && macBrew ? { kind: 'run', machine: 'mac', command: 'brew', args: ['install', ...formula] } : asPage;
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
  installer.kind === 'page' ? installer : { kind: 'run', line: [installer.command, ...installer.args].join(' ') };

/**
 * Windows' PATH as a new process would get it: the machine's then the user's, from
 * `reg query` output, with `%VARIABLES%` expanded. A tool winget just installed is on
 * it, where this process's PATH, read when Fluxon started, doesn't have it yet.
 */
export function pathFromRegistry(machine: string, user: string, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const value = (output: string) => /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(output)?.[1]?.trim();
  const expand = (text: string) => text.replace(/%([^%]+)%/g, (whole, name: string) => env[name] ?? env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? ''] ?? whole);
  const parts = [value(machine), value(user)].filter((part): part is string => Boolean(part)).map(expand);

  return parts.length > 0 ? parts.join(';') : undefined;
}
