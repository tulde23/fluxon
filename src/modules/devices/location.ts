/**
 * A simulated position, fixed or moving, for an emulator or a simulator.
 *
 * This is how a geofence is tested without walking: put the device outside a place,
 * start a route through it, and watch the arrival land. `scripts/simulate-walk.mjs`
 * moves the *other* members of a loop through the API; this moves the device in hand,
 * through the OS, so the app's own location path is what reports it.
 */
import { runAdb } from '../../engine/android.ts';
import { runOn, text } from '../../engine/exec.ts';
import type { Device } from '../../shared/types.ts';
import type { RouteProgress } from './api.ts';
import { type Coordinate, metresBetween, route } from './validate.ts';

/** One fix a second on Android, which is how often a moving phone would see one. */
const StepSeconds = 1;

export async function setLocation(device: Device, at: Coordinate): Promise<void> {
  const result =
    device.platform === 'android'
      ? // Longitude first: `geo fix` takes x then y, and the swap puts a phone in the ocean.
        await runAdb(device.machine, device.address ?? '', ['emu', 'geo', 'fix', String(at.longitude), String(at.latitude)])
      : await runOn('mac', 'xcrun', ['simctl', 'location', device.address ?? '', 'set', `${at.latitude},${at.longitude}`]);

  if (result.code !== 0 || /KO:/.test(text(result))) {
    throw new Error(result.stderr.trim() || text(result).trim() || 'Could not set the location');
  }
}

const routes = new Map<string, { stop: () => void }>();

export function stopRoute(device: Device): Promise<void> {
  routes.get(device.id)?.stop();
  routes.delete(device.id);

  // A simulator's route runs inside the simulator, so stopping it is a command.
  return device.platform === 'ios'
    ? runOn('mac', 'xcrun', ['simctl', 'location', device.address ?? '', 'clear']).then(() => undefined)
    : Promise.resolve();
}

/**
 * Moves the device from one point to another at a speed in metres a second.
 *
 * Android is driven from here, one `geo fix` a step. A simulator is handed the two
 * waypoints and moves itself (`simctl location start`), so its progress is estimated
 * from the distance rather than reported.
 */
export async function startRoute(
  device: Device,
  from: Coordinate,
  to: Coordinate,
  speed: number,
  onProgress: (progress: RouteProgress) => void,
): Promise<void> {
  await stopRoute(device);

  if (device.platform === 'ios') {
    const result = await runOn('mac', 'xcrun', [
      'simctl',
      'location',
      device.address ?? '',
      'start',
      `--speed=${speed}`,
      `${from.latitude},${from.longitude}`,
      `${to.latitude},${to.longitude}`,
    ]);

    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || 'Could not start the route');
    }

    const timer = setTimeout(() => {
      routes.delete(device.id);
      onProgress({ deviceId: device.id, done: true });
    }, (metresBetween(from, to) / speed) * 1000);

    routes.set(device.id, { stop: () => clearTimeout(timer) });

    return;
  }

  const points = route(from, to, speed, StepSeconds);
  let step = 0;
  let stopped = false;

  const next = async () => {
    const point = points[step];

    if (stopped || !point) {
      return;
    }

    try {
      await setLocation(device, point);
    } catch {
      // One refused fix is not worth abandoning a route over; the next may land.
    }

    step += 1;

    const done = step >= points.length;

    onProgress({ deviceId: device.id, done, step, steps: points.length });

    if (done) {
      routes.delete(device.id);
    } else {
      timer = setTimeout(() => void next(), StepSeconds * 1000);
    }
  };

  let timer = setTimeout(() => void next(), 0);

  routes.set(device.id, {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  });
}
