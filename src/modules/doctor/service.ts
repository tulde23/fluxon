/**
 * What each machine has and lacks, as data. The window and the CLI supply the words.
 *
 * Every check runs even when an earlier one fails, except that nothing on the Mac is
 * asked once ssh has failed: a row of "missing" under an unreachable machine would
 * say the tools are absent when the truth is that nobody could look.
 */
import type { MachineId } from '../../shared/types.ts';
import { adbVersion, listAvds } from '../../engine/android.ts';
import { repoRoot } from '../../engine/repo.ts';
import { detectApps } from '../../project/detect.ts';
import { findProjectFile, type Framework, readProject } from '../../project/project.ts';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { MacPath, macCheckout, macHost, run, runOn, runShellOnMac, shellQuote, SshOptions, text } from '../../engine/exec.ts';
import { refreshWindowsEnv } from '../../engine/windowsEnv.ts';
import { runStep } from '../../project/androidBuild.ts';
import { type FlutterPin, flutterPin, macPinnedFlutter, pinnedFlutter } from '../../project/flutterSdk.ts';
import { MacAndroidTools } from '../../project/macAndroid.ts';
import { MacMaestro, MaestroEnv, maestroCommand } from '../../project/maestro.ts';
import { listSimulators } from '../../engine/ios.ts';
import { localEmulator } from '../../engine/sdk.ts';
import { findKeylo, type KeyloFound } from '../../project/keylo.ts';
import type { Check, CheckId, CheckStatus, InstallResult } from './api.ts';
import { type HostPlatform, type Installer, installerFor, installView, type PinnedInstall } from './install.ts';

export async function runDoctor(): Promise<Check[]> {
  // What was installed since Fluxon started, by any means, is found without a restart.
  await refreshWindowsEnv();

  const { apps, pin } = openProject();
  const needs = needsOf(apps);
  const [local, mac, managers, fvm] = await Promise.all([localChecks(needs, pin), macChecks(needs, pin), packageManagers(), fvmFor(pin)]);

  // What isn't OK says how it would be installed, worked out again when Install is pressed.
  return [...local, ...mac].map((check) => {
    const installer =
      check.status === 'ok' ? undefined : installerFor(check.id, managers.local, managers.macBrew, fvm, { sdkUnlicensed: check.id === 'macAndroidSdk' && check.status === 'warn' });

    return installer ? { ...check, install: installView(installer) } : check;
  });
}

const platform = (): HostPlatform => (process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux');

/** winget here on Windows, Homebrew here on a Mac, and Homebrew on the Mac. */
async function packageManagers(): Promise<{ readonly local: { readonly platform: HostPlatform; readonly manager: boolean }; readonly macBrew: boolean }> {
  const here = platform();
  const [local, mac] = await Promise.all([
    here === 'linux' ? null : run(here === 'win32' ? 'winget' : 'brew', ['--version'], { timeoutMs: 20_000 }),
    runShellOnMac('command -v brew', { timeoutMs: 15_000 }),
  ]);

  return { local: { platform: here, manager: local?.code === 0 }, macBrew: mac.code === 0 };
}

/**
 * FVM, when the open project pins a Flutter: here, the command that runs it (on the PATH,
 * else where `dart pub global activate fvm` puts it, which Pub doesn't add to the PATH);
 * on the Mac, whether it's there. Undefined when nothing is pinned.
 */
async function fvmFor(pin: FlutterPin | undefined): Promise<PinnedInstall | undefined> {
  if (!pin) {
    return undefined;
  }

  const windows = process.platform === 'win32';
  const [onPath, mac] = await Promise.all([
    windows ? run('cmd.exe', ['/d', '/s', '/c', 'fvm --version'], { timeoutMs: 30_000 }) : run('fvm', ['--version'], { timeoutMs: 30_000 }),
    runShellOnMac('command -v fvm', { timeoutMs: 15_000 }),
  ]);
  const pub = windows ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'Pub', 'Cache', 'bin', 'fvm.bat') : join(homedir(), '.pub-cache', 'bin', 'fvm');
  const localFvm = onPath.code === 0 ? 'fvm' : existsSync(pub) ? pub : undefined;

  return { version: pin.version, ...(localFvm ? { localFvm } : {}), macFvm: mac.code === 0 };
}

