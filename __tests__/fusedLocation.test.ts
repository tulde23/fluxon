import { describe, expect, it } from 'vitest';

import {
  clientLabel,
  parseLocationClient,
  parseLocationRequest,
  parseLocationUsers,
  spanMs,
  whoseClient,
} from '../src/engine/fusedLocation.ts';

/*
 * Trimmed from the Pixel 10 Pro's dump on 2026-10-14: the morning a still phone ran GPS
 * for six minutes at 05:23 on its watch's behalf. The positions are replaced with made-up
 * ones (12.345678,-98.765432) so a test can prove none comes out.
 */
const Phone = `SERVICE com.google.android.gms/com.google.android.location.internal.GoogleLocationManagerService 297a38d pid=22376 user=0
  Client:
    Wearable FLP Shim:
      location capable: true
      nearby nodes:
        Node{Google Pixel Watch 2, id=e2b4da6b, hops=1, isNearby=true}
      requests:
        e2b4da6b: Request[OFF]

    Fused Location Provider:
      source: Request[@2m BALANCED_POWER_ACCURACY, WorkSource{10195 com.google.android.gms, 10572 app.stayorbit}]
      listeners:
        1000/android[LocationService]/d573889e (FINE) Request[PASSIVE/106751991167d7h12m55s807ms, minUpdateInterval=0s, THROTTLE_NEVER, bypass, WorkSource{1000 android}]
        10400/com.sixflags.android {bg, na} (FINE) Request[@10m BALANCED_POWER_ACCURACY, minUpdateInterval=30s, waitForAccurateLocation, WorkSource{10400 com.sixflags.android}] (inactive)
        10572/app.stayorbit/5f3b29e4 (FINE) Request[@2m BALANCED_POWER_ACCURACY, minUpdateInterval=1m, waitForAccurateLocation, WorkSource{10572 app.stayorbit}]
      last availability: true
      last location (fine): {fused, 12.345678,-98.765432±22.38m, alt=272.9±1.08m, spd=.09±1.5m/s, ert=10-14 07:53:20.546}
      last location (coarse): {fused, 12.345678,-98.765432±2000.0m, ert=10-14 07:45:32.745}

    Location Engine:
      StationaryThrottlingLocationEngine:
        location: {fused, 12.345678,-98.765432±22.38m, alt=272.9±1.08m, ert=10-14 07:53:20.547}
      --FusionEngine--
        last locations:
          gps: {gps, 12.345678,-98.765432±146.42m, alt=251.0±85.0m, ert=10-14 07:50:13.371}

    Event Log:
      10-14 05:21:58.446: stationary alarm fired with delay = 14ms
      10-14 05:23:01.524: -/+client 10195/com.google.android.gms[wearable_flp_shim]/e8124460 -> Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, maxUpdateAge=∞, THROTTLE_NEVER, WorkSource{10195 com.google.android.gms}]
      10-14 05:23:01.536: engine request = Request[@2m HIGH_ACCURACY, ongoing-high-accuracy, WorkSource{10195 com.google.android.gms, 10572 app.stayorbit}]
      10-14 05:23:01.568: gps location requested @2m
      10-14 05:23:26.795: +client 10159/com.google.android.googlequicksearchbox[google_app.notifications]/a473a378 -> Request[@0s LOW_POWER, maxUpdateAge=10s, duration=30s, GRANULARITY_COARSE, waitForAccurateLocation, WorkSource{10159 com.google.android.googlequicksearchbox}]
      10-14 05:23:26.803: Δclient 10159/com.google.android.googlequicksearchbox[google_app.notifications]/a473a378 -> Request[@10m LOW_POWER, maxUpdateAge=10s, duration=30s, GRANULARITY_COARSE, waitForAccurateLocation, WorkSource{10159 com.google.android.googlequicksearchbox}]
      10-14 05:23:26.818: -client 10159/com.google.android.googlequicksearchbox[google_app.notifications]/a473a378
      10-14 05:25:05.403: delivered locations[1] to 10572/app.stayorbit/5f3b29e4
      10-14 05:29:08.095: -client 10195/com.google.android.gms[wearable_flp_shim]/e8124460
      10-14 05:29:08.096: engine request = Request[OFF]
      10-14 05:29:08.122: gps location stopped
      10-14 07:31:19.227: -/+client 10572/app.stayorbit/5f3b29e4 -> Request[@10s HIGH_ACCURACY, minUpdateInterval=5s, waitForAccurateLocation, WorkSource{10572 app.stayorbit}]
      10-14 07:31:19.287: gps location requested @10s
      10-14 07:31:21.973: -/+client 10572/app.stayorbit/5f3b29e4 -> Request[@15s HIGH_ACCURACY, minUpdateInterval=10s, waitForAccurateLocation, WorkSource{10572 app.stayorbit}]
      10-14 07:31:22.017: gps location requested @15s
  10-14 07:46:21.165: -/+client 10572/app.stayorbit/5f3b29e4 -> Request[@15s HIGH_ACCURACY, minUpdateInterval=10s, waitForAccurateLocation, WorkSource{10572 app.stayorbit}]
      10-14 07:46:39.956: -/+client 10572/app.stayorbit/5f3b29e4 -> Request[@1m BALANCED_POWER_ACCURACY, minUpdateInterval=30s, waitForAccurateLocation, WorkSource{10572 app.stayorbit}]
      10-14 07:46:40.010: gps location stopped

      ### FOP Inertial Anchor START ###
      Active Device Orientation Requests:
      None.
`;

