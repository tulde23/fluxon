import { describe, expect, it } from 'vitest';

import { waypointLines } from '../src/modules/devices/trip.ts';

describe('waypointLines', () => {
  it('writes one lat,lon a line, as simctl location start - reads them', () => {
    const lines = waypointLines([
      { latitude: 35.1495, longitude: -90.049 },
      { latitude: -33.8688, longitude: 151.2093 },
    ]);

    expect(lines).toBe('35.1495,-90.049\n-33.8688,151.2093\n');
  });

  it('keeps every waypoint of a leg far longer than a command line holds', () => {
    // The 9,505-character leg that ssh cut to 350 of its 455 waypoints.
    const route = Array.from({ length: 2000 }, (_, i) => ({ latitude: 35 + i / 1e5, longitude: -90 + i / 1e5 }));
    const lines = waypointLines(route).split('\n').filter(Boolean);

    expect(lines).toHaveLength(2000);
    expect(lines[1999]).toBe(`${route[1999]!.latitude},${route[1999]!.longitude}`);
  });

  it('is empty for no waypoints', () => {
    expect(waypointLines([])).toBe('');
  });
});
