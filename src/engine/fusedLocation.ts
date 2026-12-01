/**
 * Who has been asking an Android device for its location, read from Play services'
 * own record of it (`dumpsys activity service …GoogleLocationManagerService`).
 *
 * Added after 2026-10-14, when "who ran GPS at 05:23 for six minutes" was answered by
 * reading that dump by hand on the phone and then on the watch: the phone's engine
 * listed Orbit in its WorkSource, and the request was in fact the watch's, delegated
 * to the phone through `wearable_flp_shim`. The dump says all of it; it is just a
 * thousand lines with the answer spread across three sections.
 *
 * Pure and Node-free, so the window, the CLI and tests share it, and so does whatever
 * reads the phone-and-watch link from the same dump.
 *
 * NEVER A POSITION. The dump holds the device's last locations to six decimal places
 * (`last location (fine)`, `location: {fused, …}`, `last locations:`). Nothing here
 * reads those lines, and nothing returned carries a coordinate: a request is
 * priority, interval and ages, and an event is a time, a client and a request. The
 * raw dump is never handed on, for the same reason.
 *
 * Times are the device's own clock as the dump prints them, `MM-DD HH:MM:SS.mmm`,
 * with no year and no zone. They are kept as written and compared only with each
 * other and with the device's `now`.
 */

/** Play services' four priorities, plus a request that is off. */
export type LocationPriority = 'high' | 'balanced' | 'low' | 'passive' | 'off';

export interface LocationRequest {
  readonly priority: LocationPriority;

  /** As written (`2m`, `15s`, `2m/10m`), absent for an off or passive request. */
  readonly interval?: string;
  readonly minInterval?: string;

  /** How old a cached fix may be and still be delivered; `∞` is any age. */
  readonly maxUpdateAge?: string;

  /** A request that ends on its own: a one-shot reading. */
  readonly duration?: string;

  /** The apps it is done on behalf of, which is who the battery is charged to. */
  readonly workSource: readonly string[];
}

/** One requester, as `uid/package[tag]/id`. The id distinguishes two from one app. */
export interface LocationClient {
  /** The whole token as Play services printed it, which is what identifies it. */
  readonly key: string;
  readonly uid: number;
  readonly packageName: string;

  /** The part of the package asking: `wearable_flp_shim`, `geofencer_provider`. */
  readonly tag?: string;
}

export type LocationEventKind =
  /** `+client`: a request registered. */
  | 'added'
  /** `Δclient` or `-/+client`: the same client asked for something else. */
  | 'changed'
  /** `-client`: it stopped asking. */
  | 'removed'
  /** What the engine is doing for everybody at once, which is what costs power. */
  | 'engine'
  /** The GPS hardware itself. */
  | 'gpsOn'
  | 'gpsOff'
  /** A watch handing its location requests to the phone it is connected to. */
  | 'delegated';

export interface LocationEvent {
  readonly at: string;
  readonly kind: LocationEventKind;
  readonly client?: LocationClient;
  readonly request?: LocationRequest;

  /** An engine request held back before it applies, as written (`4m58s168ms`). */
  readonly delayedBy?: string;

  /** `gpsOn`: the interval the hardware was asked for. */
  readonly interval?: string;

  /** `delegated`: the Wear node id it went to. */
  readonly node?: string;
}

/** A client holding a request now, from the provider's listener list. */
export interface ActiveClient {
  readonly client: LocationClient;
  readonly request: LocationRequest;

  /** `FINE` or `COARSE`, the permission it holds. */
  readonly permission?: string;

  /** Registered but not being served, for an app in the background without the grant. */
  readonly inactive: boolean;
}

/**
 * A stretch of time. No `from` means it began before the event log does; no `to`
 * means it had not ended when the dump was taken.
 */
export interface LocationSpan {
  readonly from?: string;
  readonly to?: string;
}

/** One client asking for high accuracy, which is the request that turns GPS on. */
export interface HighAccuracySpan extends LocationSpan {
  readonly client: LocationClient;
  readonly interval?: string;
}

/** The GPS hardware on, and the clients asking for high accuracy while it was. */
export interface GpsSpan extends LocationSpan {
  readonly interval?: string;
  readonly clients: readonly LocationClient[];
}

