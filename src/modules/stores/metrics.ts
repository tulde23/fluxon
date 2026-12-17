/** How the apps are doing, as stores-metrics.cjs says it (2026-12-17). Pure: the tiles the page shows are worked out here. */
import type { StoreId } from './model.ts';

export interface Refused { readonly error: string; readonly status?: number }
export interface DayCount { readonly day: string; readonly count: number }
export interface Counted { readonly days?: readonly DayCount[]; readonly waiting?: boolean; readonly needs?: 'console' | 'analytics' }
export interface Rated { readonly rows: readonly (Readonly<Record<string, string | number | undefined>> & { readonly day: string })[] }

export interface Review {
  readonly id: string;
  readonly rating: number;
  readonly title?: string;
  readonly text?: string;
  readonly version?: string;
  readonly at: string;
  readonly reply?: string;
}

export interface Issue { readonly type?: string; readonly cause?: string; readonly location?: string; readonly reports?: number; readonly users?: number; readonly url?: string }

export interface MetricsParts {
  readonly crashes?: Rated | Counted | Refused;
  readonly freezes?: Rated | Refused;
  readonly starts?: Rated | Refused;
  readonly issues?: { readonly issues: readonly Issue[] } | Refused;
  readonly downloads?: Counted | Refused;
  readonly performance?: { readonly figures: readonly { readonly what: string; readonly value: number; readonly unit: string; readonly version?: string }[] } | Refused;
  readonly reviews?: { readonly reviews: readonly Review[] } | Refused;
}

/** One store listing; two apps that share one (a phone's and its watch's) share its figures. */
export interface ListingMetrics {
  readonly store: StoreId;
  readonly id: string;
  readonly apps: readonly string[];
  readonly problem?: 'noKey' | 'keyNotFound' | 'noKeylo' | 'notAllowed' | 'notFound' | 'failed';
  readonly detail?: string;
  readonly parts?: MetricsParts;
}

export const refused = (part: object | undefined): part is Refused => part !== undefined && 'error' in part;

export type TileName = 'crashes' | 'freezes' | 'starts' | 'downloads' | 'rating' | 'launch' | 'hangs' | 'memory';

/** A tile: its figure, or why there is none. `none` is a store with too little to say, which small apps get. */
export type Tile = { readonly name: TileName } & (
  | { readonly value: string; readonly sub?: { readonly key: 'week' | 'reviews' | 'users' | 'version'; readonly count: string } }
  | { readonly missing: 'none' | 'waiting' | 'console' | 'analytics' | 'notAllowed' | 'failed'; readonly detail?: string }
);

const number = (value: number): string => value.toLocaleString('en-US', { maximumFractionDigits: 1 });
const missing = (name: TileName, part: Refused): Tile => ({ name, missing: part.status === 401 || part.status === 403 ? 'notAllowed' : 'failed', detail: part.error });

/** Google's shares are of one: 0.0123 is 1.23% of people. */
const share = (value: number): string => `${(value * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

function rate(name: TileName, part: Rated | Refused | undefined, metric: string, only?: (row: Rated['rows'][number]) => boolean): Tile {
  if (refused(part)) {
    return missing(name, part);
  }

  const row = part?.rows.filter((each) => typeof each[metric] === 'number' && Number.isFinite(each[metric]) && (only?.(each) ?? true)).sort((a, b) => a.day.localeCompare(b.day)).at(-1);
  const users = row?.['distinctUsers'];

  return row ? { name, value: share(row[metric] as number), ...(typeof users === 'number' && Number.isFinite(users) ? { sub: { key: 'users', count: number(users) } } : {}) } : { name, missing: 'none' };
}

function count(name: TileName, part: Counted | Refused | undefined): Tile {
  if (refused(part)) {
    return missing(name, part);
  }

  if (part?.needs) {
    return { name, missing: part.needs };
  }

  const days = part?.days ?? [];
  const last = days.at(-1)?.day;

  if (!last) {
    return { name, missing: part?.waiting ? 'waiting' : 'none' };
  }

  // By the calendar, not by rows: a day nobody downloaded it has no row.
  const since = (back: number) => {
    const from = new Date(Date.parse(`${last}T00:00:00Z`) - (back - 1) * 86_400_000).toISOString().slice(0, 10);

    return days.filter((each) => each.day >= from).reduce((sum, each) => sum + each.count, 0);
  };

  return { name, value: number(since(28)), sub: { key: 'week', count: number(since(7)) } };
}

export function tiles({ store, parts }: ListingMetrics): Tile[] {
  if (!parts) {
    return [];
  }

  const { reviews } = parts;
  const said = refused(reviews) ? [] : (reviews?.reviews ?? []);
  const rating: Tile = refused(reviews)
    ? missing('rating', reviews)
    : said.length > 0
      ? { name: 'rating', value: number(said.reduce((sum, each) => sum + each.rating, 0) / said.length), sub: { key: 'reviews', count: String(said.length) } }
      : { name: 'rating', missing: 'none' };

  if (store === 'play') {
    return [
      count('downloads', parts.downloads),
      rate('crashes', parts.crashes as Rated | Refused | undefined, 'userPerceivedCrashRate28dUserWeighted'),
      rate('freezes', parts.freezes, 'userPerceivedAnrRate28dUserWeighted'),
      rate('starts', parts.starts, 'slowStartRate28dUserWeighted', (row) => row['startType'] === 'COLD'),
      rating,
    ];
  }

  const { performance } = parts;
  const figure = (name: TileName, what: string): Tile => {
    if (refused(performance)) {
      return missing(name, performance);
    }

    const found = performance?.figures.find((each) => each.what === what);

    return found ? { name, value: `${number(found.value)} ${found.unit}`.trim(), ...(found.version ? { sub: { key: 'version', count: found.version } } : {}) } : { name, missing: 'none' };
  };

  return [count('downloads', parts.downloads), count('crashes', parts.crashes as Counted | Refused | undefined), figure('launch', 'LAUNCH'), figure('hangs', 'HANG'), figure('memory', 'MEMORY'), rating];
}
