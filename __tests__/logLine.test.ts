import { describe, expect, it } from 'vitest';

import { colourise, parseLogLine, severity, topTags } from '../src/modules/devices/logLine.ts';

describe('log lines', () => {
  it('reads logcat threadtime into columns', () => {
    const entry = parseLogLine('10-14 07:52:56.448 12206 12206 W OrbitLocation: [native] location reported unavailable (cadence still)');

    expect(entry).toMatchObject({
      time: '07:52:56.448',
      pid: 12206,
      level: 'W',
      tag: 'OrbitLocation',
      message: '[native] location reported unavailable (cadence still)',
    });
  });

  it('keeps a tag with spaces whole and draws an assert as fatal', () => {
    expect(parseLogLine('10-14 09:00:00.000  100  101 A libc  : Fatal signal 6').level).toBe('F');
    expect(parseLogLine('10-14 09:00:00.000  100  101 I chromium: [INFO:x.cc(1)] hello').tag).toBe('chromium');
  });

  it("keeps React Native's own tag whole, colon and all", () => {
    const entry = parseLogLine('10-14 09:42:56.263  4321  4400 E unknown:ReactNative: console.error: Failed to start the connection');

    expect(entry).toMatchObject({ level: 'E', tag: 'unknown:ReactNative', message: 'console.error: Failed to start the connection' });
    expect(parseLogLine('10-14 09:42:56.263  4321  4400 I Tag:').message).toBe('');
  });

  it('reads a simulator compact line, with the category as the tag', () => {
    const entry = parseLogLine('2026-10-14 09:01:12.403 E  Orbit[1234:5678] [app.stayorbit:reporter] send failed');

    expect(entry).toMatchObject({ time: '09:01:12.403', pid: 1234, level: 'E', tag: 'reporter', message: 'send failed' });
  });

  it('keeps what it cannot read as a plain line', () => {
    expect(parseLogLine('--------- beginning of main')).toMatchObject({ level: null, meta: true });
    expect(parseLogLine('something else')).toMatchObject({ level: null, message: 'something else' });
  });

  it('orders levels by severity', () => {
    expect(severity('E')).toBeGreaterThan(severity('W'));
    expect(severity('V')).toBe(0);
  });
});

describe('colourise', () => {
  const kinds = (message: string) => colourise(message).filter((run) => run.kind !== 'text').map((run) => [run.kind, run.text]);

  it('marks what Orbit logs say', () => {
    expect(kinds('[native] sent 1 fix(es), 0 left')).toEqual([
      ['native', '[native]'],
      ['good', 'sent'],
      ['number', '1'],
      ['number', '0'],
    ]);
    expect(kinds('location reported unavailable (cadence still)')).toEqual([
      ['bad', 'unavailable'],
      ['state', 'cadence'],
      ['state', 'still'],
    ]);
  });

  it('reads keys, strings, durations and URLs, and keeps a URL whole', () => {
    expect(kinds('took 250ms status=409 code="DuplicateReport" at https://api.stayorbit.app/locations/1')).toEqual([
      ['number', '250ms'],
      ['key', 'status'],
      ['number', '409'],
      ['key', 'code'],
      ['string', '"DuplicateReport"'],
      ['url', 'https://api.stayorbit.app/locations/1'],
    ]);
  });

  it('puts the message back together exactly', () => {
    const message = 'Refresh refused as raced; keeping the session to try again (3 left, 1.5s)';

    expect(colourise(message).map((run) => run.text).join('')).toBe(message);
  });
});

describe('topTags', () => {
  it('counts tags, most first', () => {
    const entries = ['A', 'B', 'A', 'C', 'A', 'B'].map((tag) => parseLogLine(`10-14 09:00:00.000 1 1 I ${tag}: x`));

    expect(topTags(entries, 2)).toEqual([
      { tag: 'A', count: 3 },
      { tag: 'B', count: 2 },
    ]);
  });
});