/** A watch connected to this phone, from Play services' Wear shim. */
export interface WearNode {
  readonly id: string;
  readonly name: string;
  readonly nearby: boolean;

  /** What the watch is asking this phone for on its own behalf, if anything. */
  readonly request?: LocationRequest;
}

export interface LocationUsers {
  /** The device's clock when the dump was taken, in the dump's format. */
  readonly now?: string;

  /** What the fused provider is serving: every request merged into one. */
  readonly source?: LocationRequest;
  readonly active: readonly ActiveClient[];

  /** Watches this phone serves. Empty on a watch, and on a phone with none. */
  readonly wearNodes: readonly WearNode[];

  /** The event log, oldest first, keeping only the kinds above. */
  readonly events: readonly LocationEvent[];
  readonly highAccuracy: readonly HighAccuracySpan[];
  readonly gps: readonly GpsSpan[];

  /** Where the event log begins, which bounds every "before" above. */
  readonly since?: string;
}

/** The client a connected watch's requests arrive through, on its phone. */
export const WearShimTag = 'wearable_flp_shim';

/**
 * Whose a client is, for highlighting: the tab's app's own (`appId`, its package), a
 * watch's through its phone, or another app's. A request Play services makes on the
 * app's behalf (its work source) is the app's.
 */
export function whoseClient(client: LocationClient, request?: LocationRequest, appId?: string): 'app' | 'watch' | 'other' {
  if (client.tag === WearShimTag) {
    return 'watch';
  }

  return appId !== undefined && (client.packageName === appId || request?.workSource.includes(appId)) ? 'app' : 'other';
}

/** A client as people read it: `app.stayorbit`, `com.google.android.gms[wearable_flp_shim]`. */
export function clientLabel(client: LocationClient): string {
  return client.tag ? `${client.packageName}[${client.tag}]` : client.packageName;
}

const Priorities: Readonly<Record<string, LocationPriority>> = {
  HIGH_ACCURACY: 'high',
  BALANCED_POWER_ACCURACY: 'balanced',
  LOW_POWER: 'low',
  PASSIVE: 'passive',
};

/** `Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, WorkSource{…}]`, or undefined. */
export function parseLocationRequest(text: string): LocationRequest | undefined {
  const body = /Request\[(.*)\]/.exec(text)?.[1];

  if (body === undefined) {
    return undefined;
  }

  if (body.trim() === 'OFF') {
    return { priority: 'off', workSource: [] };
  }

  const workSource = /WorkSource\{([^}]*)\}/.exec(body)?.[1] ?? '';
  const parts = body.replace(/,?\s*WorkSource\{[^}]*\}/, '').split(',').map((part) => part.trim());
  const head = parts[0] ?? '';

  // `@2m HIGH_ACCURACY`, `@2m/10m BALANCED_POWER_ACCURACY`, `PASSIVE`, or
  // `PASSIVE/106751991167d…`, which is a passive request with no real interval.
  const interval = /^@(\S+)/.exec(head)?.[1];
  const priorityWord = /([A-Z_]+)/.exec(head.replace(/^@\S+\s*/, ''))?.[1] ?? '';
  const field = (name: string) => parts.find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

  return {
    priority: Priorities[priorityWord] ?? 'balanced',
    interval,
    minInterval: field('minUpdateInterval'),
    maxUpdateAge: field('maxUpdateAge'),
    duration: field('duration'),
    workSource: workSource
      .split(',')
      .map((entry) => entry.trim().split(/\s+/)[1])
      .filter((name): name is string => Boolean(name)),
  };
}

/** `10572/app.stayorbit/5f3b29e4` or `10195/com.google.android.gms[wearable_flp_shim]/e8124460`. */
export function parseLocationClient(token: string): LocationClient | undefined {
  const match = /^(\d+)\/([\w.]+)(?:\[([^\]]+)\])?(?:\/([0-9a-f]+))?/.exec(token.trim());

  if (!match) {
    return undefined;
  }

  return {
    key: match[0],
    uid: Number(match[1]),
    packageName: match[2] as string,
    tag: match[3],
  };
}

const Stamp = String.raw`(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})`;

