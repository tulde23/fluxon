/**
 * The arithmetic of a recording and a walkthrough cut from it (2026-12-10), apart from the
 * player so it can be tested without a window: where a step sits on the timeline, which
 * stretches a walkthrough plays, and the library's days.
 */

/** A wait longer than this is cut to `KeepEitherSide` at each end when asked. */
export const LongWaitMs = 2_000;
export const KeepEitherSide = 1_000;

/** A time on a recording, as `m:ss`. */
export const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** Takes `[a, b)` out of a list of stretches. */
function without(stretches: readonly (readonly [number, number])[], a: number, b: number): [number, number][] {
  return stretches.flatMap(([start, end]): [number, number][] => {
    if (b <= start || a >= end) {
      return [[start, end]];
    }

    return [...(a > start ? [[start, a] as [number, number]] : []), ...(b < end ? [[b, end] as [number, number]] : [])];
  });
}

/**
 * The stretches a walkthrough plays, in ms on the timeline, from step `from` to the end of
 * step `to`: whole, or with each long wait cut to a second either side; and with every step
 * `skip` marks left out (a failed step that was retried: from it to the next step).
 */
export function cutStretches(offsets: readonly number[], from: number, to: number, end: number, shorten: boolean, skip: readonly boolean[] = []): [number, number][] {
  const start = offsets[from] ?? 0;
  const stop = offsets[to + 1] ?? end;
  let kept: [number, number][];

  if (!shorten) {
    kept = [[start, stop]];
  } else {
    const marks = [...offsets.slice(from, to + 1), stop];

    kept = [];

    for (let index = 0; index < marks.length - 1; index += 1) {
      const a = marks[index]!;
      const b = marks[index + 1]!;

      if (b - a > LongWaitMs) {
        kept.push([a, a + KeepEitherSide], [b - KeepEitherSide, b]);
      } else {
        kept.push([a, b]);
      }
    }
  }

  for (let index = from; index <= to; index += 1) {
    if (skip[index]) {
      kept = without(kept, offsets[index] ?? 0, offsets[index + 1] ?? end);
    }
  }

  // Touching stretches become one, so the video doesn't stop to seek where it needn't.
  return kept
    .filter(([a, b]) => b > a)
    .reduce<[number, number][]>((joined, each) => {
      const last = joined.at(-1);

      if (last && each[0] - last[1] < 50) {
        last[1] = each[1];
      } else {
        joined.push([each[0], each[1]]);
      }

      return joined;
    }, []);
}

/** How long a list of stretches plays. */
export const playLength = (stretches: readonly (readonly [number, number])[]): number => stretches.reduce((sum, [a, b]) => sum + (b - a), 0);

/** Where on the timeline a walkthrough is `elapsed` ms in, through its stretches; null once it's past them all. */
export function positionAt(stretches: readonly (readonly [number, number])[], elapsed: number): number | null {
  let passed = 0;

  for (const [a, b] of stretches) {
    if (elapsed < passed + (b - a)) {
      return a + Math.max(0, elapsed - passed);
    }

    passed += b - a;
  }

  return null;
}

/** The moment a step's picture is taken: once it's had its effect, just before the next one, at most 1.5 s on. */
export const stepPictureAt = (offsets: readonly number[], index: number, end: number): number =>
  Math.max(0, Math.min((offsets[index + 1] ?? end) - 200, (offsets[index] ?? 0) + 1_500));

/** Times along stretches, one every `everyMs`, for a GIF's frames. */
export function sampleTimes(stretches: readonly (readonly [number, number])[], everyMs: number): number[] {
  const times: number[] = [];

  for (const [a, b] of stretches) {
    for (let at = a; at < b; at += everyMs) {
      times.push(at);
    }
  }

  return times;
}

/** A day a capture was made, as the library heads it: today, yesterday, or its date. */
export type Day = { readonly kind: 'today' | 'yesterday' } | { readonly kind: 'date'; readonly date: string };

const localDate = (time: number) => {
  const date = new Date(time);

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/** Items grouped by the local day they were made, newest day first, in the order given within a day. */
export function groupByDay<T extends { readonly at: string }>(items: readonly T[], now: number = Date.now()): { readonly key: string; readonly day: Day; readonly items: T[] }[] {
  const today = localDate(now);
  const yesterday = localDate(now - 86_400_000);
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const time = Date.parse(item.at);
    const key = Number.isFinite(time) ? localDate(time) : '0000-00-00';

    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([key, list]) => ({ key, day: key === today ? { kind: 'today' as const } : key === yesterday ? { kind: 'yesterday' as const } : { kind: 'date' as const, date: key }, items: list }));
}
