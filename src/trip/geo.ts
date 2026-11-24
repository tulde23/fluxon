/**
 * The simulator's geometry.
 *
 * No `maplibre-gl` import anywhere in this file, deliberately. MapLibre needs a DOM
 * and a WebGL context, so anything importing it cannot be tested in node — which is
 * the same reason `client/src/location/region.ts` exists on the app side. Everything
 * that decides *where* a simulated device is lives here; the map component only
 * draws what this returns.
 *
 * `distanceMetres` and `circlePolygon` mirror `distanceMeters` and `circlePolygon` in
 * the client, which in turn mirror `GeoMath.DistanceMeters` on the server. The three
 * must not disagree about how far apart two points are, or a fence that the server
 * says was crossed is drawn as un-crossed here.
 */

export interface Coordinate {
  readonly latitude: number;
  readonly longitude: number;
}

const EarthRadiusMetres = 6_371_000;

/** One degree of latitude, near enough anywhere. */
const MetresPerDegreeLatitude = 111_320;

/**
 * How fast a simulated car travels, in metres per second.
 *
 * Thirteen is about 30 mph. It sits beside `WalkingMetresPerSecond` because the
 * pace slider multiplies whichever is chosen, and a driving simulation that starts
 * from a walking base needs a multiplier of ten before anything looks like a car --
 * which puts the useful part of the slider in its last few pixels.
 */
export const DrivingMetresPerSecond = 13;

/**
 * Metres per second as miles per hour, rounded.
 *
 * The pace control read "Speed x8", which is a multiplier of a base nobody can see
 * -- eight times walking is 25 mph, and there is no way to know that from the
 * label. Whether a simulated drive is plausible is a question about mph, so the
 * control should answer it in mph.
 */
export function milesPerHour(metresPerSecond: number): number {
  return Math.round(metresPerSecond * 2.236_936);
}

/**
 * Bearing from one coordinate to another, in degrees clockwise from north.
 *
 * Needed because a simulated position with no heading writes `heading = null`, and
 * a rule that groups devices travelling the same way then has nothing to read. The
 * flat approximation is right for this: headings are wanted to a degree or two over
 * tens of metres, not to a fraction over an ocean.
 *
 * Returns null for two identical points, where a bearing is genuinely undefined --
 * rather than 0, which would read as "due north" and is a different claim.
 */
export function bearingDegrees(from: Coordinate, to: Coordinate): number | null {
  if (!isDrawable(from) || !isDrawable(to)) {
    return null;
  }

  const north = to.latitude - from.latitude;
  // Longitude degrees are shorter away from the equator, so east has to be scaled
  // before the two can be compared as a triangle.
  const east =
    (to.longitude - from.longitude) *
    Math.cos(((from.latitude + to.latitude) / 2) * (Math.PI / 180));

  if (north === 0 && east === 0) {
    return null;
  }

  const degrees = (Math.atan2(east, north) * 180) / Math.PI;

  // atan2 gives -180..180; a compass bearing is 0..360.
  return (degrees + 360) % 360;
}

/**
 * Moves a coordinate by a number of metres east and north.
 *
 * Used to sit several devices a few metres apart rather than on top of each other.
 * Two phones in one car are not at the same coordinate, and a simulation that says
 * they are produces input no real vehicle ever generates -- which would let a
 * co-travel rule pass on data that proves nothing about it.
 */
export function offsetMetres(
  at: Coordinate,
  eastMetres: number,
  northMetres: number,
): Coordinate {
  if (!isDrawable(at)) {
    return at;
  }

  const latitude = at.latitude + northMetres / MetresPerDegreeLatitude;

  const metresPerDegreeLongitude =
    MetresPerDegreeLatitude * Math.cos(at.latitude * (Math.PI / 180));

  // At a pole every longitude is the same place, so east means nothing there.
  const longitude =
    Math.abs(metresPerDegreeLongitude) < 1
      ? at.longitude
      : at.longitude + eastMetres / metresPerDegreeLongitude;

  return { latitude, longitude };
}

/** Great-loop distance between two coordinates, in metres. */
export function distanceMetres(a: Coordinate, b: Coordinate): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.latitude)) *
      Math.cos(toRadians(b.latitude)) *
      Math.sin(dLon / 2) ** 2;

  return 2 * EarthRadiusMetres * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * A closed ring approximating a loop of `radiusMetres` around `centre`.
 *
 * @param segments How many points the ring has. 64 is smooth at any zoom; fewer
 *   shows corners on a large fence, more costs memory for no visible gain.
 */
