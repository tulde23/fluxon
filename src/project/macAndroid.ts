/**
 * An Android build on the Mac (2026-12-02), for when this PC is busy: the Mac has the
 * cores, and a Gradle build there leaves this PC free for the emulator and the editor.
 *
 * ONLY THE HEAVY PART RUNS THERE
 *   The app's hooks, Expo's prebuild or Flutter's `--config-only` (with the Flutter the
 *   project pins), and Gradle. Everything that needs a key or this PC's checkout stays
 *   here, as it is for a build here (androidBuild.ts): the version code is decided and
 *   written here, and the file's text goes to the Mac with the script; the signer check,
 *   the Play upload and the push run here once the output is back.
 *
 * THE CODE IS THE COMMIT, NOT THE FILES
 *   The Mac builds its own checkout, moved onto this PC's branch first (fast-forward only,
 *   `matchMac`), and the script refuses to build any commit but this PC's. So this PC's
 *   changes must be committed and pushed; a build that would quietly leave them out is
 *   refused, or for Auto, built here. The version file the script writes is put back when
 *   it ends, so the Mac's checkout stays clean for the next pull.
 *
 * THE KEY NEVER IS AN ARGUMENT
 *   The upload key arrives as four base64 lines on ssh's stdin, into files only this user
 *   can read in the job's folder (signing-payload.cjs makes them, under `keylo run`). perl
 *   reads them into Gradle's `ORG_GRADLE_PROJECT_android.injected.signing.*` variables
 *   and execs Gradle, so they are in no process's arguments, and the folder is deleted
 *   however the script ends.
 *
 * THE OUTPUT COMES BACK
 *   The script names the APK or bundle with `OutputMarker` (its size, then its path) and the
 *   native code it holds with `AbiMarker`; this PC copies it into the same folder a build
 *   here writes, so the Devices tab installs it on this PC's emulators and phones as if it
 *   had been built here.
 */
import { shellQuote as quote } from '../engine/exec.ts';
import { macPinnedFlutter } from './flutterSdk.ts';
import { hookEnv, shellExports } from './hookEnv.ts';
import { macJsDeps } from './jsDeps.ts';
import { macFolder } from './iosBuild.ts';
import type { Hooks } from './project.ts';

/** The Mac's half of an Android plan: what its script needs to know. Paths are relative to the project. */
export interface MacAndroidSpec {
  readonly framework: string;
  readonly appRoot: string;
  readonly androidRoot: string;
  readonly task: string;
  readonly variant: 'debug' | 'release' | 'bundle';
  readonly clean: boolean;
  readonly prebuild: boolean;
  readonly hooks: Hooks;

  /** Where Gradle writes the output, and its extension. */
  readonly outputDir: string;
  readonly outputExtension: '.apk' | '.aab';

  /** The Flutter version the app pins, which the Mac must build with. */
  readonly flutterVersion?: string;

  /** The version file this PC wrote, relative to the project, sent with its text. */
  readonly versionFile?: string;

  /** Whether the upload key comes with it (four lines on stdin, into `$J/sign`). */
  readonly signed: boolean;
}

/** The files the key's four lines go into, in the order signing-payload.cjs prints them. */
export const SigningFiles = ['keystore', 'alias', 'storePassword', 'keyPassword'] as const;

/** Printed by the script for the output: `FLUXON_OUTPUT=<bytes> <path on the Mac>`. */
export const OutputMarker = 'FLUXON_OUTPUT=';

/** Printed for an APK's native code: `FLUXON_ABIS=x86_64 arm64-v8a`. */
export const AbiMarker = 'FLUXON_ABIS=';

/**
 * Java and the Android SDK on the Mac, which a non-interactive ssh session finds neither
 * of by itself: `JAVA_HOME` from macOS's own java_home, else Homebrew's openjdk (keg-only,
 * so java_home doesn't list it; it installs without sudo, which ssh can't answer), and the
 * SDK where Android Studio or Homebrew's command-line tools put it. The doctor runs the
 * same lines to check.
 */
