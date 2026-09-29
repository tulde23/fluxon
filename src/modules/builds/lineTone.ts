/**
 * What kind of line a build log line is, so the console can colour it.
 *
 * A build log is mostly one thing, and the thing is not the problem: an Xcode archive
 * is thousands of indented compiler command lines, each the width of a screen, with
 * the three lines that matter somewhere among them. Colour is what lets an eye skip
 * the rest. Pure and separate from the view, so every pattern is pinned by a test
 * against lines copied out of real logs.
 *
 * The patterns are anchored, for the reason CLAUDE.md gives under "Filter that log
 * narrowly": compiler command lines carry `error`, `failed` and `warning` as flags and
 * paths, so an unanchored match would paint every one of them red.
 */

export type Tone = 'error' | 'warning' | 'success' | 'info' | 'step' | 'noise' | 'plain';

export interface LineTone {
  readonly tone: Tone;

  /** For a step, how many leading characters are its verb, drawn stronger than the rest. */
  readonly head?: number;
}

const Errors = [
  /^[^ ]+:\d+:\d+: (fatal )?error:/, // clang and swiftc: file:line:col: error:
  /^(fatal )?error: /, // xcodebuild, clang without a location, ld
  /\*\* [A-Z ]+FAILED \*\*/, // ** ARCHIVE FAILED **
  /^[^ ]+:\d+: error:/, // javac: file:line: error:
  /^e: /, // Kotlin
  /^FAILURE: |^BUILD FAILED|^\* What went wrong:/, // Gradle
  /^> Task \S+ FAILED$/, // the Gradle task that broke
  /^\s*(✖|×|ERROR:?) /, // orb, and Expo's ERROR
  /^\[!\] .*(error|failed)/i, // CocoaPods refusing
];

const Warnings = [
  /^[^ ]+:\d+:\d+: warning:/,
  /^[^ ]+:\d+: warning:/, // javac
  /^warning: /,
  /^Deprecated Gradle features were used/,
  /^w: /, // Kotlin
  /^\s*(⚠|WARNING:?|warn\b)/, // orb, CocoaPods, npm
  /^\[!\] /, // CocoaPods advice
];

const Successes = [
  /\*\* [A-Z ]+SUCCEEDED \*\*/, // ** ARCHIVE SUCCEEDED **
  /^BUILD SUCCESSFUL/, // Gradle
  /^\s*(✔|✓) /, // orb
  /^Pod installation complete/,
];

const Infos = [/^\s*(ℹ|›|▸) /];

/**
 * The indented detail under an Xcode step: the `cd`, the response file, and the
 * compiler invocation itself, which is where the width of an Xcode log comes from.
 */
const Noises = [
  /^ {4}(cd |export |builtin-|Using response file|\/)/,
  /^\s*─{3,}\s*$/,
  /^C\/C\+\+: /, // CMake and ninja under Gradle, one line per native file
  /^Note: /, // javac's deprecation notes, repeated for every module
];

/**
 * A step: Xcode's `CompileC /path …`, `PhaseScriptExecution Name /path`, and Gradle's
 * `> Task :app:compileDebugKotlin UP-TO-DATE`. A capitalised word at column 0 followed
 * by an argument, which is the shape of every xcodebuild action.
 */
const XcodeStep = /^([A-Z][A-Za-z]{2,})\s+\S/;
const GradleTask = /^> (Task|Configure project) /;

export function lineTone(line: string): LineTone {
  if (Errors.some((pattern) => pattern.test(line))) {
    return { tone: 'error' };
  }

  if (Warnings.some((pattern) => pattern.test(line))) {
    return { tone: 'warning' };
  }

  if (Successes.some((pattern) => pattern.test(line))) {
    return { tone: 'success' };
  }

  if (Infos.some((pattern) => pattern.test(line))) {
    return { tone: 'info' };
  }

  if (Noises.some((pattern) => pattern.test(line))) {
    return { tone: 'noise' };
  }

  if (GradleTask.test(line)) {
    // The task name is the part to read; UP-TO-DATE and friends are the dim part.
    const name = /^> (Task|Configure project) \S+/.exec(line)?.[0] ?? '';

    return { tone: 'step', head: name.length };
  }

  const step = XcodeStep.exec(line);

  // Words that open ordinary prose are not steps: "In file included from …" is a
  // compiler note, and "Command exit status" is the script's footer.
  if (step && !/^(In|Command|Script|The|This|Please|Consider|Run|See)$/.test(step[1] ?? '')) {
    return { tone: 'step', head: step[1]?.length ?? 0 };
  }

  return { tone: 'plain' };
}
