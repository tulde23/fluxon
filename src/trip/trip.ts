import {
  bearingDegrees,
  isDrawable,
  offsetMetres,
  positionAlongRoute,
  routeLengthMetres,
  type Coordinate,
} from './geo';

/**
 * A trip: somebody goes from one place to another along real roads, optionally waits
 * and comes back, with people riding along or picked up on the way.
 *
 * WHY THIS EXISTS BESIDE THE ROUTE TOOLS
 *   The Move tab drives a member along points clicked on the map at one constant
 *   speed. That is right for watching a fence trigger and wrong for anything that has
 *   to look like a day: a drive cut straight through houses, a run that ended on its
 *   last click left its drive open unless somebody remembered Park, and waiting at the
 *   school to collect somebody meant pausing, which parked the car. Staging the store
 *   screenshots took a console script to get one believable school pickup (#444).
 *
 * WHAT MAKES IT BELIEVABLE
 *   - Roads from a router, so the line is one a car could take.
 *   - Real speeds, in real time: slower near each end, cruising between. Nothing is
 *     sped up, because the speed a fix reports is the speed the server records and
 *     alerts on (`DriveDetection.MeasuredSpeed`).
 *   - It settles before leaving, so the departure is a clean exit, and settles after
 *     arriving for longer than the server's ninety seconds, so the drive closes the
 *     way a parked phone closes it.
 *
 * Pure, like geo.ts: no map, no network, so it can be tested in node. The run loop
 * on the page asks `tripFixes` where everybody is at a given second and reports it.
 */

export type TravelMode = 'drive' | 'walk';

/** How fast a leg is travelled: a cruise, and a slower pace near each end. */
export interface Pace {
  readonly cruiseMetresPerSecond: number;
  readonly slowMetresPerSecond: number;

  /** How much of each end of a leg is at the slow pace. */
  readonly edgeMetres: number;
}

/** Metres per second in one mile per hour. */
const MetresPerSecondPerMph = 0.447_04;

/**
 * The cruising speeds offered for a drive, in mph.
 *
 * Up to 75 so a speed alert can be rehearsed against any limit the app offers, and
 * no further: a trip is for looking like a real day.
 */
export const CruiseOptionsMph = [25, 35, 45, 55, 65, 75] as const;

export const DefaultCruiseMph = 35;

/**
 * About 20 mph: pulling out of a drive, a school car park, a side street.
 *
 * Capped at the cruise, so a 25 mph trip is not "slow" at a speed above its cruise.
 */
const SlowDriveMph = 20;

/** How much of each end of a drive is at the slow pace. */
const DriveEdgeMetres = 300;

/** A walk is one pace throughout; nobody strolls out of a doorway at half speed. */
export const WalkingPace: Pace = {
  cruiseMetresPerSecond: 1.4,
  slowMetresPerSecond: 1.4,
  edgeMetres: 0,
};

export function drivingPace(cruiseMph: number): Pace {
  const cruise = Math.max(1, cruiseMph) * MetresPerSecondPerMph;

  return {
    cruiseMetresPerSecond: cruise,
    slowMetresPerSecond: Math.min(cruise, SlowDriveMph * MetresPerSecondPerMph),
    edgeMetres: DriveEdgeMetres,
  };
}

/**
 * Standing still at the start before leaving, in seconds.
 *
 * Long enough that the first fix is plainly "here" rather than the first step of a
 * journey, so the place's exit reads as a departure. The server needs one fix for
 * that (the first sets the baseline); eight seconds is three at `TripReportSeconds`.
 * It was thirty, which with the pull-out put the departure a minute after Go (#566).
 */
export const SettleSeconds = 8;

/**
 * Standing still at the end, in seconds.
 *
 * Three reports at `TripReportSeconds`: the arrival lands on the first, and the rest
 * are stopped fixes at the door, which is what a parked phone sends. The drive is
 * closed by the park every finished trip makes (`useTrip`'s end, the server's
 * `CloseOpenAsync`), the same close the server's own ninety-second rule performs, so
 * nothing waits for that rule. It used to: this was two minutes, to outlast it, and
 * every trip ended with somebody watching a parked car (2026-10-26). A walk has no
 * drive to close and needs only the arrival.
 */