export const MacAndroidTools =
  '[ -n "$JAVA_HOME" ] || JAVA_HOME=$(/usr/libexec/java_home 2>/dev/null); '
  + 'if [ -z "$JAVA_HOME" ]; then for d in /opt/homebrew/opt/openjdk@17 /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk /usr/local/opt/openjdk@17 /usr/local/opt/openjdk; do '
  + '[ -x "$d/libexec/openjdk.jdk/Contents/Home/bin/java" ] && { JAVA_HOME=$d/libexec/openjdk.jdk/Contents/Home; break; }; done; fi; '
  + 'if [ -z "$ANDROID_HOME" ]; then for d in "$HOME/Library/Android/sdk" /opt/homebrew/share/android-commandlinetools /usr/local/share/android-commandlinetools; do [ -d "$d" ] && { ANDROID_HOME=$d; break; }; done; fi; '
  + 'export JAVA_HOME ANDROID_HOME; ANDROID_SDK_ROOT=$ANDROID_HOME; export ANDROID_SDK_ROOT;';

/** A path under the checkout, for the script: `"$P"/android`, or `"$P"` for the root. */
const under = (root: string, path: string): string => (path === '.' || path === '' ? `"${root}"` : `"${root}"/${quote(path)}`);

/** One shell word that is safe without quotes: a Gradle task such as `:app:bundleRelease`. */
const SafeTask = /^:?[A-Za-z0-9_:.-]+$/;

/**
 * The shell script for the Mac. `checkout` is the project's folder there; `jobDir` the
 * job's own; `exitFile` where its code goes (service.ts `detachedFollow`); `commit` the
 * commit this PC is on, the only one it builds; `versionText` the version file as this
 * PC wrote it.
 */