// The Pixel Watch 2's, the same morning: Orbit's own request, handed to the phone.
const Watch = `    Fused Location Provider:
      source: Request[@2m HIGH_ACCURACY, ongoing-high-accuracy, WorkSource{10021 app.stayorbit}]
      listeners:
        10021/app.stayorbit/45d02aac (FINE) Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, waitForAccurateLocation, WorkSource{10021 app.stayorbit}]
        10111/com.google.android.gms[geofencer_provider]/e01ef35d (FINE) Request[@5m BALANCED_POWER_ACCURACY, minUpdateInterval=5s, THROTTLE_NEVER, WorkSource{10021 app.stayorbit}]
      last availability: true

    Event Log:
      10-14 05:22:57.447: location fused provider enabled
      10-14 05:22:58.212: +client 10111/com.google.android.gms[geofencer_provider]/e01ef35d -> Request[@5m BALANCED_POWER_ACCURACY, minUpdateInterval=5s, THROTTLE_NEVER, WorkSource{10021 app.stayorbit}]
      10-14 05:22:59.849: engine request (delayed 4m58s168ms) = Request[@5m BALANCED_POWER_ACCURACY, WorkSource{10021 app.stayorbit}]
      10-14 05:23:00.826: +client 10021/app.stayorbit/107f4830 -> Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, waitForAccurateLocation, WorkSource{10021 app.stayorbit}]
      10-14 05:23:01.581: location delegated to node id: 9ad33c0c
      10-14 05:29:08.171: -client 10021/app.stayorbit/107f4830
      10-14 08:00:02.719: +client 10021/app.stayorbit/45d02aac -> Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, waitForAccurateLocation, WorkSource{10021 app.stayorbit}]
`;

describe('parseLocationRequest', () => {
  it('reads priority, interval and ages as written', () => {
    expect(
      parseLocationRequest('Request[@2m HIGH_ACCURACY, minUpdateInterval=1m, maxUpdateAge=∞, THROTTLE_NEVER, WorkSource{10195 com.google.android.gms}]'),
    ).toEqual({
      priority: 'high',
      interval: '2m',
      minInterval: '1m',
      maxUpdateAge: '∞',
      duration: undefined,
      workSource: ['com.google.android.gms'],
    });
  });

  it('reads an off request, a passive one, and a one-shot', () => {
    expect(parseLocationRequest('Request[OFF]')).toEqual({ priority: 'off', workSource: [] });
    expect(parseLocationRequest('Request[PASSIVE/106751991167d7h12m55s807ms, minUpdateInterval=0s, WorkSource{1000 android}]')?.priority).toBe(
      'passive',
    );
    expect(parseLocationRequest('Request[@0s LOW_POWER, maxUpdateAge=10s, duration=30s, WorkSource{10159 x.y}]')).toMatchObject({
      priority: 'low',
      interval: '0s',
      duration: '30s',
    });
  });

  it('lists every app the request is charged to', () => {
    expect(parseLocationRequest('Request[@2m BALANCED_POWER_ACCURACY, WorkSource{10195 com.google.android.gms, 10572 app.stayorbit}]')?.workSource).toEqual([
      'com.google.android.gms',
      'app.stayorbit',
    ]);
  });
});

describe('parseLocationClient', () => {
  it('reads a tagged client and a plain one', () => {
    const shim = parseLocationClient('10195/com.google.android.gms[wearable_flp_shim]/e8124460');

    expect(shim).toMatchObject({ uid: 10195, packageName: 'com.google.android.gms', tag: 'wearable_flp_shim' });
    expect(shim && clientLabel(shim)).toBe('com.google.android.gms[wearable_flp_shim]');
    expect(parseLocationClient('10572/app.stayorbit/5f3b29e4')).toMatchObject({ packageName: 'app.stayorbit', tag: undefined });
  });

  it("says whose a client is: Orbit's, a watch's, or another app's", () => {
    const orbit = parseLocationClient('10572/app.stayorbit/5f3b29e4');
    const shim = parseLocationClient('10195/com.google.android.gms[wearable_flp_shim]/e8124460');
    const geofencer = parseLocationClient('10111/com.google.android.gms[geofencer_provider]/e01ef35d');

    expect(orbit && whoseClient(orbit, undefined, 'app.stayorbit')).toBe('app');
    expect(orbit && whoseClient(orbit)).toBe('other');
    expect(shim && whoseClient(shim)).toBe('watch');
    expect(geofencer && whoseClient(geofencer)).toBe('other');

    // Play services' geofencer working for Orbit is charged to it, and is Orbit's.
    expect(geofencer && whoseClient(geofencer, { priority: 'balanced', workSource: ['app.stayorbit'] }, 'app.stayorbit')).toBe('app');
  });
});