function parseEvent(line: string): LocationEvent | undefined {
  const match = new RegExp(String.raw`^\s*${Stamp}: (.*)$`).exec(line);

  if (!match) {
    return undefined;
  }

  const at = match[1] as string;
  const what = match[2] as string;
  const clientEvent = /^(\+|Δ|-\/\+|-)client (\S+)(?: -> (Request\[.*\]))?/.exec(what);

  if (clientEvent) {
    const client = parseLocationClient(clientEvent[2] as string);
    const sign = clientEvent[1];

    if (!client) {
      return undefined;
    }

    if (sign === '-') {
      return { at, kind: 'removed', client };
    }

    return {
      at,
      kind: sign === '+' ? 'added' : 'changed',
      client,
      request: parseLocationRequest(clientEvent[3] ?? ''),
    };
  }

  const engine = /^engine request(?: \(delayed ([^)]+)\))? = (Request\[.*\])/.exec(what);

  if (engine) {
    return { at, kind: 'engine', delayedBy: engine[1], request: parseLocationRequest(engine[2] as string) };
  }

  const gpsOn = /^gps location requested @(\S+)/.exec(what);

  if (gpsOn) {
    return { at, kind: 'gpsOn', interval: gpsOn[1] };
  }

  if (/^gps location stopped/.test(what)) {
    return { at, kind: 'gpsOff' };
  }

  const delegated = /^location delegated to node id: (\S+)/.exec(what);

  if (delegated) {
    return { at, kind: 'delegated', node: delegated[1] };
  }

  return undefined;
}

/**
 * The lines of one section, from its heading to the next line at its depth or less.
 * With `headingsOnly`, only a heading ends it: the event log has a line or two
 * printed two spaces in from the rest, which would otherwise cut it short.
 */
function section(lines: readonly string[], heading: string, headingsOnly = false): string[] {
  const start = lines.findIndex((line) => line.trim() === heading);

  if (start < 0) {
    return [];
  }

  const depth = (lines[start] as string).search(/\S/);
  const body: string[] = [];

  for (const line of lines.slice(start + 1)) {
    const indent = line.search(/\S/);

    // Blank lines never end it: the shim's node list is followed by one.
    if (indent >= 0 && indent <= depth && (!headingsOnly || /:\s*$/.test(line))) {
      break;
    }

    body.push(line);
  }

  return body;
}

function parseActive(lines: readonly string[]): ActiveClient[] {
  const listeners = section(lines, 'listeners:');

  return listeners.flatMap((line) => {
    const match = /^\s*(\S+)(?: \{[^}]*\})? \((FINE|COARSE)\) (Request\[.*?\])(.*)$/.exec(line);
    const client = match ? parseLocationClient(match[1] as string) : undefined;
    const request = match ? parseLocationRequest(match[3] as string) : undefined;

    return client && request
      ? [{ client, request, permission: match?.[2], inactive: /\(inactive\)/.test(match?.[4] ?? '') }]
      : [];
  });
}

function parseWearNodes(lines: readonly string[]): WearNode[] {
  const shim = section(lines, 'Wearable FLP Shim:');
  const requests = new Map<string, LocationRequest>();

  for (const line of section(shim, 'requests:')) {
    const match = /^\s*(\S+): (Request\[.*\])/.exec(line);
    const request = match ? parseLocationRequest(match[2] as string) : undefined;

    if (match && request) {
      requests.set(match[1] as string, request);
    }
  }

  return shim.flatMap((line) => {
    const match = /Node\{(.*), id=([^,]+), hops=\d+, isNearby=(true|false)\}/.exec(line);

    if (!match) {
      return [];
    }

    const id = match[2] as string;
    const request = requests.get(id);

    return [{ id, name: match[1] as string, nearby: match[3] === 'true', request: request?.priority === 'off' ? undefined : request }];
  });
}

/** Milliseconds between two of the dump's stamps, crossing a new year if need be. */
export function stampMs(stamp: string, year = 2000): number {
  const match = /^(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})$/.exec(stamp);

  if (!match) {
    return Number.NaN;
  }

  const [month, day, hour, minute, second, ms] = match.slice(1).map(Number) as number[];

  return Date.UTC(year, (month as number) - 1, day, hour, minute, second, ms);
}

