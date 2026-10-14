import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseIps } from '../src/engine/ipsReport.ts';

const crash = readFileSync(join(__dirname, 'fixtures', 'orbit-simulator-crash.ips'), 'utf8');

describe('crash reports', () => {
  it('reads what killed Orbit, when, which build and where', () => {
    const summary = parseIps(crash)!;

    expect(summary).toMatchObject({
      app: 'Orbit',
      version: '1.0.0',
      build: '74',
      what: 'EXC_BAD_ACCESS (SIGSEGV)',
      simulator: '3D4BD8F4-359B-43F4-A146-2C5765C33C3A',
    });
    expect(summary.time).toMatch(/^2026-10-13 17:42:13/);
    expect(summary.frames[0]).toEqual({ image: 'libsystem_platform.dylib', symbol: '_platform_memmove' });
    expect(summary.frames.length).toBeLessThanOrEqual(8);
  });

  it('keeps where an Objective-C exception was thrown', () => {
    expect(parseIps(crash)!.thrownAt.length).toBeGreaterThan(0);
  });

  it('answers null for what is not a report', () => {
    expect(parseIps('')).toBeNull();
    expect(parseIps('not json\nat all')).toBeNull();
  });
});
