/**
 * Why a build failed, read out of its log (2026-12-11), so the console can say it in a card
 * instead of handing over twenty thousand lines: a failed TestFlight's reason was somewhere in
 * an xcodebuild log, behind the History page.
 *
 * In order, the first that a log holds:
 *   1. a store's refusal (Play's, App Store Connect's ITMS errors, Fluxon's own upload line);
 *   2. Gradle's "* What went wrong:" block, up to "* Try:";
 *   3. the error lines the console paints red (lineTone.ts: clang and swiftc, javac, Kotlin,
 *      xcodebuild, ld, Expo, CocoaPods), without the markers that only say a build failed;
 *   4. otherwise the last lines the build printed, marked as a guess.
 * Pure and Node-free: History keeps the result with the build, and the window reads it too.
 */
import { stepName } from './api.ts';
import { lineTone } from './lineTone.ts';

export interface FailureReason {
  /** The one line that says it. */
  readonly headline: string;

  /** What follows it: the rest of Gradle's block, further errors, or the last lines. */
  readonly details: readonly string[];

  /** The last step Fluxon announced before it failed. */
  readonly step?: string;

  /** No line said why: these are the log's last lines. */
  readonly guess?: boolean;
}

/** Most lines a reason carries, and how long any one may be (a compiler line can be a screen wide). */
const MaxDetails = 8;
const MaxWidth = 300;

const clean = (line: string): string => {
  // eslint-disable-next-line no-control-regex
  const plain = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').trimEnd();

  return plain.length > MaxWidth ? `${plain.slice(0, MaxWidth - 1)}…` : plain;
};

/** Lines that only announce a failure, which the reason is never made of. */
const Markers = [/^FAILURE: Build failed/, /^BUILD FAILED/, /^\* What went wrong:/, /\*\* [A-Z ]+FAILED \*\*/, /^> Task \S+ FAILED$/, /^\* Try:/];

/** Store refusals, in the words Fluxon's scripts and the stores print. */
const Refusals = [/(?:Play refused|couldn't reach Play): .+/, /ERROR ITMS-\d+: .+/, /^fluxon: the upload failed.*/, /Error uploading .+/, /^\*\*\* Error: .+/];

function gradleBlock(lines: readonly string[]): string[] | undefined {
  const start = lines.findIndex((line) => /^\* What went wrong:/.test(line));

  if (start < 0) {
    return undefined;
  }

  const block: string[] = [];

  for (const line of lines.slice(start + 1)) {
    if (/^\* (Try|Exception is|Get more help):/.test(line) || /^BUILD FAILED/.test(line)) {
      break;
    }

    if (line.trim() !== '' || block.length > 0) {
      block.push(line.trim());
    }
  }

  const trimmed = block.join('\n').trim().split('\n');

  return trimmed[0] ? trimmed : undefined;
}

export function failureReason(raw: readonly string[]): FailureReason | undefined {
  const lines = raw.map(clean);
  const steps = lines.flatMap((line) => stepName(line) ?? []);
  const step = steps.at(-1);
  const at = step ? { step } : {};
  const reason = (found: readonly string[], guess = false): FailureReason => ({ headline: found[0]!.trim(), details: found.slice(1, MaxDetails + 1).map((line) => line.trim()), ...at, ...(guess ? { guess } : {}) });

  for (const pattern of Refusals) {
    const refused = lines.map((line) => pattern.exec(line)?.[0]).filter((line): line is string => Boolean(line));

    if (refused.length > 0) {
      return reason([...new Set(refused)]);
    }
  }

  const gradle = gradleBlock(lines);

  if (gradle) {
    return reason(gradle);
  }

  const errors = [...new Set(lines.filter((line) => lineTone(line).tone === 'error' && !Markers.some((marker) => marker.test(line))).map((line) => line.trim()))];

  if (errors.length > 0) {
    return reason(errors);
  }

  const last = lines.filter((line) => line.trim() !== '' && lineTone(line).tone !== 'noise').slice(-6);

  return last.length > 0 ? reason([...last].reverse().slice(0, 1).concat(last.slice(0, -1)), true) : undefined;
}