export function macAndroidScript(
  spec: MacAndroidSpec,
  where: { readonly checkout: string; readonly jobDir: string; readonly exitFile: string; readonly path: string; readonly commit: string; readonly versionText?: string },
): string {
  if (!SafeTask.test(spec.task) || !/^[0-9a-f]{40}$/.test(where.commit)) {
    throw new Error('Not a task or a commit Fluxon would build');
  }

  const lines: string[] = [];
  const add = (...more: string[]) => lines.push(...more);
  const exports = shellExports(hookEnv('android', spec.variant, spec.variant !== 'debug'));
  const hook = (which: 'beforeBuild' | 'afterBuild') => {
    const command = spec.hooks[which];

    if (command) {
      // In the app's root, as everywhere: `$G` may not exist before the prebuild.
      add(`say "hook ${which}"`, `(${exports} cd "$A" && ${command}) || fail "the ${which} hook failed"`);
    }
  };
  const restore = spec.versionFile ? ` git -C "$P" checkout --quiet -- ${quote(spec.versionFile)} 2>/dev/null;` : '';

  add(
    '#!/bin/sh',
    where.path,
    `J=${quote(where.jobDir)}`,
    // The key goes however the script ends, the version file is put back, and the code it
    // ends with is written where the follower looks for it.
    `trap 'c=$?; rm -rf "$J/sign";${restore} echo $c > ${quote(where.exitFile)}' EXIT`,
    `say() { printf '\\nfluxon: %s\\n' "$*"; }`,
    `fail() { printf 'fluxon: %s\\n' "$*" >&2; exit 1; }`,
    'case "$LC_ALL$LC_CTYPE$LANG" in *[Uu][Tt][Ff]-8*|*[Uu][Tt][Ff]8*) ;; *) export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 ;; esac',
    `cd ${macFolder(where.checkout)} || fail "no checkout at ${where.checkout.replace(/"/g, '')} on this Mac"`,
    'P=$(pwd)',
    `A=${under('$P', spec.appRoot)}`,
    `G=${under('$P', spec.androidRoot)}`,
    `O=${under('$P', spec.outputDir)}`,
    // Only this PC's commit: anything else would be a build of code nobody asked for.
    'AT=$(git rev-parse HEAD 2>/dev/null)',
    `[ "$AT" = ${where.commit} ] || fail "this Mac's checkout is at $(printf %.10s "$AT"), not ${where.commit.slice(0, 10)}, the commit this PC is on"`,
    MacAndroidTools,
    '[ -n "$JAVA_HOME" ] || fail "there is no Java on this Mac. Install a JDK (brew install openjdk@17); Fluxon Doctor\'s Install does it."',
    '[ -n "$ANDROID_HOME" ] || fail "there is no Android SDK on this Mac. Install Android Studio, or the command-line tools (brew install --cask android-commandlinetools), and accept the licenses with sdkmanager --licenses."',
    'echo "fluxon: building $(git log -1 --format=\'%h %s\') with $("$JAVA_HOME/bin/java" -version 2>&1 | head -1)"',
  );

  if (spec.versionFile && where.versionText !== undefined) {
    add(
      'say "version code from this PC"',
      `printf %s ${quote(Buffer.from(where.versionText, 'utf8').toString('base64'))} | base64 --decode > "$P"/${quote(spec.versionFile)} || fail "could not write ${spec.versionFile.replace(/"/g, '')}"`,
    );
  }

  // A JavaScript app's packages, when missing or older than its lockfile (jsDeps.ts).
  if (spec.framework === 'expo' || spec.framework === 'react-native') {
    add(macJsDeps);
  }

  hook('beforeBuild');

  if (spec.framework === 'flutter') {
    if (spec.flutterVersion) {
      add(
        macPinnedFlutter(spec.flutterVersion),
        '[ -n "$F" ] || fail "Flutter $V, which this project pins, is not installed on this Mac. Run fvm install $V there."',
        'PATH="$F:$PATH"; export PATH',
      );
    } else {
      add(
        'for d in "$HOME/development/flutter/bin" "$HOME/flutter/bin" "$HOME/fvm/default/bin"; do [ -d "$d" ] && PATH="$PATH:$d"; done; export PATH',
        'command -v flutter >/dev/null 2>&1 || fail "Flutter is not on this Mac\'s PATH (looked in Homebrew, ~/development/flutter and ~/flutter)"',
      );
    }

    add(
      ...(spec.clean ? ['say "flutter clean"', '(cd "$A" && flutter clean) || fail "flutter clean failed"'] : []),
      'say "flutter config"',
      `(cd "$A" && flutter build apk ${spec.variant === 'debug' ? '--debug' : '--release'} --config-only) || fail "flutter build apk --config-only failed"`,
    );
  } else if (spec.framework === 'expo') {
    add(
      `if ${spec.clean || spec.prebuild ? 'true' : 'false'} || [ ! -f "$G/gradlew" ]; then`,
      '  say "prebuild"',
      `  (cd "$A" && npx expo prebuild --platform android --no-install${spec.clean ? ' --clean' : ''}) || fail "expo prebuild failed"`,
      'fi',
    );
  }

  add(
    '[ -f "$G/gradlew" ] || fail "there is no Gradle project at $G: no gradlew"',
    'say "gradle"',
    ': > "$J/start"',
  );

  // gradlew through bash, never sh: a wrapper committed from Windows may have lost its execute
  // bit, and where sh is dash (Linux, or a Mac set that way) it drops the signing variables,
  // whose names have dots, before Gradle starts. bash keeps them; macOS always has it.
  const gradle = `/bin/bash ./gradlew ${spec.task} --console=plain`;

  add(
    spec.signed
      ? `(cd "$G" && perl -e 'sub r { open(my $f, "<", $_[0]) or die "no $_[0]\\n"; local $/; my $v = <$f>; $v } my $d = shift; `
        + `$ENV{"ORG_GRADLE_PROJECT_android.injected.signing.store.file"} = "$d/keystore"; `
        + `$ENV{"ORG_GRADLE_PROJECT_android.injected.signing.key.alias"} = r("$d/alias"); `
        + `$ENV{"ORG_GRADLE_PROJECT_android.injected.signing.store.password"} = r("$d/storePassword"); `
        + `$ENV{"ORG_GRADLE_PROJECT_android.injected.signing.key.password"} = r("$d/keyPassword"); exec @ARGV or die' "$J/sign" ${gradle}) || fail "gradle failed"`
      : `(cd "$G" && ${gradle}) || fail "gradle failed"`,
  );

  hook('afterBuild');

  // The newest output, fresh or (Gradle had nothing to redo) as it was.
  add(
    `F=$(ls -t "$O"/*${spec.outputExtension} 2>/dev/null | head -1)`,
    `[ -n "$F" ] || fail "the build finished, but nothing was found in ${spec.outputDir.replace(/"/g, '')}"`,
    '[ "$F" -nt "$J/start" ] || echo "fluxon: up to date: nothing had changed since $(basename "$F") was built"',
    `echo "${OutputMarker}$(wc -c < "$F" | tr -d " ") $F"`,
    ...(spec.outputExtension === '.apk' ? [`echo "${AbiMarker}$(unzip -Z1 "$F" 'lib/*' 2>/dev/null | cut -d/ -f2 | sort -u | tr '\\n' ' ')"`] : []),
  );

  return `${lines.join('\n')}\n`;
}

