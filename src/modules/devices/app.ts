/**
 * The tab's app on a device: which builds exist, installing one, starting and stopping
 * it, what version is on there, and why it last died. Which app, and every id it goes by,
 * is the tab's fluxon.yaml's (projectApps.ts, 2026-12-01); it was Orbit's, by constants.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { adbPath, adbShell, runAdb } from '../../engine/android.ts';
import { installApk, type InstallStep } from '../../engine/androidInstall.ts';
import { apkSigner, localApkSigner, sameSigner } from '../../engine/apkSigning.ts';
import { macCheckout, runOn, runShellOnMac, shellQuote, text } from '../../engine/exec.ts';
import { deviceApp, installOnDevice, launchOnDevice, stopOnDevice, uninstallFromDevice } from '../../engine/iosDevice.ts';
import { type LocationUsers, parseLocationUsers } from '../../engine/fusedLocation.ts';
import { parseIps } from '../../engine/ipsReport.ts';
import { type InstalledApp, parseExitInfo, parsePackageInfo } from '../../engine/parse.ts';
import type { Device } from '../../shared/types.ts';
import { type AppAction, type Build, type CrashReport, type Diagnostics, type DevicesConfig } from './api.ts';
import { markSaved } from './capture.ts';
import { androidBuildApp, crashFileMatches, idBelongs, simulatorBuildLines } from './deviceApps.ts';
import { buildFits, iosTarget } from './fit.ts';
import { appOn, projectApps, SafeName, WatchCodeFloor } from './projectApps.ts';

const fail = (what: string, result: { code: number; stdout: Buffer; stderr: string }) => {
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || text(result).trim() || `${what} failed`);
  }
};

/** Every .apk under a folder, a few levels down: Gradle's `outputs/apk/<variant>/` and Flutter's `flutter-apk/`. */
function apksUnder(dir: string, depth = 3): string[] {
  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    return entry.isDirectory() ? (depth > 0 ? apksUnder(path, depth - 1) : []) : entry.name.endsWith('.apk') ? [path] : [];
  });
}

/**
 * Android builds on this PC: every APK in each of the project's apps' Gradle output
 * folders, and in `dist/`, where a project's own scripts may copy builds (Orbit's `orb`
 * does). Each is the app's whose folder holds it, and a watch's when that app is one.
 */
export function androidBuilds(): Build[] {
  const { apps, dir } = projectApps();

  if (!dir) {
    return [];
  }

  const files = [...new Set([...apps.flatMap((app) => app.android?.outputs.flatMap((out) => apksUnder(join(dir, out))) ?? []), ...apksUnder(join(dir, 'dist'), 0)])];

  return files.flatMap((file): Build[] => {
    const relative = file.slice(dir.length + 1);
    const metadata = gradleOutput(file);
    const app = androidBuildApp(apps, relative, metadata.versionCode, WatchCodeFloor);

    // Gradle says whose it is: an APK of another app's id is never offered as this one's.
    return app?.android && idBelongs(app.android.id, metadata.applicationId)
      ? [
          {
            id: file,
            machine: 'local',
            platform: 'android',
            formFactor: app.watch ? 'watch' : 'phone',
            file: relative,
            modified: statSync(file).mtime.toISOString(),

            // A debug APK of an app whose JavaScript Metro serves; a Kotlin app has none.
            needsMetro: app.android.metro && /[\\/]debug[\\/]|-debug\.apk$/.test(relative),
          },
        ]
      : [];
  });
}

/**
 * The versionCode and applicationId Gradle wrote into `output-metadata.json` beside an
 * APK it built, or neither for anything else (what `dist/` holds has no such file).
 */
