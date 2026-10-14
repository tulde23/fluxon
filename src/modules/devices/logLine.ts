/**
 * One line of a device log, read into columns, and its message into coloured runs.
 *
 * The Logs tab used to print each line as it came and colour the whole line by
 * level, so a `[native] sent 1 fix(es)` and the error two lines later looked alike
 * until read word by word (2026-10-14). Pure and free of Node and React, so the
 * window draws it and the tests pin it.
 */

/** logcat's levels, least to most severe. `A` (assert) is drawn as fatal. */
export const Levels = ['V', 'D', 'I', 'W', 'E', 'F'] as const;
export type Level = (typeof Levels)[number];

export const severity = (level: Level) => Levels.indexOf(level);

export interface LogEntry {
  /** HH:MM:SS.mmm on the device's clock, or empty when the line had none. */
  readonly time: string;
  readonly level: Level | null;
  readonly pid?: number;
  readonly tag: string;
  readonly message: string;

  /** The line as it arrived, for Copy and Save. */
  readonly raw: string;

  /** logcat's own `--------- beginning of main`, kept but drawn quietly. */
  readonly meta?: boolean;
}

/**
 * `logcat -v threadtime`: `10-14 09:01:12.403 12206 12266 I OrbitReporter: sent …`.
 *
 * The tag ends at a colon followed by a space (or the line's end), never at the first
 * colon: React Native's own tag is `unknown:ReactNative`, and splitting there showed
 * every JavaScript error as tag `unknown`, message `ReactNative: …` (2026-10-14).
 */
const Threadtime = /^\d\d-\d\d (\d\d:\d\d:\d\d\.\d{3})\s+(\d+)\s+\d+\s+([VDIWEFA])\s+(.*?)\s*:(?: (.*)|)$/;

/** `log stream --style compact`: `2026-10-14 09:01:12.403 Df Orbit[1234:5678] …`. */
const Compact = /^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d\.\d{3})\S*\s+(Df|Db|I|E|F|Fa|A)\s+([^[\s]+)\[(\d+):\w+\]\s?(.*)$/;

const CompactLevels: Record<string, Level> = { Df: 'I', I: 'I', Db: 'D', E: 'E', F: 'F', Fa: 'F', A: 'F' };

export function parseLogLine(raw: string): LogEntry {
  const android = Threadtime.exec(raw);

  if (android) {
    const [, time, pid, level, tag, message] = android;

    return { time: time!, pid: Number(pid), level: level === 'A' ? 'F' : (level as Level), tag: tag!.trim(), message: message ?? '', raw };
  }

  const ios = Compact.exec(raw);

  if (ios) {
    const [, time, type, process, pid, rest] = ios;
    // `[subsystem:category]` leads an os_log line; the category is the useful tag.
    const scoped = /^\[[^:\]]+:([^\]]+)\]\s?(.*)$/.exec(rest!);

    return {
      time: time!,
      pid: Number(pid),
      level: CompactLevels[type!] ?? 'I',
      tag: scoped ? scoped[1]! : process!,
      message: scoped ? scoped[2]! : rest!,
      raw,
    };
  }

  return { time: '', level: null, tag: '', message: raw, raw, meta: raw.startsWith('--------- ') };
}

/** What a run of a message is, for its colour. Plain text is `text`. */
export type RunKind = 'text' | 'native' | 'number' | 'key' | 'string' | 'url' | 'bad' | 'good' | 'state';

export interface Run {
  readonly text: string;
  readonly kind: RunKind;
}

/*
 * One pass over the message, first match wins at each position, so a URL's digits stay
 * the URL's and "unavailable" is not "available". The words are what Orbit's own logs
 * say: the reporter's `sent`, `failed`, `unavailable`, the cadences.
 */
const Runs = new RegExp(
  [
    String.raw`(?<url>\bhttps?://[^\s"')\]]+)`,
    String.raw`(?<native>\[native\])`,
    String.raw`(?<string>"[^"]*"|'[^']*')`,
    String.raw`(?<key>\b[A-Za-z_][\w.-]*(?==))`,
    String.raw`(?<bad>\b(?:unavailable|failed|failure|failing|error|errors|exception|refused|denied|timed out|timeout|crash(?:ed)?|killed|SIGKILL|unauthori[sz]ed|not found)\b)`,
    String.raw`(?<good>\b(?:sent|succeeded|success|connected|granted|delivered|resumed|available)\b)`,
    String.raw`(?<state>\b(?:still|moving|driving|cadence)\b)`,
    String.raw`(?<number>[-+]?\b\d+(?:[.:]\d+)*(?:ms|s|m|h|min|KB|KiB|MB|MiB|GB|%|m\/s|km)?\b)`,
  ].join('|'),
  'gi',
);

export function colourise(message: string): Run[] {
  const runs: Run[] = [];
  let at = 0;

  for (const match of message.matchAll(Runs)) {
    const index = match.index ?? 0;
    const kind = (Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)?.[0] ?? 'text') as RunKind;

    if (index > at) {
      runs.push({ text: message.slice(at, index), kind: 'text' });
    }

    runs.push({ text: match[0], kind });
    at = index + match[0].length;
  }

  if (at < message.length) {
    runs.push({ text: message.slice(at), kind: 'text' });
  }

  return runs;
}

/** The tags seen most, for the tag chips: `limit` of them, most first, then by name. */
export function topTags(entries: readonly LogEntry[], limit: number): { tag: string; count: number }[] {
  const counts = new Map<string, number>();

  for (const entry of entries) {
    if (entry.tag) {
      counts.set(entry.tag, (counts.get(entry.tag) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}