/**
 * Installs what a check found missing (2026-12-02): the plan worked out here from the check
 * alone, its output to `out` line by line. A page is opened by `openPage` (the window's
 * browser, or printed by the CLI). After an install here, this process's environment is
 * read again, so the next check finds the tool without restarting Fluxon.
 */
export async function installTool(id: CheckId, out: (line: string) => void, openPage: (url: string) => void): Promise<InstallResult> {
  await refreshWindowsEnv();

  const [managers, fvm, unlicensed] = await Promise.all([
    packageManagers(),
    fvmFor(openProject().pin),
    id === 'macAndroidSdk' ? runShellOnMac(`${MacAndroidTools} [ -n "$ANDROID_HOME" ] && [ ! -d "$ANDROID_HOME/licenses" ]`, { timeoutMs: 20_000 }) : null,
  ]);
  const installer: Installer | undefined = installerFor(id, managers.local, managers.macBrew, fvm, { sdkUnlicensed: unlicensed?.code === 0 });

  if (!installer) {
    return { kind: 'none' };
  }

  if (installer.kind === 'page') {
    openPage(installer.url);

    return { kind: 'page' };
  }

  // The SDK's licenses, accepted by the person who pressed it after a confirm naming them:
  // sdkmanager asks one by one, and nothing over ssh can answer but `yes`.
  if (installer.licenses) {
    out('> sdkmanager --licenses');

    const accept =
      `${MacPath} ${MacAndroidTools} S=$(command -v sdkmanager || ls "$ANDROID_HOME"/cmdline-tools/*/bin/sdkmanager 2>/dev/null | head -1); `
      + '[ -n "$S" ] || { echo "fluxon: there is no sdkmanager on the Mac" >&2; exit 1; }; yes | "$S" --sdk_root="$ANDROID_HOME" --licenses';

    return { kind: 'run', code: await runStep({ label: 'sdkmanager', command: 'ssh', args: [...SshOptions, macHost(), accept], cwd: homedir() }, out) };
  }

  const one = async (args: readonly string[]): Promise<number> => {
    out(`> ${installer.shows ?? [installer.command, ...args].join(' ')}`);

    return installer.machine === 'mac'
      ? // NONINTERACTIVE: Homebrew never waits on a prompt nobody over ssh can answer.
        runStep({ label: 'brew', command: 'ssh', args: [...SshOptions, macHost(), `${MacPath} NONINTERACTIVE=1 ${[installer.command, ...args].map(shellQuote).join(' ')}`], cwd: homedir() }, out)
      : runStep({ label: installer.command, command: installer.command, args, cwd: homedir(), ...(installer.shell ? { shell: true } : {}) }, out);
  };
  const first = await one(installer.args);
  const code = first === 0 && installer.then ? await one(installer.then) : first;

  if (installer.machine === 'local') {
    await refreshWindowsEnv();
  }

  return { kind: 'run', code };
}

/** What the open project needs beyond what every project does. */
export interface ToolNeeds {
  /** A Flutter app: `flutter` here for its Android builds and for making one. */
  readonly flutter: boolean;

  /** A Flutter app with an iOS side: `flutter build ios --config-only` runs on the Mac. */
  readonly macFlutter: boolean;

  /** An Expo, React Native or Flutter app with an iOS side: its build runs `pod install`. */
  readonly macPods: boolean;

  /** An app with Maestro flows (`tests:`): the Tests tool and `fluxon test` run them here. */
  readonly maestro: boolean;

  /** An app with Maestro flows and an iOS side: they run on the Mac's simulators, with Maestro and Java there. */
  readonly macMaestro: boolean;
}

