/**
 * What each Gradle and Kotlin daemon is doing (2026-12-14, the Gradle daemons drawer): CPU
 * from its processor time between two readings, a minute of that as a sparkline, whether it
 * is working or idle and since when, and whether it may be stopped now.
 *
 * Kept in main between readings (`DaemonTracker`), since one reading of processor time says
 * nothing about now. The drawer reads every 2 seconds while open, the status bar every 30.
 */
import type { GradleDaemon } from './api.ts';

/** One daemon as the process list gives it: processor seconds used so far, when it could be read. */
export interface DaemonReading {
  readonly pid: number;
  readonly kind: 'gradle' | 'kotlin';
  readonly version: string | null;
  readonly threads: number | null;
  readonly memoryMb: number;
  readonly startedAt: string | null;
  readonly cpuSeconds: number | null;
}

/** CPU readings kept per daemon: a minute at the drawer's 2 seconds. */
export const HistoryKept = 30;

/** Above this share of one core, a daemon is doing work; an idle one sits near zero. */
export const WorkingPercentOfCore = 2;

/** Working within this long counts as working now. */
export const BusyWithinMs = 20_000;

interface Track {
  cpuSeconds: number | null;
  at: number;
  history: number[];
  readonly firstSeen: number;
  lastActive: number | null;
}

export class DaemonTracker {
  private readonly tracks = new Map<number, Track>();

  private readonly cores: number;

  // Written out: the CLI strips types only, and refuses a parameter property.
  constructor(cores: number) {
    this.cores = cores;
  }

  /**
   * The daemons with what changed since the last reading. `building` is whether a build runs on
   * this PC: then only a Gradle daemon of another version than a working one may be stopped
   * (`locked`), since a build uses its wrapper's version and Fluxon can't see which daemon it
   * holds. A Kotlin daemon can't be told apart that way, so it waits for the build too.
   */
  update(readings: readonly DaemonReading[], now: number, building: boolean): GradleDaemon[] {
    const seen = new Set<number>();
    const rows = readings.map((reading) => {
      seen.add(reading.pid);

      let track = this.tracks.get(reading.pid);
      let cpuPercent: number | null = null;

      if (!track) {
        track = { cpuSeconds: reading.cpuSeconds, at: now, history: [], firstSeen: now, lastActive: null };
        this.tracks.set(reading.pid, track);
      } else if (reading.cpuSeconds !== null && track.cpuSeconds !== null && now > track.at) {
        const ofCore = (Math.max(0, reading.cpuSeconds - track.cpuSeconds) / ((now - track.at) / 1000)) * 100;

        cpuPercent = Math.min(100, ofCore / Math.max(1, this.cores));
        track.history = [...track.history, cpuPercent].slice(-HistoryKept);

        if (ofCore > WorkingPercentOfCore) {
          track.lastActive = now;
        }

        track.cpuSeconds = reading.cpuSeconds;
        track.at = now;
      }

      const busy = track.lastActive !== null && now - track.lastActive < BusyWithinMs;

      return {
        pid: reading.pid,
        kind: reading.kind,
        version: reading.version,
        threads: reading.threads,
        memoryMb: reading.memoryMb,
        startedAt: reading.startedAt,
        cpuPercent,
        history: track.history,
        busy,
        idleSeconds: busy ? null : Math.round((now - (track.lastActive ?? track.firstSeen)) / 1000),
        idleAtLeast: track.lastActive === null,
        locked: false,
      };
    });

    for (const pid of [...this.tracks.keys()]) {
      if (!seen.has(pid)) {
        this.tracks.delete(pid);
      }
    }

    if (!building) {
      return rows;
    }

    const working = new Set(rows.filter((row) => row.kind === 'gradle' && row.busy).map((row) => row.version));

    return rows.map((row) => ({
      ...row,
      locked: working.size === 0 || row.busy || row.kind === 'kotlin' || row.version === null || working.has(row.version),
    }));
  }
}

/** `ps`'s `time` column: `[[dd-]hh:]mm:ss`, seconds maybe with hundredths (macOS). */
export function psSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d+(?::\d+)*(?:\.\d+)?)$/.exec(text.trim());

  if (!match) {
    return null;
  }

  const days = Number(match[1] ?? 0);
  const parts = (match[2] ?? '').split(':').map(Number);

  return days * 86_400 + parts.reduce((total, part) => total * 60 + part, 0);
}