describe('parseLocationUsers', () => {
  const phone = parseLocationUsers(Phone, '10-14 07:54:00.000');
  const watch = parseLocationUsers(Watch, '10-14 08:03:48.000');

  it('answers who ran GPS at 05:23, and for how long', () => {
    const first = phone.gps[0];

    expect(first).toMatchObject({ from: '10-14 05:23:01.568', to: '10-14 05:29:08.122', interval: '2m' });
    expect(first?.clients.map(clientLabel)).toEqual(['com.google.android.gms[wearable_flp_shim]']);
    expect(spanMs(first ?? {})).toBe(366_554);
  });

  it('keeps a stretch of high accuracy whole across interval changes', () => {
    const orbit = phone.highAccuracy.filter((span) => span.client.packageName === 'app.stayorbit');

    expect(orbit).toEqual([expect.objectContaining({ from: '10-14 07:31:19.227', to: '10-14 07:46:39.956', interval: '10s' })]);
    expect(phone.gps[1]).toMatchObject({ from: '10-14 07:31:19.287', to: '10-14 07:46:40.010', interval: '15s' });
  });

  it('reads the event log through a line printed out of step with the rest', () => {
    expect(phone.events.some((event) => event.at === '10-14 07:46:21.165')).toBe(true);
    expect(phone.events.at(-1)?.kind).toBe('gpsOff');
  });

  it('lists who is asking now, the engine, and the watch this phone serves', () => {
    expect(phone.source).toMatchObject({ priority: 'balanced', workSource: ['com.google.android.gms', 'app.stayorbit'] });
    expect(phone.active.map((entry) => entry.client.packageName)).toEqual(['android', 'com.sixflags.android', 'app.stayorbit']);
    expect(phone.active[1]).toMatchObject({ inactive: true, permission: 'FINE' });
    expect(phone.wearNodes).toEqual([{ id: 'e2b4da6b', name: 'Google Pixel Watch 2', nearby: true, request: undefined }]);
    expect(phone.since).toBe('10-14 05:21:58.446');
  });

  it("finds the watch's request handed to its phone, and one still running", () => {
    expect(watch.events.find((event) => event.kind === 'delegated')).toMatchObject({ at: '10-14 05:23:01.581', node: '9ad33c0c' });
    expect(watch.events.find((event) => event.kind === 'engine')).toMatchObject({ delayedBy: '4m58s168ms' });
    expect(watch.highAccuracy.map((span) => [span.from, span.to])).toEqual([
      ['10-14 05:23:00.826', '10-14 05:29:08.171'],
      ['10-14 08:00:02.719', undefined],
    ]);
    expect(spanMs(watch.highAccuracy[1] ?? {}, watch.now)).toBe(225_281);
    expect(watch.gps).toEqual([]);
  });

  it('says a request running before the log began began before it', () => {
    const before = parseLocationUsers(`    Fused Location Provider:
      listeners:
        10572/app.stayorbit/5f3b29e4 (FINE) Request[@15s HIGH_ACCURACY, WorkSource{10572 app.stayorbit}]

    Event Log:
      10-14 07:00:00.000: gps location stopped
`);

    expect(before.highAccuracy).toHaveLength(1);
    expect(before.highAccuracy[0]?.from).toBeUndefined();
    expect(before.highAccuracy[0]?.to).toBeUndefined();
    expect(before.gps).toEqual([expect.objectContaining({ from: undefined, to: '10-14 07:00:00.000' })]);
  });

  it('never carries a position', () => {
    const everything = JSON.stringify([phone, watch]);

    expect(everything).not.toContain('12.345678');
    expect(everything).not.toContain('98.765432');
    expect(everything).not.toMatch(/\d+\.\d{4,}/);
  });
});

describe('spanMs', () => {
  it('crosses midnight and the new year', () => {
    expect(spanMs({ from: '10-14 23:59:59.000', to: '10-15 00:00:01.000' })).toBe(2000);
    expect(spanMs({ from: '12-31 23:59:59.000', to: '01-01 00:00:01.000' })).toBe(2000);
    expect(spanMs({ to: '01-01 00:00:01.000' })).toBeUndefined();
  });
});