/** How long a span lasted, or has lasted until `now`; undefined when it began before the log. */
export function spanMs(span: LocationSpan, now?: string): number | undefined {
  const end = span.to ?? now;

  if (!span.from || !end) {
    return undefined;
  }

  const from = stampMs(span.from);
  let to = stampMs(end);

  // December into January: the later stamp belongs to the next year.
  if (to < from) {
    to = stampMs(end, 2001);
  }

  return Number.isNaN(from) || Number.isNaN(to) ? undefined : to - from;
}

function highAccuracySpans(events: readonly LocationEvent[], active: readonly ActiveClient[]): HighAccuracySpan[] {
  const spans: HighAccuracySpan[] = [];
  const open = new Map<string, { from?: string; client: LocationClient; interval?: string }>();
  const seen = new Set<string>();

  for (const event of events) {
    if (!event.client || (event.kind !== 'added' && event.kind !== 'changed' && event.kind !== 'removed')) {
      continue;
    }

    const key = event.client.key;
    const current = open.get(key);
    const high = event.kind !== 'removed' && event.request?.priority === 'high';

    seen.add(key);

    // One span for as long as it stays high, whatever it does to the interval: a
    // drive moves between 10 and 15 seconds a dozen times and is one stretch of GPS.
    if (current && !high) {
      spans.push({ client: current.client, from: current.from, to: event.at, interval: current.interval });
      open.delete(key);
    }

    if (high && !current) {
      open.set(key, { from: event.at, client: event.client, interval: event.request?.interval });
    }
  }

  for (const entry of open.values()) {
    spans.push({ client: entry.client, from: entry.from, interval: entry.interval });
  }

  // Asking for high accuracy now, with nothing in the log saying since when.
  for (const listener of active) {
    if (listener.request.priority === 'high' && !open.has(listener.client.key) && !seen.has(listener.client.key)) {
      spans.push({ client: listener.client, interval: listener.request.interval });
    }
  }

  return spans.sort((a, b) => (a.from ?? '').localeCompare(b.from ?? ''));
}

function overlaps(a: LocationSpan, b: LocationSpan, now?: string): boolean {
  const start = (span: LocationSpan) => span.from ?? '';
  const end = (span: LocationSpan) => span.to ?? now ?? '￿';

  return start(a) <= end(b) && start(b) <= end(a);
}

function gpsSpans(events: readonly LocationEvent[], high: readonly HighAccuracySpan[], now?: string): GpsSpan[] {
  const spans: { from?: string; to?: string; interval?: string }[] = [];
  let current: { from?: string; interval?: string } | undefined;
  let first = true;

  for (const event of events) {
    if (event.kind === 'gpsOn') {
      // A second "requested" while on is the same stretch at a new interval.
      current ??= { from: event.at };
      current.interval = event.interval;
      first = false;
    } else if (event.kind === 'gpsOff') {
      // Stopped before anything started it: it was on when the log began.
      spans.push({ from: current?.from ?? (first ? undefined : event.at), to: event.at, interval: current?.interval });
      current = undefined;
      first = false;
    }
  }

  if (current) {
    spans.push(current);
  }

  return spans.map((span) => ({
    ...span,
    clients: high.filter((entry) => overlaps(entry, span, now)).map((entry) => entry.client),
  }));
}

/**
 * Reads the dump. `now` is the device's clock when it was taken, in the same
 * `MM-DD HH:MM:SS.mmm` form, so a span still running has a length.
 */
export function parseLocationUsers(dump: string, now?: string): LocationUsers {
  const lines = dump.split(/\r?\n/);
  const provider = section(lines, 'Fused Location Provider:');
  const active = parseActive(provider);
  const sourceLine = provider.find((line) => /^\s*source: Request\[/.test(line));
  const log = section(lines, 'Event Log:', true);
  const events = log.flatMap((line) => parseEvent(line) ?? []);
  const highAccuracy = highAccuracySpans(events, active);
  const since = log
    .map((line) => new RegExp(String.raw`^\s*${Stamp}:`).exec(line)?.[1])
    .find(Boolean);

  return {
    now,
    since,
    source: sourceLine ? parseLocationRequest(sourceLine) : undefined,
    active,
    wearNodes: parseWearNodes(lines),
    events,
    highAccuracy,
    gps: gpsSpans(events, highAccuracy, now),
  };
}
