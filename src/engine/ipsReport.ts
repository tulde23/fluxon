/**
 * An Apple crash report (`.ips`), read into what somebody asks first: what killed it,
 * when, which build, and where (2026-10-14).
 *
 * The file is two JSON documents: a one-line header (app, version, build, timestamp),
 * then the body (exception, termination, every thread, the images). The window showed
 * file names only, so a crash meant ssh to the Mac and reading 300 KB of JSON for the
 * four lines that matter. The newest ten on 2026-10-13 were all one crash: an
 * Objective-C exception thrown inside a TurboModule call, rethrown into a SIGSEGV, so
 * the exception's own backtrace is kept as well as the crashed thread's.
 *
 * Pure and Node-free; never reads a path beyond the simulator's id, which is how a
 * report is matched to the device it came from.
 */

export interface CrashFrame {
  readonly image: string;
  readonly symbol?: string;
}

export interface CrashSummary {
  readonly app: string;
  readonly version?: string;
  readonly build?: string;

  /** As the report writes it, with its offset: `2026-10-13 17:42:13.00 -0400`. */
  readonly time?: string;

  /** `EXC_BAD_ACCESS (SIGSEGV)`, or the termination's own words when there was none. */
  readonly what?: string;
  readonly detail?: string;

  /** The simulator it ran on, from the path the report gives; absent on a device. */
  readonly simulator?: string;

  /** The thread that crashed, top first. */
  readonly frames: readonly CrashFrame[];

  /** Where an Objective-C exception was thrown, top first, when there was one. */
  readonly thrownAt: readonly CrashFrame[];
}

/** How many frames are kept: enough to see whose code it was, few enough to read. */
const FramesKept = 8;

type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function frames(raw: unknown, images: unknown[]): CrashFrame[] {
  return list(raw)
    .slice(0, FramesKept)
    .map((frame) => {
      const entry = record(frame);
      const image = record(images[Number(entry.imageIndex)]);

      return { image: text(image.name) ?? '?', symbol: text(entry.symbol) };
    });
}

/** Null when the text is not a crash report this can read. */
export function parseIps(contents: string): CrashSummary | null {
  const split = contents.indexOf('\n');

  if (split < 0) {
    return null;
  }

  let header: Json;
  let body: Json;

  try {
    header = record(JSON.parse(contents.slice(0, split)));
    body = record(JSON.parse(contents.slice(split + 1)));
  } catch {
    return null;
  }

  const exception = record(body.exception);
  const termination = record(body.termination);
  const images = list(body.usedImages);
  const threads = list(body.threads);
  const faulting = typeof body.faultingThread === 'number' ? body.faultingThread : 0;
  const type = text(exception.type);
  const signal = text(exception.signal);

  return {
    app: text(header.app_name) ?? text(header.name) ?? text(body.procName) ?? '?',
    version: text(header.app_version),
    build: text(header.build_version),
    time: text(header.timestamp) ?? text(body.captureTime),
    what: type ? (signal ? `${type} (${signal})` : type) : text(termination.indicator),
    detail: text(exception.subtype) ?? (type ? text(termination.indicator) : undefined),
    simulator: /CoreSimulator\/Devices\/([0-9A-F-]{36})\//i.exec(text(body.procPath) ?? '')?.[1]?.toUpperCase(),
    frames: frames(record(threads[faulting]).frames, images),
    thrownAt: frames(body.lastExceptionBacktrace, images),
  };
}