export const ArriveSecondsDriving = 12;
export const ArriveSecondsWalking = 8;

/** The waits offered at the destination of a return trip, in minutes. */
export const WaitOptionsMinutes = [1, 3, 5, 10, 15] as const;

export const DefaultWaitMinutes = 3;

/**
 * How much later each passenger's fix is taken than the driver's, in seconds.
 *
 * The same figure as the convoy: two phones in one car do not report at the same
 * instant, and a rule that groups people in one car has to survive that.
 */
export const PassengerLagSeconds = 4;

/** How far apart people in one car sit, in metres. */
const SeatSpacingMetres = 2.2;

/** One leg of a trip: a road route and how long it takes. */
export interface TripLeg {
  readonly route: readonly Coordinate[];
  readonly metres: number;
  readonly seconds: number;
}

/** A planned trip, before anybody is attached to it. */
export interface TripPlan {
  readonly mode: TravelMode;
  readonly pace: Pace;

  /** One leg there, and a second back when it is a return trip. */
  readonly legs: readonly TripLeg[];

  /** Waiting at the destination before coming back; zero for a one-way trip. */
  readonly waitSeconds: number;
}

/** Seconds to travel `metres` at `pace`. */
export function legSeconds(metres: number, pace: Pace): number {
  if (metres <= 0) {
    return 0;
  }

  const edges = Math.min(metres, pace.edgeMetres * 2);
  const middle = metres - edges;

  return edges / pace.slowMetresPerSecond + middle / pace.cruiseMetresPerSecond;
}

/**
 * How far along a leg somebody is after `seconds`, and how fast they are going.
 *
 * Piecewise: slow for the first `edgeMetres`, cruising, slow for the last. A leg too
 * short to have a middle is slow throughout. Derived from elapsed time rather than
 * accumulated, for the reason `positionAlongRoute` gives.
 */
export function progressAlong(
  metres: number,
  pace: Pace,
  seconds: number,
): { readonly metres: number; readonly speed: number } {
  if (seconds <= 0 || metres <= 0) {
    return { metres: 0, speed: metres > 0 ? pace.slowMetresPerSecond : 0 };
  }

  const edge = Math.min(pace.edgeMetres, metres / 2);
  const firstEdge = edge / pace.slowMetresPerSecond;
  const middleMetres = metres - edge * 2;
  const middle = middleMetres / pace.cruiseMetresPerSecond;

  if (seconds < firstEdge) {
    return { metres: seconds * pace.slowMetresPerSecond, speed: pace.slowMetresPerSecond };
  }

  if (seconds < firstEdge + middle) {
    return {
      metres: edge + (seconds - firstEdge) * pace.cruiseMetresPerSecond,
      speed: pace.cruiseMetresPerSecond,
    };
  }

  const into = seconds - firstEdge - middle;
  const travelled = Math.min(metres, edge + middleMetres + into * pace.slowMetresPerSecond);

  return {
    metres: travelled,
    speed: travelled >= metres ? 0 : pace.slowMetresPerSecond,
  };
}

export function planTrip(options: {
  readonly mode: TravelMode;
  readonly cruiseMph: number;
  readonly outbound: readonly Coordinate[];

  /** The route back, or null for a one-way trip. */
  readonly back: readonly Coordinate[] | null;
  readonly waitSeconds: number;
}): TripPlan {
  const pace = options.mode === 'drive' ? drivingPace(options.cruiseMph) : WalkingPace;

  const leg = (route: readonly Coordinate[]): TripLeg => {
    const metres = routeLengthMetres(route);

    return { route, metres, seconds: legSeconds(metres, pace) };
  };

  return {
    mode: options.mode,
    pace,
    legs: options.back ? [leg(options.outbound), leg(options.back)] : [leg(options.outbound)],
    waitSeconds: options.back ? Math.max(0, options.waitSeconds) : 0,
  };
}

