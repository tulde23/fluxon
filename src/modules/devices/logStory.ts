/**
 * What a device's log says, read out of its lines (2026-12-11), as the build console's Summary
 * reads a build's (builds/buildStory.ts): the crashes first (Java's FATAL EXCEPTION with its
 * exception and top frames, a native signal, an ANR, React Native's fatal JavaScript error, an
 * iOS uncaught exception), each time the app's process changed, then errors and warnings with
 * the same message counted once, and the busiest tags. Pure and free of Node and React, so the
 * window draws it and the tests pin it.
 *
 * Every item carries `seq`, its line's number in the stream (`LogEntry.seq`), which Show in log
 * finds again.
 */
import { type LogEntry, topTags } from './logLine.ts';

export type CrashKind = 'exception' | 'native' | 'anr' | 'js' | 'uncaught';

export interface LogCrash {
  readonly kind: CrashKind;
  /** The exception or signal, one line. */
  readonly title: string;
  /** The lines under it worth reading: the cause, the top frames. */
  readonly details: readonly string[];
  readonly at: string;
  readonly seq: number;
}

export interface LogRestart {
  readonly from: number;
  readonly to: number;
  readonly at: string;
  readonly seq: number;
}

export interface LogProblem {
  readonly tag: string;
  /** The first occurrence's message, as it was. */
  readonly message: string;
  readonly count: number;
  readonly first: string;
  readonly last: string;
  readonly seq: number;
}

export interface LogStory {
  readonly lines: number;
  readonly from: string;
  readonly to: string;
  readonly crashes: readonly LogCrash[];
  readonly restarts: readonly LogRestart[];
  readonly errors: readonly LogProblem[];
  readonly warnings: readonly LogProblem[];
  readonly tags: readonly { tag: string; count: number }[];
}

/** A line of the stream, numbered. */
export type NumberedEntry = LogEntry & { readonly seq: number };

/** Java's own crash block, all under this tag. */
const RuntimeTag = 'AndroidRuntime';

/** How many lines of a crash block are kept under its title. */
const CrashDetail = 8;

/**
 * A message with what changes between repeats taken out (numbers, hex, ids in quotes kept), so
 * "retry 3 in 400 ms" and "retry 4 in 800 ms" count as one.
 */
export function messageShape(message: string): string {
  return message
    .replace(/0x[0-9a-f]+/gi, '#')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '#')
    .replace(/\d+(\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A frame of a Java stack, `at com.example.Foo.bar(Foo.kt:12)`. */
const Frame = /^\s*at\s/;

/**
 * Reads the crash block that starts at `index` (a `FATAL EXCEPTION` line): its `Process:` line
 * dropped, the exception as the title, `Caused by:` lines and the first frames as details.
 */
function javaCrash(entries: readonly NumberedEntry[], index: number): { crash: LogCrash; end: number } {
  const head = entries[index]!;
  const block: string[] = [];
  let end = index + 1;

  for (; end < entries.length && block.length < 60; end += 1) {
    const entry = entries[end]!;

    if (entry.tag !== RuntimeTag || entry.pid !== head.pid) {
      break;
    }

    block.push(entry.message);
  }

  const body = block.filter((line) => !/^Process: /.test(line));
  const title = body.find((line) => !Frame.test(line)) ?? head.message;
  const causes = body.filter((line) => /^Caused by: /.test(line));
  const frames = body.filter((line) => Frame.test(line)).slice(0, 4);

  return {
    crash: { kind: 'exception', title, details: [...causes, ...frames].slice(0, CrashDetail), at: head.time, seq: head.seq },
    end,
  };
}

/** What kind of crash a single line is, if it is one; Java's block is read by `javaCrash`. */
function lineCrash(entry: NumberedEntry): LogCrash | undefined {
  const { message, tag, time: at, seq } = entry;
  const signal = /Fatal signal \d+ \((SIG\w+)\)/.exec(message);

  if (signal) {
    return { kind: 'native', title: message.replace(/^.*?(Fatal signal)/, '$1'), details: [], at, seq };
  }

  const anr = /^ANR in (\S+)/.exec(message);

  if (anr && tag === 'ActivityManager') {
    return { kind: 'anr', title: message, details: [], at, seq };
  }

  if (/ReactNative(JS)?$/.test(tag) && (entry.level === 'E' || entry.level === 'F') && /Unhandled JS Exception|FATAL|Invariant Violation/i.test(message)) {
    return { kind: 'js', title: message, details: [], at, seq };
  }

  if (/Terminating app due to uncaught exception/.test(message)) {
    return { kind: 'uncaught', title: message.replace(/^.*?(Terminating app)/, '$1'), details: [], at, seq };
  }

  return undefined;
}

/** Counts each message once by its shape, keeping the first's words, place and times. */
function grouped(entries: readonly NumberedEntry[]): LogProblem[] {
  const groups = new Map<string, { tag: string; message: string; count: number; first: string; last: string; seq: number }>();

  for (const entry of entries) {
    const key = `${entry.tag}\u0000${messageShape(entry.message)}`;
    const known = groups.get(key);

    if (known) {
      known.count += 1;
      known.last = entry.time;
    } else {
      groups.set(key, { tag: entry.tag, message: entry.message, count: 1, first: entry.time, last: entry.time, seq: entry.seq });
    }
  }

  return [...groups.values()];
}

/**
 * The story of a stretch of log. `restarts` only for an app's own stream (`ownApp`): across a
 * whole device every app has its own process id, so a change means nothing there.
 */
export function logStory(entries: readonly NumberedEntry[], ownApp: boolean): LogStory {
  const crashes: LogCrash[] = [];
  const restarts: LogRestart[] = [];
  const crashLines = new Set<number>();
  let lastPid: number | undefined;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;

    if (ownApp && entry.pid !== undefined) {
      if (lastPid !== undefined && entry.pid !== lastPid) {
        restarts.push({ from: lastPid, to: entry.pid, at: entry.time, seq: entry.seq });
      }

      lastPid = entry.pid;
    }

    if (entry.tag === RuntimeTag && /^FATAL EXCEPTION/.test(entry.message)) {
      const { crash, end } = javaCrash(entries, index);

      crashes.push(crash);

      for (let line = index; line < end; line += 1) {
        crashLines.add(line);
      }

      continue;
    }

    const crash = lineCrash(entry);

    if (crash) {
      crashes.push(crash);
      crashLines.add(index);
    }
  }

  // A crash's own lines are the crash, not errors besides it.
  const rest = entries.filter((_, index) => !crashLines.has(index));
  const byCount = (a: LogProblem, b: LogProblem) => b.count - a.count || a.seq - b.seq;
  const timed = entries.filter((entry) => entry.time);

  return {
    lines: entries.length,
    from: timed[0]?.time ?? '',
    to: timed.at(-1)?.time ?? '',
    crashes,
    restarts,
    errors: grouped(rest.filter((entry) => entry.level === 'E' || entry.level === 'F')).sort(byCount),
    warnings: grouped(rest.filter((entry) => entry.level === 'W')).sort(byCount),
    tags: topTags(entries, 6),
  };
}
