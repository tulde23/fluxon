/**
 * Orbit itself on a device: which builds exist, installing one, starting and stopping
 * it, what version is on there, and why it last died.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { adbPath, adbShell, runAdb } from '../../engine/android.ts';
import { installApk, type InstallStep } from '../../engine/androidInstall.ts';
import { apkSigner, localApkSigner, sameSigner } from '../../engine/apkSigning.ts';
import { macRepo, runOn, runShellOnMac, shellQuote, text } from '../../engine/exec.ts';
import { type LocationUsers, parseLocationUsers } from '../../engine/fusedLocation.ts';
import { parseIps } from '../../engine/ipsReport.ts';
import { type InstalledApp, parseExitInfo, parsePackageInfo } from '../../engine/parse.ts';
import { repoRoot } from '../../engine/repo.ts';
import type { Device } from '../../shared/types.ts';
import { type AppAction, type Build, Bundles, type CrashReport, type Diagnostics, type DevicesConfig } from './api.ts';
import { markSaved } from './capture.ts';
import { androidBuildForm, buildFits, iosBuildForm } from './fit.ts';

const iosBundle = (device: Device) => (device.formFactor === 'watch' ? Bundles.iosWatch : Bundles.iosPhone);

const fail = (what: string, result: { code: number; stdout: Buffer; stderr: string }) => {
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || text(result).trim() || `${what} failed`);
  }
};

/** Android builds on this PC: what `orb build` publishes into dist/, then Gradle's outputs. */
export function androidBuilds(): Build[] {
  const root = repoRoot();
  const dist = join(root, 'dist');
  const found = existsSync(dist)
    ? readdirSync(dist)
        .filter((name) => /^orbit-(phone|watch)-.*\.apk$/.test(name))
        .map((name) => join(dist, name))
    : [];

  const gradle = [
    join(root, 'client', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
    join(root, 'client', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
    join(root, 'watch', 'wear', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
    join(root, 'watch', 'wear', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
  ].filter((file) => existsSync(file));

  return [...found, ...gradle].flatMap((file): Build[] => {
    const relative = file.slice(root.length + 1);
    const formFactor = androidBuildForm(relative, gradleVersionCode(file));

    return formFactor
      ? [
          {
            id: file,
            machine: 'local',
            platform: 'android',
            formFactor,
            file: relative,
            modified: statSync(file).mtime.toISOString(),

            // Only the phone's debug APK asks for Metro; the Wear app is Kotlin with no bundle.
            needsMetro: formFactor === 'phone' && /^client[\\/].*[\\/]debug[\\/]/.test(relative),
          },
        ]
      : [];
  });
}

/**
 * The versionCode Gradle wrote into `output-metadata.json` beside an APK it built, or
 * undefined for anything else (what `dist/` holds has no such file).
 */
function gradleVersionCode(apk: string): number | undefined {
  try {
    const metadata = JSON.parse(readFileSync(join(dirname(apk), 'output-metadata.json'), 'utf8')) as {
      elements?: { outputFile?: string; versionCode?: number }[];
    };

    return metadata.elements?.find((element) => element.outputFile === basename(apk))?.versionCode;
  } catch {
    return undefined;
  }
}

/**
 * Simulator builds on the Mac: Xcode's DerivedData and `orb ios build`'s own output,
 * but never `Index.noindex`, which holds the indexer's copies and not a runnable app.
 */
async function simulatorBuilds(): Promise<Build[]> {
  const result = await runShellOnMac(
    // The Mac repository path is safe unquoted (isSafeMacPath), which `~` needs to expand.
    `find ~/Library/Developer/Xcode/DerivedData ${macRepo()}/client/ios/build -maxdepth 6 `
      + String.raw`\( -name Orbit.app -o -name OrbitWatch.app \) -path '*simulator*' -not -path '*Index.noindex*' `
      + String.raw`-exec stat -f '%m %N' {} + 2>/dev/null`,
    { timeoutMs: 30_000 },
  );

  return text(result)
    .split('\n')
    .map((line) => /^(\d+) (.+)$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .flatMap((match): Build[] => {
      const path = match[2] as string;
      const formFactor = iosBuildForm(path);

      return formFactor
        ? [
            {
              id: path,
              machine: 'mac',
              platform: 'ios',
              formFactor,
              file: path.replace(/^.*\/(DerivedData|client\/ios\/build)\//, '$1/'),
              modified: new Date(Number(match[1]) * 1000).toISOString(),

              // Debug-* products load their JavaScript from Metro; Release-* carry main.jsbundle.
              needsMetro: formFactor === 'phone' && /\/Debug-iphonesimulator\//.test(path),
            },
          ]
        : [];
    });
}

/** Builds that fit a device, newest first. */
export async function listBuilds(device: Device): Promise<Build[]> {
  const all = device.platform === 'android' ? androidBuilds() : await simulatorBuilds();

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
  report: (step: InstallStep | { readonly kind: 'simulator' }) => void = () => undefined,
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
 * The key that signed the Orbit installed on an Android device, read from the tail of
 * its APK (apkSigning.ts): the path from `pm path`, the size from `stat`, then two
 * spans by `tail | head` through `exec-out`, which passes bytes untouched. A few hundred
 * kilobytes rather than the whole APK, which over a watch's Wi-Fi would take minutes.
 */
async function installedSigner(device: Device): Promise<string | null> {
  const serial = device.address ?? '';
  const where = text(await adbShell(device.machine, serial, `pm path ${shellQuote(Bundles.android)}`));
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
 * Whether a build is signed with the same key as the installed Orbit: true, false, or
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
  const pkg = shellQuote(Bundles.android);

  if (device.platform === 'android') {
    const result =
      action === 'uninstall'
        ? await runAdb(device.machine, serial, ['uninstall', Bundles.android], { timeoutMs: 60_000 })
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

  const result = await runOn('mac', 'xcrun', ['simctl', verb, serial, iosBundle(device)], { timeoutMs: 60_000 });

  // Stopping what is not running has already happened. Android's force-stop says
  // nothing in that case; simctl calls it an error, and it is not one.
  if (action === 'stop' && /found nothing to terminate/.test(result.stderr + text(result))) {
    return;
  }

  fail(action, result);
}

export async function appInfo(device: Device): Promise<InstalledApp | null> {
  if (device.platform === 'android') {
    const result = await adbShell(device.machine, device.address ?? '', `dumpsys package ${shellQuote(Bundles.android)}`);

    return parsePackageInfo(text(result)) ?? null;
  }

  const container = `$(xcrun simctl get_app_container ${shellQuote(device.address ?? '')} ${shellQuote(iosBundle(device))} 2>/dev/null)`;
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
    const result = await adbShell(device.machine, device.address ?? '', `dumpsys activity exit-info ${shellQuote(Bundles.android)}`);

    return { exits: parseExitInfo(text(result)) };
  }

  return { crashes: await simulatorCrashes(device) };
}

/** Orbit's and the watch app's report names, as the Mac writes them. */
const CrashFile = /^Orbit(Watch)?-[0-9-]+(\.ips)?$/;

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
  const result = await runShellOnMac(
    `cd ~/Library/Logs/DiagnosticReports 2>/dev/null && for f in $(ls -t | grep -E '^Orbit(Watch)?-[0-9-]+(\\.ips)?$' | head -${CrashesRead}); do echo '${Marker}' "$f"; cat "$f"; echo; done`,
    { timeoutMs: 60_000 },
  );
  const udid = (device.address ?? '').toUpperCase();

  return text(result)
    .split(`${Marker} `)
    .slice(1)
    .flatMap((chunk): CrashReport[] => {
      const split = chunk.indexOf('\n');
      const file = chunk.slice(0, split).trim();
      const summary = CrashFile.test(file) ? parseIps(chunk.slice(split + 1)) : null;

      // A report from another simulator, or one that names none, is not this device's.
      return summary && summary.simulator === udid ? [{ file, summary }] : [];
    });
}

/**
 * Copies one crash report to this PC, as the Mac wrote it. The name must be one this
 * device's list holds now, so nothing else on the Mac can be asked for.
 */
export async function saveCrash(dir: string, device: Device, file: string): Promise<string> {
  if (!CrashFile.test(file) || !(await simulatorCrashes(device)).some((crash) => crash.file === file)) {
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
 * Where invite links point: `ORBIT_WEB_URL` in `client/.env.local` if set, else the
 * production default in `client/app.config.ts`, read rather than restated so the two
 * cannot drift.
 */
export function readConfig(): DevicesConfig {
  const root = repoRoot();
  const env = join(root, 'client', '.env.local');
  const fromEnv = existsSync(env) ? /^ORBIT_WEB_URL=(.+)$/m.exec(readFileSync(env, 'utf8'))?.[1]?.trim() : undefined;
  const fromConfig = /PRODUCTION_WEB = '([^']+)'/.exec(readFileSync(join(root, 'client', 'app.config.ts'), 'utf8'))?.[1];

  return { webUrl: fromEnv || fromConfig };
}