export function circlePolygon(
  centre: Coordinate,
  radiusMetres: number,
  segments = 64,
): Coordinate[] {
  /*
   * Nothing rather than a ring of NaN.
   *
   * A valid centre with a non-finite radius produced a polygon whose every coordinate
   * was NaN, and NaN becomes `null` when the GeoJSON is serialised into MapLibre's
   * worker — which fails there with "Expected value to be of type number, but found
   * null instead" and takes the whole source with it. So one bad place stopped every
   * place drawing, and the error arrived from a blob URL with no hint of the cause.
   */
  if (!isDrawable(centre) || !Number.isFinite(radiusMetres) || radiusMetres <= 0) {
    return [];
  }

  const points: Coordinate[] = [];

  const latitudeDelta = radiusMetres / MetresPerDegreeLatitude;

  // Guarded because a fence at a pole would divide by zero. Nobody has one, and a
  // map that crashed there would be a poor way to find out.
  const cosine = Math.max(Math.cos((centre.latitude * Math.PI) / 180), 1e-6);
  const longitudeDelta = latitudeDelta / cosine;

  // Inclusive of `segments`, so the last point repeats the first. GeoJSON requires a
  // closed ring and silently drops an open one rather than drawing it.
  for (let step = 0; step <= segments; step += 1) {
    const angle = (step / segments) * 2 * Math.PI;

    points.push({
      latitude: centre.latitude + latitudeDelta * Math.cos(angle),
      longitude: centre.longitude + longitudeDelta * Math.sin(angle),
    });
  }

  return points;
}

/** Linear interpolation between two coordinates. */
export function interpolate(a: Coordinate, b: Coordinate, t: number): Coordinate {
  const clamped = Math.min(1, Math.max(0, t));

  /*
   * Linear in degrees rather than a great-loop interpolation.
   *
   * At walking scale — the longest leg anybody draws here is a few kilometres — the
   * two differ by centimetres, and this is a tool for watching a fence trigger, not
   * for navigation. A great-loop version would be more code doing the same thing.
   */
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * clamped,
    longitude: a.longitude + (b.longitude - a.longitude) * clamped,
  };
}

/** Where a walk along `route` ends up after `metres`, and whether it finished. */
export interface RoutePosition {
  readonly position: Coordinate;

  /** True once the walk has reached the last waypoint. */
  readonly finished: boolean;
}

/**
 * Walks `metres` along a polyline from its start.
 *
 * Takes total distance travelled rather than a step, so playback is a function of
 * elapsed time rather than an accumulation. That matters: accumulating a step per
 * tick drifts whenever a tick is late — which is every tick, in a browser tab that
 * is not focused — and the walk ends up somewhere the route never went.
 */
export function positionAlongRoute(
  route: readonly Coordinate[],
  metres: number,
): RoutePosition | null {
  if (route.length === 0) {
    return null;
  }

  const first = route[0]!;

  if (route.length === 1) {
    return { position: first, finished: true };
  }

  if (metres <= 0) {
    return { position: first, finished: false };
  }

  let travelled = 0;

  for (let leg = 0; leg < route.length - 1; leg += 1) {
    const from = route[leg]!;
    const to = route[leg + 1]!;
    const legLength = distanceMetres(from, to);

    // A zero-length leg — two waypoints clicked on the same pixel — would make the
    // fraction below NaN, so it is stepped over rather than divided by.
    if (legLength === 0) {
      continue;
    }

    if (travelled + legLength >= metres) {
      return {
        position: interpolate(from, to, (metres - travelled) / legLength),
        finished: false,
      };
    }

    travelled += legLength;
  }

  return { position: route[route.length - 1]!, finished: true };
}

/** Total length of a polyline, in metres. */
export function routeLengthMetres(route: readonly Coordinate[]): number {
  let total = 0;

  for (let leg = 0; leg < route.length - 1; leg += 1) {
    total += distanceMetres(route[leg]!, route[leg + 1]!);
  }

  return total;
}

/**
 * A comfortable walking pace, in metres per second.
 *
 * The same figure the terminal script used. Multiplied by the speed setting, so 1x
 * is real time and a long route can be wound forward without changing the shape of
 * what the server sees.
 */
export const WalkingMetresPerSecond = 1.4;

/**
 * Whether a coordinate is safe to hand to MapLibre.
 *
 * MapLibre throws on a non-finite position — `Invalid LngLat object: (NaN, NaN)` —
 * and the throw comes out of a React commit, so it takes the whole page down rather
 * than losing one pin. That has happened once already: the API omits null properties
 * from its JSON, so a device that had never reported arrived with no `latitude` key
 * at all, and a guard testing `!== null` let `undefined` straight through into
 * arithmetic.
 *
 * Checked at the boundary as well as at the source, deliberately. The source fix
 * stops this particular case; this stops the next one being fatal.
 */
export function isDrawable(point: Coordinate | null | undefined): point is Coordinate {
  return (
    point !== null &&
    point !== undefined &&
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude)
  );
}

/** GeoJSON wants [longitude, latitude]; everything else here says latitude first. */
export function toLngLat(point: Coordinate): [number, number] {
  return [point.longitude, point.latitude];
}