export function needsOf(apps: readonly { readonly framework: Framework; readonly ios?: unknown; readonly tests?: unknown }[]): ToolNeeds {
  const flutter = apps.filter((app) => app.framework === 'flutter');

  return {
    flutter: flutter.length > 0,
    macFlutter: flutter.some((app) => app.ios !== undefined),
    macPods: apps.some((app) => app.ios !== undefined && (app.framework === 'expo' || app.framework === 'react-native' || app.framework === 'flutter')),
    maestro: apps.some((app) => app.tests !== undefined),
    macMaestro: apps.some((app) => app.tests !== undefined && app.ios !== undefined),
  };
}

/**
 * The open project's apps: its fluxon.yaml's, else what `init` would find (Orbit's
 * client/app.json). None when there's no project, as for `fluxon doctor` outside one.
 * `pin` is the Flutter version its first pinned Flutter app pins (flutterSdk.ts).
 */
function openProject(): { readonly apps: readonly { readonly framework: Framework; readonly root: string; readonly ios?: unknown; readonly tests?: unknown }[]; readonly pin?: FlutterPin } {
  try {
    const root = repoRoot();
    const file = findProjectFile(root);
    const dir = file ? dirname(file) : root;
    const apps = file ? (readProject(file).project?.apps ?? []) : detectApps(root);
    const pin = apps
      .filter((app) => app.framework === 'flutter')
      .map((app) => flutterPin(join(dir, app.root), dir))
      .find((found) => found !== undefined);

    return pin ? { apps, pin } : { apps };
  } catch {
    return { apps: [] };
  }
}

/** A tool found, or not: missing when the project needs it, otherwise only noted. */
export function toolCheck(machine: MachineId, id: CheckId, version: string | undefined, needed: boolean): Check {
  const status: CheckStatus = version !== undefined ? 'ok' : needed ? 'missing' : 'optional';

  return version ? { machine, id, status, value: version } : { machine, id, status };
}

/** The version in a tool's `--version` output: undefined when it didn't run, '' when it ran but said none. */
export function versionIn(id: 'git' | 'node' | 'gh' | 'flutter' | 'pods', code: number, output: string): string | undefined {
  if (code !== 0) {
    return undefined;
  }

  switch (id) {
    case 'git':
      return /git version (\S+)/.exec(output)?.[1] ?? '';
    case 'node':
      return /^v?(\d+\.\d+\.\d+)/m.exec(output.trim())?.[1] ?? '';
    case 'gh':
      return /gh version (\S+)/.exec(output)?.[1] ?? '';
    case 'flutter': {
      // `--machine` prints JSON, after any line of Flutter's own about upgrading.
      try {
        return String((JSON.parse(output.slice(output.indexOf('{'))) as { frameworkVersion?: unknown }).frameworkVersion ?? '');
      } catch {
        return /Flutter (\d+\.\d+\.\d+)/.exec(output)?.[1] ?? '';
      }
    }
    case 'pods':
      return /^(\d+\.\d+\.\d+)/m.exec(output.trim())?.[1] ?? '';
  }
}

// Flutter is a batch file on Windows, which only a shell runs. Its first run in a while
// checks for updates, so it gets longer than the rest. A pinned SDK's runs as .\flutter.bat
// from its own bin folder, so its path is never quoted through cmd. (Named, not searched:
// Node turns off cmd's current-folder search, and a bare flutter found the PATH's 3.50.1.)
const flutterVersion = (pinned?: string) =>
  process.platform === 'win32'
    ? run('cmd.exe', ['/d', '/s', '/c', `${pinned ? '.\\flutter.bat' : 'flutter'} --version --machine`], { timeoutMs: 90_000, ...(pinned ? { cwd: dirname(pinned) } : {}) })
    : run(pinned ?? 'flutter', ['--version', '--machine'], { timeoutMs: 90_000 });

/** What a pinned SDK that isn't installed reports, without running anything. */
const NotRun = { code: -1, stdout: Buffer.alloc(0), stderr: '' };