/** What a trip is doing during one stretch of time. */
export type StageKind = 'settling' | 'travelling' | 'waiting' | 'arriving';

export interface TripStage {
  readonly kind: StageKind;
  readonly start: number;
  readonly end: number;

  /** For travelling, which leg. For the others, where they are standing. */
  readonly leg: number | null;
  readonly at: Coordinate;
}

function legStart(leg: TripLeg): Coordinate {
  return leg.route[0]!;
}

function legEnd(leg: TripLeg): Coordinate {
  return leg.route[leg.route.length - 1]!;
}

/** The trip as a sequence of stretches, in seconds from the start. */
export function tripStages(plan: TripPlan): TripStage[] {
  const stages: TripStage[] = [];
  let clock = 0;

  const add = (kind: StageKind, seconds: number, leg: number | null, at: Coordinate) => {
    stages.push({ kind, start: clock, end: clock + seconds, leg, at });
    clock += seconds;
  };

  const [there, back] = plan.legs;

  if (!there) {
    return stages;
  }

  add('settling', SettleSeconds, null, legStart(there));
  add('travelling', there.seconds, 0, legStart(there));

  if (back) {
    add('waiting', plan.waitSeconds, null, legEnd(there));
    add('travelling', back.seconds, 1, legStart(back));
  }

  const last = back ?? there;

  add(
    'arriving',
    plan.mode === 'drive' ? ArriveSecondsDriving : ArriveSecondsWalking,
    null,
    legEnd(last),
  );

  return stages;
}

/** How long the whole trip takes for the driver, in seconds. */
export function tripSeconds(plan: TripPlan): number {
  const stages = tripStages(plan);

  return stages.length === 0 ? 0 : stages[stages.length - 1]!.end;
}

/** Which stage the trip is in at `seconds`, or null before it starts or after it ends. */
export function stageAt(stages: readonly TripStage[], seconds: number): TripStage | null {
  return stages.find((stage) => seconds >= stage.start && seconds < stage.end) ?? null;
}

/** Where the driver is at a moment, and what a phone there would report. */
interface Moment {
  readonly at: Coordinate;
  readonly speed: number;
  readonly heading: number | null;
}

function driverAt(plan: TripPlan, stages: readonly TripStage[], seconds: number): Moment {
  const first = stages[0];
  const last = stages[stages.length - 1];

  if (!first || !last) {
    throw new Error('A trip with no stages has nobody to place.');
  }

  if (seconds < first.start) {
    return { at: first.at, speed: 0, heading: null };
  }

  const stage = stageAt(stages, seconds);

  if (!stage) {
    return { at: last.at, speed: 0, heading: null };
  }

  if (stage.kind !== 'travelling' || stage.leg === null) {
    return { at: stage.at, speed: 0, heading: null };
  }

  const leg = plan.legs[stage.leg]!;
  const progress = progressAlong(leg.metres, plan.pace, seconds - stage.start);
  const along = positionAlongRoute(leg.route, progress.metres);
  const behind = positionAlongRoute(leg.route, Math.max(0, progress.metres - 5));

  const at = along && isDrawable(along.position) ? along.position : stage.at;

  return {
    at,
    speed: progress.speed,
    heading:
      behind && isDrawable(behind.position) ? bearingDegrees(behind.position, at) : null,
  };
}

/** Somebody in the car besides the driver. */
export interface TripPassenger {
  readonly deviceId: string;

  /**
   * Picked up at the destination rather than riding from the start. They wait there
   * until the car leaves again, so this is only meaningful for a return trip.
   */
  readonly pickedUp: boolean;
}

/** One position to report. */
export interface TripFix {
  readonly deviceId: string;
  readonly at: Coordinate;
  readonly speed: number;
  readonly heading: number | null;
  readonly accuracyMetres: number;
}

/**
 * When the last person in the car is done, in seconds: the driver's trip plus the
 * last passenger's lag, so nobody is stopped short of the door.
 */
export function tripEndsAt(plan: TripPlan, passengers: readonly TripPassenger[]): number {
  return tripSeconds(plan) + passengers.length * PassengerLagSeconds;
}