/** What the script said it built: the file on the Mac, its size, and its native code (APKs only). */
export interface MacOutput {
  readonly path: string;
  readonly bytes: number;
  readonly abis?: readonly string[];
}

/** Reads the output's markers out of the log's lines; the last one of each counts. */
export function macOutput(lines: readonly string[]): MacOutput | undefined {
  let output: { path: string; bytes: number } | undefined;
  let abis: string[] | undefined;

  for (const line of lines) {
    const at = line.indexOf(OutputMarker);

    if (at !== -1) {
      const match = /^(\d+) (.+)$/.exec(line.slice(at + OutputMarker.length).trim());

      output = match ? { bytes: Number(match[1]), path: match[2] as string } : output;
    }

    const abiAt = line.indexOf(AbiMarker);

    if (abiAt !== -1) {
      abis = line.slice(abiAt + AbiMarker.length).trim().split(/\s+/).filter(Boolean);
    }
  }

  return output ? { ...output, ...(abis ? { abis } : {}) } : undefined;
}

/**
 * When an APK can't install on an x86_64 emulator, which is what this PC's are: it carries
 * native code, and none of it for x86_64. An APK with no native code installs anywhere.
 */
export const missesEmulator = (abis: readonly string[] | undefined): boolean => abis !== undefined && abis.length > 0 && !abis.includes('x86_64');

/** What this PC is doing, sampled: CPU busy (0 to 1), memory in bytes, and Gradle builds Fluxon is running here. */
export interface PcLoad {
  readonly cpu: number;
  readonly freeMemory: number;
  readonly totalMemory: number;
  readonly gradleJobs: number;
}

/** CPU busier than this, sampled over a second, sends Auto's build to the Mac. */
export const BusyCpu = 0.75;

/**
 * Less free memory than this does too: Gradle and Kotlin's daemons want 2 to 4 GB. A floor,
 * never a share: a 64 GB PC with 5.6 GB free (9%) and an idle processor was called busy.
 */
export const BusyMemoryBytes = 4 * 1024 ** 3;

/** Why this PC is busy, or undefined when it isn't: a reason Auto gives for building on the Mac. */
export type BusyReason =
  | { readonly code: 'gradleRunning'; readonly values: Record<string, never> }
  | { readonly code: 'cpuBusy'; readonly values: { readonly percent: string } }
  | { readonly code: 'lowMemory'; readonly values: { readonly free: string } };

export function busyReason(load: PcLoad): BusyReason | undefined {
  if (load.gradleJobs > 0) {
    return { code: 'gradleRunning', values: {} };
  }

  if (load.cpu >= BusyCpu) {
    return { code: 'cpuBusy', values: { percent: String(Math.round(load.cpu * 100)) } };
  }

  if (load.freeMemory < BusyMemoryBytes) {
    return { code: 'lowMemory', values: { free: (load.freeMemory / 1024 ** 3).toFixed(1) } };
  }

  return undefined;
}

/** CPU busy between two `os.cpus()` samples: the share of all cores' time that wasn't idle. */
export function cpuBusy(before: readonly { readonly times: Readonly<Record<string, number>> }[], after: readonly { readonly times: Readonly<Record<string, number>> }[]): number {
  let total = 0;
  let idle = 0;

  after.forEach((core, index) => {
    const was = before[index];

    if (!was) {
      return;
    }

    const spent = Object.keys(core.times).reduce((sum, key) => sum + ((core.times[key] ?? 0) - (was.times[key] ?? 0)), 0);

    total += spent;
    idle += (core.times['idle'] ?? 0) - (was.times['idle'] ?? 0);
  });

  return total > 0 ? Math.min(1, Math.max(0, 1 - idle / total)) : 0;
}