/** A Flutter check, saying which version it looked for when the project pins one. */
const flutterCheck = (machine: MachineId, id: 'flutter' | 'macFlutter', code: number, output: string, needed: boolean, pin: FlutterPin | undefined): Check => {
  const check = toolCheck(machine, id, versionIn('flutter', code, output), needed);

  return pin ? { ...check, pinned: pin.version } : check;
};

/** Where the Mac's iOS build script looks for Flutter (iosBuild.ts), so the doctor finds the same one. */
const MacFlutterPath = 'for d in "$HOME/development/flutter/bin" "$HOME/flutter/bin" "$HOME/fvm/default/bin"; do [ -d "$d" ] && PATH="$PATH:$d"; done;';

async function localChecks(needs: ToolNeeds, pin: FlutterPin | undefined): Promise<Check[]> {
  const machine: MachineId = 'local';
  const pinned = pin ? pinnedFlutter(pin, process.env, process.platform, homedir()) : undefined;
  const [adb, emulator, avds, keylo, git, node, gh, flutter, maestro] = await Promise.all([
    adbVersion(machine),
    run(localEmulator(), ['-version'], { timeoutMs: 15_000 }),
    listAvds(machine),
    findKeylo(true),
    run('git', ['--version'], { timeoutMs: 15_000 }),
    run('node', ['--version'], { timeoutMs: 15_000 }),
    run('gh', ['--version'], { timeoutMs: 15_000 }),
    pin && !pinned ? NotRun : flutterVersion(pinned),
    maestroVersion(maestroCommand(process.env, homedir(), process.platform)),
  ]);
  const ghVersion = versionIn('gh', gh.code, text(gh));

  const emulatorVersion = /version\s+([\d.]+)/i.exec(text(emulator))?.[1];

  return [
    adb ? { machine, id: 'adb', status: 'ok', value: adb } : { machine, id: 'adb', status: 'missing' },
    emulator.code === 0
      ? { machine, id: 'emulator', status: 'ok', value: emulatorVersion }
      : { machine, id: 'emulator', status: 'missing' },
    { machine, id: 'avds', status: avds.length > 0 ? 'ok' : 'warn', value: String(avds.length) },
    keyloCheck(keylo),
    // Every build pulls and pushes with git, and runs Fluxon's helper scripts under node.
    toolCheck(machine, 'git', versionIn('git', git.code, text(git)), true),
    toolCheck(machine, 'node', versionIn('node', node.code, text(node)), true),
    // The GitHub tab and a new project's repository need gh; builds don't.
    ghVersion !== undefined ? { machine, id: 'gh', status: 'ok', value: ghVersion } : { machine, id: 'gh', status: 'warn' },
    flutterCheck(machine, 'flutter', flutter.code, text(flutter), needs.flutter, pin),
    // Device tests (maestro.ts): needed only by a project whose apps have `tests:`.
    toolCheck(machine, 'maestro', maestro.code === 0 ? (/(\d+\.\d+\.\d+)/.exec(text(maestro))?.[1] ?? '') : undefined, needs.maestro),
  ];
}

// Maestro is a batch file on Windows, run as flutter's is: by name from its own folder, so
// a path with a space (a home folder's) never goes through cmd's quoting.
const maestroVersion = (command: string) =>
  process.platform === 'win32'
    ? run('cmd.exe', ['/d', '/s', '/c', `${command === 'maestro' ? 'maestro' : '.\\maestro.bat'} --version`], { timeoutMs: 60_000, env: MaestroEnv, ...(command === 'maestro' ? {} : { cwd: dirname(command) }) })
    : run(command, ['--version'], { timeoutMs: 60_000, env: MaestroEnv });

/**
 * Keylo on this PC (2026-11-30): it holds the signing keys and the App Store Connect key
 * fluxon.yaml names, and every build that needs one reads it here, iOS ones included,
 * so the Mac needs none. Too old a Keylo counts as missing, its version shown.
 */
export function keyloCheck(keylo: KeyloFound): Check {
  const machine: MachineId = 'local';

  if (keylo.ok) {
    return { machine, id: 'keylo', status: 'ok', value: keylo.version };
  }

  return keylo.old ? { machine, id: 'keylo', status: 'missing', value: keylo.old.version } : { machine, id: 'keylo', status: 'missing' };
}