/**
 * Everybody's fix at `seconds` from the start.
 *
 * The driver is first and sits on the route itself, so an arrival lands where the
 * route ends: inside the place. Each passenger is a seat further back and a few
 * seconds behind, which is what two phones in one car look like (see convoy.ts). A
 * passenger being picked up stands at the destination until the car leaves again.
 */
export function tripFixes(
  plan: TripPlan,
  driverDeviceId: string,
  passengers: readonly TripPassenger[],
  seconds: number,
): TripFix[] {
  const stages = tripStages(plan);

  if (stages.length === 0) {
    return [];
  }

  const driver = driverAt(plan, stages, seconds);

  const fixes: TripFix[] = [
    {
      deviceId: driverDeviceId,
      at: driver.at,
      speed: driver.speed,
      heading: driver.heading,
      accuracyMetres: 5,
    },
  ];

  // The return leg starts here; somebody picked up joins the car at this moment.
  const homeward = stages.find((stage) => stage.kind === 'travelling' && stage.leg === 1);
  const destination = plan.legs[0] ? legEnd(plan.legs[0]) : driver.at;

  passengers.forEach((passenger, index) => {
    const seat = index + 1;
    const lagged = seconds - seat * PassengerLagSeconds;

    const waiting = passenger.pickedUp && (!homeward || lagged < homeward.start);

    const moment = waiting
      ? { at: destination, speed: 0, heading: null }
      : driverAt(plan, stages, Math.max(0, lagged));

    // Alternating sides, each row a little further back, as in convoy.ts.
    const across = (seat % 2 === 0 ? 1 : -1) * SeatSpacingMetres;
    const back = -Math.floor(seat / 2) * SeatSpacingMetres;

    fixes.push({
      deviceId: passenger.deviceId,
      at: waiting ? moment.at : offsetMetres(moment.at, across, back),
      speed: moment.speed,
      heading: moment.heading,
      accuracyMetres: 5 + seat * 9,
    });
  });

  return fixes;
}

// ------------------------------------------------------------------ routing

/**
 * The router a trip asks for roads.
 *
 * FOSSGIS's public OSRM servers, which route cars and walkers from OpenStreetMap
 * with no key and answer a browser (`Access-Control-Allow-Origin: *`). OSRM's own
 * demo server routes cars only, so a walk would have been driven. The portal sends no
 * Content Security Policy, so the page may call it directly; nothing sent is more
 * than two coordinates of a test account's places.
 */
const RouterBase = 'https://routing.openstreetmap.de';

export function routeUrl(from: Coordinate, to: Coordinate, mode: TravelMode): string {
  const profile = mode === 'drive' ? 'routed-car' : 'routed-foot';

  // Longitude first, as OSRM wants. The "driving" in the path is the API's fixed
  // segment on these servers; the profile is chosen by the server's name.
  return (
    `${RouterBase}/${profile}/route/v1/driving/` +
    `${from.longitude},${from.latitude};${to.longitude},${to.latitude}` +
    '?overview=full&geometries=geojson'
  );
}

/**
 * The road between two points, from an OSRM answer, or null when it had none.
 *
 * Starts and ends on the points asked for rather than on the router's, which snaps
 * them to the nearest road. A place's centre is often a building in a car park, and a
 * trip that stopped at the kerb could finish outside a small place's ring.
 */
export function parseRoute(
  body: unknown,
  from: Coordinate,
  to: Coordinate,
): Coordinate[] | null {
  const coordinates = (
    body as { routes?: { geometry?: { coordinates?: unknown } }[] } | null
  )?.routes?.[0]?.geometry?.coordinates;

  if (!Array.isArray(coordinates) || coordinates.length === 0) {
    return null;
  }

  const road = coordinates.flatMap((pair): Coordinate[] => {
    if (!Array.isArray(pair) || pair.length < 2) {
      return [];
    }

    const point = { latitude: Number(pair[1]), longitude: Number(pair[0]) };

    return isDrawable(point) ? [point] : [];
  });

  return road.length === 0 ? null : [from, ...road, to];
}
