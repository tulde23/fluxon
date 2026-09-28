/**
 * Everything the window can send to the device tools, checked before it is used.
 *
 * The window is ours, but its values go into commands on two machines and into a
 * device's shell, so each one is held to the narrowest shape that does the job and
 * refused otherwise. Pure, so the renderer can use the same rules to explain a refusal
 * before sending, and so the tests can reach it.
 */

export interface Coordinate {
  readonly latitude: number;
  readonly longitude: number;
}

export function coordinate(latitude: unknown, longitude: unknown): Coordinate {
  const lat = Number(latitude);
  const lon = Number(longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Not a coordinate');
  }

  return { latitude: lat, longitude: lon };
}

/** "35.227, -80.843" as typed or pasted from a map. */
export function parseCoordinate(text: string): Coordinate | undefined {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);

  if (!match) {
    return undefined;
  }

  try {
    return coordinate(match[1], match[2]);
  } catch {
    return undefined;
  }
}

/**
 * A link to open on a device: Orbit's own scheme or https, nothing else.
 *
 * Other schemes (`tel:`, `intent:`, `file:`) would make this a way to drive the device
 * rather than a way to test Orbit's links. No whitespace or quotes, since it crosses a
 * shell on the device even after quoting, and a length a real invite link never nears.
 */
export function link(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500 || /[\s"'`\\]/.test(value)) {
    throw new Error('Not a link this will open');
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('Not a link this will open');
  }

  if (url.protocol !== 'orbit:' && url.protocol !== 'https:') {
    throw new Error('Only orbit:// and https:// links');
  }

  return value;
}

/** Text to type into an Android device: printable ASCII, short. */
export function typedText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || !/^[\x20-\x7e]+$/.test(value)) {
    throw new Error('Only printable ASCII text, up to 200 characters');
  }

  return value;
}

/** A screen position in device pixels. */
export function point(x: unknown, y: unknown): { x: number; y: number } {
  const px = Math.round(Number(x));
  const py = Math.round(Number(y));

  if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px > 10_000 || py > 10_000) {
    throw new Error('Not a screen position');
  }

  return { x: px, y: py };
}

/**
 * An APNs payload for the simulator: JSON, an `aps` object, and under APNs' own 4 KB.
 * The simulator does not care about the size; the limit keeps a test honest about what
 * a real push could carry.
 */
export function pushPayload(value: unknown): string {
  if (typeof value !== 'string' || new TextEncoder().encode(value).length > 4096) {
    throw new Error('A payload is JSON under 4 KB');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('The payload is not valid JSON');
  }

  if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { aps?: unknown }).aps !== 'object') {
    throw new Error('The payload needs an "aps" object');
  }

  return JSON.stringify(parsed);
}

export function integerIn(value: unknown, min: number, max: number): number {
  const number = Number(value);

  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`Expected a whole number from ${min} to ${max}`);
  }

  return number;
}

const EarthRadiusM = 6_371_000;

export function metresBetween(a: Coordinate, b: Coordinate): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;

  return 2 * EarthRadiusM * Math.asin(Math.sqrt(h));
}

/**
 * Points from `from` to `to`, one per `stepSeconds` at `speed` metres a second, both
 * ends included. Straight-line interpolation, which is right for the few kilometres a
 * geofence test covers and wrong for a flight, which nobody simulates here.
 */
export function route(from: Coordinate, to: Coordinate, speed: number, stepSeconds: number): Coordinate[] {
  const distance = metresBetween(from, to);
  const steps = Math.max(1, Math.ceil(distance / (speed * stepSeconds)));

  return Array.from({ length: steps + 1 }, (_, index) => {
    const f = index / steps;

    return {
      latitude: from.latitude + (to.latitude - from.latitude) * f,
      longitude: from.longitude + (to.longitude - from.longitude) * f,
    };
  });
}