async function macChecks(needs: ToolNeeds, pin: FlutterPin | undefined): Promise<Check[]> {
  const machine: MachineId = 'mac';
  const ssh = await runShellOnMac('true', { timeoutMs: 15_000 });

  if (ssh.code !== 0) {
    return [{ machine, id: 'ssh', status: 'missing', value: ssh.stderr.trim().split(/\r?\n/).at(-1) }];
  }

  // Unquoted on purpose so `~` expands; `macCheckout()` only ever returns a path that is safe so.
  // This project's own checkout (Settings → This project). One with none there is a
  // warning saying so (`hintNotSet`), never checked against another project's folder.
  const repoPath = macCheckout();
  const [xcode, simulators, adb, repo, flutter, pods, android, maestro] = await Promise.all([
    runOn(machine, 'xcodebuild', ['-version'], { timeoutMs: 20_000 }),
    listSimulators().catch(() => null),
    adbVersion(machine),
    repoPath === undefined ? null : runShellOnMac(`test -d ${repoPath}/.git`, { timeoutMs: 15_000 }),
    runShellOnMac(
      pin && needs.macFlutter
        ? `${macPinnedFlutter(pin.version)} [ -n "$F" ] && "$F/flutter" --version --machine 2>/dev/null`
        : `${MacFlutterPath} flutter --version --machine 2>/dev/null`,
      { timeoutMs: 90_000 },
    ),
    runShellOnMac('pod --version', { timeoutMs: 30_000 }),
    // What an Android build on the Mac needs (macAndroid.ts), found as its script finds it.
    runShellOnMac(
      `${MacAndroidTools} printf 'java=%s\\n' "$([ -n "$JAVA_HOME" ] && "$JAVA_HOME/bin/java" -version 2>&1 | head -1)"; `
        + `printf 'sdk=%s\\n' "$ANDROID_HOME"; [ -n "$ANDROID_HOME" ] && [ -d "$ANDROID_HOME/licenses" ] && echo licenses=yes`,
      { timeoutMs: 30_000 },
    ),
    // Maestro for the iOS simulators (maestro.ts MacMaestro), with the Java it runs on: a first run is slow.
    runShellOnMac(`${MacMaestro} "$M" --version 2>/dev/null`, { timeoutMs: 90_000 }),
  ]);
  const androidOut = text(android);
  const java = /^java=.*?"?(\d+(?:\.\d+)*)/m.exec(androidOut)?.[1];
  const sdk = /^sdk=(.+)$/m.exec(androidOut)?.[1]?.trim();
  const licensed = /^licenses=yes$/m.test(androidOut);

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
    repo === null
      ? { machine, id: 'macRepo', status: 'warn' }
      : repo.code === 0
        ? { machine, id: 'macRepo', status: 'ok', value: repoPath }
        : { machine, id: 'macRepo', status: 'missing', value: repoPath },
    flutterCheck(machine, 'macFlutter', flutter.code, text(flutter), needs.macFlutter, needs.macFlutter ? pin : undefined),
    toolCheck(machine, 'macPods', versionIn('pods', pods.code, text(pods)), needs.macPods),
    // Only an Android build on the Mac uses these, so their absence is never something to fix.
    // Maestro runs on Java too, so tests on the simulators make it needed.
    java ? { machine, id: 'macJava', status: 'ok', value: java } : { machine, id: 'macJava', status: needs.macMaestro ? 'missing' : 'optional' },
    toolCheck(machine, 'macMaestro', maestro.code === 0 ? (/(\d+\.\d+\.\d+)/.exec(text(maestro))?.[1] ?? '') : undefined, needs.macMaestro),
    sdk && licensed ? { machine, id: 'macAndroidSdk', status: 'ok', value: sdk } : sdk ? { machine, id: 'macAndroidSdk', status: 'warn', value: sdk } : { machine, id: 'macAndroidSdk', status: 'optional' },
  ];
}