function gradleOutput(apk: string): { readonly versionCode?: number; readonly applicationId?: string } {
  try {
    const metadata = JSON.parse(readFileSync(join(dirname(apk), 'output-metadata.json'), 'utf8')) as {
      applicationId?: unknown;
      elements?: { outputFile?: string; versionCode?: number }[];
    };
    const versionCode = metadata.elements?.find((element) => element.outputFile === basename(apk))?.versionCode;

    return {
      ...(versionCode !== undefined ? { versionCode } : {}),
      ...(typeof metadata.applicationId === 'string' && metadata.applicationId ? { applicationId: metadata.applicationId } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * iOS builds on the Mac: Xcode's DerivedData and `orb ios build`'s own output, but never
 * `Index.noindex`, which holds the indexer's copies and not a runnable app. A simulator's
 * are under `*-iphonesimulator`; a physical iPhone's (2026-12-22) under `*-iphoneos`, the
 * phone app only, since a watch app goes on with its phone and is found nested inside it.
 */
async function iosBuilds(target: 'simulator' | 'device'): Promise<Build[]> {
  const { apps } = projectApps();
  const names = apps.flatMap((app) => (app.ios ? [app.ios.executable, app.ios.watchExecutable] : [])).filter((name) => SafeName.test(name));
  // The project's own checkout on the Mac, when it has one: never the default's, which is another project's.
  const checkout = macCheckout();
  const roots = checkout === undefined ? [] : [...new Set(apps.flatMap((app) => (app.ios ? [app.ios.root] : [])))].filter((root) => /^[A-Za-z0-9._/-]+$/.test(root) && !root.includes('..'));

  if (names.length === 0) {
    return [];
  }

  const result = await runShellOnMac(
    // The Mac repository path is safe unquoted (isSafeMacPath), which `~` needs to expand;
    // each app's own builds are under its Xcode folder's build/ (Fluxon's, and orb's).
    // Each found is printed with its bundle id, so only this project's apps' are offered.
    `find ~/Library/Developer/Xcode/DerivedData ${roots.map((root) => `${checkout}/${root}/build`).join(' ')} -maxdepth 7 `
      + `\\( ${names.map((name) => `-name ${shellQuote(`${name}.app`)}`).join(' -o ')} \\) `
      + (target === 'simulator' ? `-path '*simulator*' ` : `-path '*-iphoneos/*' -not -path '*.app/*.app' `)
      + `-not -path '*Index.noindex*' `
      + `-exec sh -c ${shellQuote(SimulatorBuildLine)} sh {} + 2>/dev/null`,
    { timeoutMs: 30_000 },
  );

  return simulatorBuildLines(apps, text(result))
    .filter(({ form }) => target === 'simulator' || form === 'phone')
    .map(({ path, modified, app, form }): Build => ({
    id: path,
    machine: 'mac',
    platform: 'ios',
    formFactor: form,
    file: path.replace(/^.*\/(DerivedData)\//, '$1/').replace(`${checkout}/`, ''),
    modified: new Date(modified).toISOString(),

    // Debug-* products load their JavaScript from Metro; Release-* carry main.jsbundle.
    needsMetro: form === 'phone' && (app.ios?.metro ?? false) && /\/Debug-iphone(simulator|os)\//.test(path),
    iosTarget: target,
  }));
}

/** Prints each .app it's given as `<mtime> <bundle id or -> <path>` (`simulatorBuildLines`). */
const SimulatorBuildLine =
  'for a do i=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$a/Info.plist" 2>/dev/null) || i=-; '
  + 'printf "%s %s %s\\n" "$(stat -f %m "$a")" "${i:--}" "$a"; done';

/** Builds that fit a device, newest first. */
export async function listBuilds(device: Device): Promise<Build[]> {
  const all = device.platform === 'android' ? androidBuilds() : await iosBuilds(iosTarget(device));

  return all
    .filter((build) => buildFits(build, device))
    .sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * Installs a build, which must be one `listBuilds` offers for this device right now,
 * reporting each step to `report` (androidInstall.ts): the App tab's console, and the CLI.
 */
export async function install(
  device: Device,
  buildId: string,
  report: (step: InstallStep | { readonly kind: 'simulator' | 'iphone' }) => void = () => undefined,
): Promise<void> {
  const build = (await listBuilds(device)).find((candidate) => candidate.id === buildId);

  if (!build) {
    throw new Error('That build is not one offered for this device');
  }

  if (device.platform === 'android') {
    // Only a device on this PC can install (`capabilities`), since the APKs are built here.
    if (device.machine !== 'local') {
      throw new Error('Installing needs the device attached to this PC');
    }

    await installApk(adbPath('local'), device.address ?? '', build.id, report);
  } else if (device.kind === 'physical') {
    report({ kind: 'iphone' });
    await installOnDevice(device.address ?? '', build.id);
  } else {
    report({ kind: 'simulator' });
    fail('Install', await runOn('mac', 'xcrun', ['simctl', 'install', device.address ?? '', build.id], { timeoutMs: 240_000 }));
  }

  // A debug build asks for Metro at 127.0.0.1:8081 the moment it opens, and on an
  // Android device that address is only this PC's once `adb reverse` says so.
  if (build.needsMetro && device.platform === 'android' && device.machine === 'local') {
    await runAdb(device.machine, device.address ?? '', ['reverse', 'tcp:8081', 'tcp:8081']);
  }
}

/**
 * The key that signed the app installed on an Android device, read from the tail of
 * its APK (apkSigning.ts): the path from `pm path`, the size from `stat`, then two
 * spans by `tail | head` through `exec-out`, which passes bytes untouched. A few hundred
 * kilobytes rather than the whole APK, which over a watch's Wi-Fi would take minutes.
 */
async function installedSigner(device: Device): Promise<string | null> {
  const serial = device.address ?? '';
  const where = text(await adbShell(device.machine, serial, `pm path ${shellQuote(appOn(device).id)}`));
  const path = /^package:(\S*base\.apk)\s*$/m.exec(where)?.[1];

  if (!path) {
    return null;
  }

  const size = Number(text(await adbShell(device.machine, serial, `stat -c %s ${shellQuote(path)}`)).trim());

  if (!Number.isFinite(size) || size <= 0) {
    return null;
  }

  return apkSigner(size, async (offset, length) => {
    const result = await runAdb(device.machine, serial, ['exec-out', `tail -c +${offset + 1} ${shellQuote(path)} | head -c ${length}`], {
      timeoutMs: 30_000,
    });

    fail('Reading the installed APK', result);

    return result.stdout;
  });
}

/**
 * Whether a build is signed with the same key as the installed app: true, false, or
 * null when either cannot be read (nothing installed, an APK without a v2/v3 block).
 * Only the answer leaves, never a digest. The build must be one `listBuilds` offers.
 */
export async function compareSigning(device: Device, buildId: string): Promise<boolean | null> {
  const build = (await listBuilds(device)).find((candidate) => candidate.id === buildId);

  if (!build) {
    throw new Error('That build is not one offered for this device');
  }

  const [installed, offered] = await Promise.all([installedSigner(device), localApkSigner(build.id)]);

  return sameSigner(installed, offered);
}

export async function appAction(device: Device, action: AppAction): Promise<void> {
  const serial = device.address ?? '';
  const { id } = appOn(device);
  const pkg = shellQuote(id);

  if (device.platform === 'android') {
    const result =
      action === 'uninstall'
        ? await runAdb(device.machine, serial, ['uninstall', id], { timeoutMs: 60_000 })
        : await adbShell(
            device.machine,
            serial,
            {
              launch: `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`,
              stop: `am force-stop ${pkg}`,
              clear: `pm clear ${pkg}`,

              // What Android does to a process it restarts: the way to reproduce the
              // sticky restart of CLAUDE.md's "Except after a memory kill".
              crash: `am crash ${pkg}`,
            }[action],
          );

    fail(action, result);

    return;
  }

  const verb = { launch: 'launch', stop: 'terminate', uninstall: 'uninstall' }[action as 'launch' | 'stop' | 'uninstall'];

  if (!verb) {
    throw new Error(`${action} is Android only`);
  }

  // A physical iPhone or iPad (2026-12-22): devicectl, by CoreDevice's identifier.
  if (device.kind === 'physical') {
    await { launch: launchOnDevice, stop: stopOnDevice, uninstall: uninstallFromDevice }[action as 'launch' | 'stop' | 'uninstall'](serial, id);

    return;
  }

  const result = await runOn('mac', 'xcrun', ['simctl', verb, serial, id], { timeoutMs: 60_000 });

  // Stopping what is not running has already happened. Android's force-stop says
  // nothing in that case; simctl calls it an error, and it is not one.
  if (action === 'stop' && /found nothing to terminate/.test(result.stderr + text(result))) {
    return;
  }

  fail(action, result);
}

export async function appInfo(device: Device): Promise<InstalledApp | null> {
  if (device.platform === 'android') {
    const result = await adbShell(device.machine, device.address ?? '', `dumpsys package ${shellQuote(appOn(device).id)}`);

    return parsePackageInfo(text(result)) ?? null;
  }

  if (device.kind === 'physical') {
    const app = await deviceApp(device.address ?? '', appOn(device).id);

    return app ? { version: app.version, build: app.build, source: app.developer ? 'developer' : 'store' } : null;
  }

  const container = `$(xcrun simctl get_app_container ${shellQuote(device.address ?? '')} ${shellQuote(appOn(device).id)} 2>/dev/null)`;
  const result = await runShellOnMac(
    `P=${container} && [ -n "$P" ] && /usr/bin/plutil -extract CFBundleShortVersionString raw "$P/Info.plist" `
      + `&& /usr/bin/plutil -extract CFBundleVersion raw "$P/Info.plist"`,
  );
  const [version, build] = text(result).trim().split('\n');

  // A simulator only ever holds what was built and installed from a Mac.
  return result.code === 0 && version ? { version, build, source: 'simulator' } : null;
}

export async function diagnostics(device: Device): Promise<Diagnostics> {
  if (device.platform === 'android') {
    const result = await adbShell(device.machine, device.address ?? '', `dumpsys activity exit-info ${shellQuote(appOn(device).id)}`);

    return { exits: parseExitInfo(text(result)) };
  }

  return { crashes: await simulatorCrashes(device) };
}

/** A report's name, as the Mac writes it: the process, then the time. Safe to quote into a shell line. */
const CrashFile = /^[A-Za-z0-9._-]+-[0-9-]+(\.ips)?$/;

/** Whether a report is one of the tab's apps' (its phone or watch process). */
const isOwnCrash = (file: string): boolean => CrashFile.test(file) && crashFileMatches(projectApps().apps, file);

/** How many of the newest reports are read: each is a few hundred kilobytes over ssh. */
const CrashesRead = 12;

const Marker = '@@orb-crash@@';

/**
 * A simulator's crashes, newest first, each read into a summary (`engine/ipsReport.ts`).
 *
 * Simulator crashes land in the Mac's own `DiagnosticReports`, named after the process,
 * with every simulator's together; the path inside each says which simulator it was,
 * so only this device's are kept. One ssh call reads them all, divided by a marker.
 */
async function simulatorCrashes(device: Device): Promise<CrashReport[]> {
  // The newest names first, then only the app's own read: the names are chosen here, each
  // checked against CrashFile and quoted, never matched by a pattern built from a scheme.
  const listed = await runShellOnMac('cd ~/Library/Logs/DiagnosticReports 2>/dev/null && ls -t | head -400', { timeoutMs: 30_000 });
  const own = text(listed)
    .split('\n')
    .map((name) => name.trim())
    .filter(isOwnCrash)
    .slice(0, CrashesRead);

  if (own.length === 0) {
    return [];
  }

  const result = await runShellOnMac(
    `cd ~/Library/Logs/DiagnosticReports && for f in ${own.map(shellQuote).join(' ')}; do echo '${Marker}' "$f"; cat "$f"; echo; done`,
    { timeoutMs: 60_000 },
  );
  const udid = (device.address ?? '').toUpperCase();

  return text(result)
    .split(`${Marker} `)
    .slice(1)
    .flatMap((chunk): CrashReport[] => {
      const split = chunk.indexOf('\n');
      const file = chunk.slice(0, split).trim();
      const summary = isOwnCrash(file) ? parseIps(chunk.slice(split + 1)) : null;

      // A report from another simulator, or one that names none, is not this device's.
      return summary && summary.simulator === udid ? [{ file, summary }] : [];
    });
}

/**
 * Copies one crash report to this PC, as the Mac wrote it. The name must be one this
 * device's list holds now, so nothing else on the Mac can be asked for.
 */
export async function saveCrash(dir: string, device: Device, file: string): Promise<string> {
  if (!isOwnCrash(file) || !(await simulatorCrashes(device)).some((crash) => crash.file === file)) {
    throw new Error("Not one of this device's crash reports");
  }

  const result = await runShellOnMac(`cat ~/Library/Logs/DiagnosticReports/${shellQuote(file)}`, { timeoutMs: 60_000 });

  fail('Copying the report', result);
  mkdirSync(dir, { recursive: true });

  const target = join(dir, file.endsWith('.ips') ? file : `${file}.ips`);

  writeFileSync(target, result.stdout);
  markSaved(target);

  return target;
}

/** Play services' location service, whose dump holds every request and its history. */
const FusedLocationService = 'com.google.android.gms/com.google.android.location.internal.GoogleLocationManagerService';

/**
 * Who has been asking the device for its location, and when GPS ran for them.
 *
 * The device's clock is read in the same shell as the dump, in the dump's own format,
 * so a request still running has a length. The dump never leaves this function: it
 * holds the device's last positions, and only the parsed requests are returned.
 */
export async function locationUsers(device: Device): Promise<LocationUsers> {
  const result = await adbShell(
    device.machine,
    device.address ?? '',
    `date ${shellQuote('+%m-%d %H:%M:%S.000')}; dumpsys activity service ${shellQuote(FusedLocationService)}`,
  );
  fail('dumpsys', result);

  const [now, ...rest] = text(result).split(/\r?\n/);

  return parseLocationUsers(rest.join('\n'), now?.trim());
}

/**
 * What the Devices tab offers for this tab's project: its apps, as fluxon.yaml names them,
 * and the project's own links, notifications and things to type (`devices:` there). It
 * read Orbit's web address from Orbit's files until 2026-12-01.
 */
export function readConfig(): DevicesConfig {
  const { apps, extras, tests } = projectApps();

  return { apps, tests, links: extras.links, pushes: extras.pushes.map((push) => push.name), typing: extras.typing };
}

/** One of the project's notifications for a simulator, read from its file: must be JSON. */
export function pushPreset(name: string): string {
  const { extras, dir } = projectApps();
  const preset = extras.pushes.find((push) => push.name === name);

  if (!preset || !dir) {
    throw new Error('fluxon.yaml names no notification by that name');
  }

  const payload = readFileSync(join(dir, preset.file), 'utf8');

  JSON.parse(payload);

  return payload;
}
