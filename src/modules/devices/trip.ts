/**
 * A trip for the device in hand: the admin portal's simulator trips, played into an
 * emulator or simulator's own location (2026-10-14).
 *
 * The plan is the portal's (`@orbit-trip/trip`): roads from FOSSGIS's OSRM servers,
 * real speeds with a slower pace near each end, settling before leaving and staying
 * after arriving long enough for the server to close a drive, an optional wait and
 * return. The portal reports its fixes to the API as somebody else; this hands them to
 * the OS, so Orbit's own location path on the device is what notices and reports them.
 *
 * One fix a second, what a moving phone's location stream delivers. Android takes each
 * by `geo fix` with its speed; a simulator is handed each leg as waypoints and moves
 * itself (`simctl location start`), because an ssh round trip a second would be slower
 * than the fixes, and a stationary stage is one `set`.
 */
import { runAdb } from '../../engine/android.ts';
import { runOn, text } from '../../engine/exec.ts';
import type { Device } from '../../shared/types.ts';
import { parseRoute, planTrip, routeUrl, tripFixes, tripStages, type TravelMode, type TripPlan } from '@orbit-trip/trip';
import type { Coordinate } from '@orbit-trip/geo';
import type { TripProgress, TripRequest, TripSummary } from './api.ts';
import { setLocation, stopRoute } from './location.ts';

/** Knots in one metre a second: the emulator's `geo fix` takes its speed in knots. */
const KnotsPerMetreSecond = 1.943_844;

/** How long the router may take before a plan gives up. */
const RouterTimeoutMs = 15_000;

async function road(from: Coordinate, to: Coordinate, mode: TravelMode): Promise<Coordinate[]> {
  const response = await fetch(routeUrl(from, to, mode), { signal: AbortSignal.timeout(RouterTimeoutMs) });

  if (!response.ok) {
    throw new Error(`The router answered ${response.status}.`);
  }

  const route = parseRoute(await response.json(), from, to);

  if (!route) {
    throw new Error('The router found no road between those two points.');
  }

  return route;
}

/** Plans kept per device between Plan and Start, so Start runs exactly what was drawn. */
const planned = new Map<string, TripPlan>();

export async function planDeviceTrip(device: Device, request: TripRequest): Promise<TripSummary> {
  const outbound = await road(request.from, request.to, request.mode);
  const back = request.returnAfterMinutes === null ? null : await road(request.to, request.from, request.mode);
  const plan = planTrip({
    mode: request.mode,
    cruiseMph: request.cruiseMph,
    outbound,
    back,
    waitSeconds: (request.returnAfterMinutes ?? 0) * 60,
  });

  planned.set(device.id, plan);

  return summarise(plan);
}

function summarise(plan: TripPlan): TripSummary {
  const stages = tripStages(plan);

  return {
    legs: plan.legs.map((leg) => leg.route),
    metres: plan.legs.reduce((sum, leg) => sum + leg.metres, 0),
    seconds: stages.length === 0 ? 0 : stages[stages.length - 1]!.end,
    stages: stages.map((stage) => ({ kind: stage.kind, start: stage.start, end: stage.end })),
  };
}

const running = new Map<string, { stop: () => void }>();

export function stopTrip(device: Device): Promise<void> {
  running.get(device.id)?.stop();
  running.delete(device.id);

  return stopRoute(device);
}

/** An Android fix with its speed, so a drive reads as a drive (`Location.getSpeed`). */
async function androidFix(device: Device, at: Coordinate, metresPerSecond: number): Promise<void> {
  const knots = (metresPerSecond * KnotsPerMetreSecond).toFixed(1);
  // Longitude first, then altitude and satellites, which the console wants before speed.
  const result = await runAdb(device.machine, device.address ?? '', [
    'emu',
    'geo',
    'fix',
    String(at.longitude),
    String(at.latitude),
    '0',
    '12',
    knots,
  ]);

  if (result.code !== 0 || /KO:/.test(text(result))) {
    throw new Error(result.stderr.trim() || text(result).trim() || 'Could not set the location');
  }
}

/**
 * A leg's waypoints as `simctl location start -` reads them from stdin: `lat,lon`, one a line.
 *
 * Over stdin, never as arguments (2026-10-14). As arguments, the ssh command line from
 * this PC was cut at about 8 KB, which is some 350 waypoints, a drive of five miles or
 * so. Cut between two waypoints, the simulator drove a shortened leg ("Parsed 350
 * waypoints" of 455); cut inside one, zsh refused the whole line (`unmatched '`) and the
 * simulator sat at the start while the tab counted the trip down as if it were moving.
 */
export function waypointLines(route: readonly Coordinate[]): string {
  return route.map((point) => `${point.latitude},${point.longitude}
`).join('');
}

/** A simulator leg: its waypoints at the leg's cruise, moved by the simulator itself. */
async function simulatorLeg(device: Device, route: readonly Coordinate[], metresPerSecond: number): Promise<void> {
  const result = await runOn(
    'mac',
    'xcrun',
    ['simctl', 'location', device.address ?? '', 'start', `--speed=${metresPerSecond.toFixed(2)}`, '-'],
    { input: waypointLines(route) },
  );

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'Could not start the leg');
  }
}

/** Runs the trip last planned for this device, one second at a time, until done or stopped. */
export async function startTrip(device: Device, onProgress: (progress: TripProgress) => void): Promise<void> {
  const plan = planned.get(device.id);

  if (!plan) {
    throw new Error('Plan the trip first');
  }

  await stopTrip(device);

  const stages = tripStages(plan);
  const total = stages.length === 0 ? 0 : stages[stages.length - 1]!.end;
  const began = Date.now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStage = -1;
  let failure: string | undefined;

  running.set(device.id, {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  });

  const tick = async () => {
    if (stopped) {
      return;
    }

    // From the wall clock, so a slow adb call delays a fix rather than the whole trip.
    const seconds = Math.min(total, (Date.now() - began) / 1000);
    const index = stages.findIndex((stage) => seconds >= stage.start && seconds < stage.end);
    const stage = stages[index];
    const fix = tripFixes(plan, device.id, [], seconds)[0];

    if (fix) {
      try {
        if (device.platform === 'android') {
          await androidFix(device, fix.at, fix.speed);
        } else if (index !== lastStage) {
          // A simulator is told once per stage: moving legs as waypoints, the rest as a point.
          if (stage?.kind === 'travelling' && stage.leg !== null) {
            await simulatorLeg(device, plan.legs[stage.leg]!.route, plan.pace.cruiseMetresPerSecond);
          } else {
            await runOn('mac', 'xcrun', ['simctl', 'location', device.address ?? '', 'clear']);
            await setLocation(device, fix.at);
          }
        }

        // Only once it took: a simulator's stage that failed is told again next second.
        lastStage = index;
        failure = undefined;
      } catch (caught) {
        // One refused fix is not worth abandoning a trip over; the next may land. It is
        // said, though: swallowed, a refused leg looked exactly like a trip running.
        failure = caught instanceof Error ? caught.message : String(caught);
      }
    }

    const done = seconds >= total;

    onProgress({
      deviceId: device.id,
      seconds: Math.round(seconds),
      total: Math.round(total),
      stage: stage?.kind ?? 'arriving',
      at: fix?.at,
      metresPerSecond: fix?.speed ?? 0,
      error: failure,
      done,
    });

    if (done) {
      running.delete(device.id);
    } else {
      timer = setTimeout(() => void tick(), 1000);
    }
  };

  void tick();
}
