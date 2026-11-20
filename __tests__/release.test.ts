import { describe, expect, it } from 'vitest';

import { compareVersions, isStudioTag, newestStudioVersion, studioVersion } from '../src/shared/release.ts';

describe('Orb Studio releases', () => {
  it('reads a version from its own tags only', () => {
    expect(studioVersion('orb-studio-v0.1.12')).toBe('0.1.12');
    expect(studioVersion('v1.0.0-alpha.28')).toBeNull();
    expect(studioVersion('orb-studio-v0.1.12-beta')).toBeNull();
    expect(isStudioTag('orb-studio-v0.1.12')).toBe(true);
    expect(isStudioTag('v1.0.0-alpha.28')).toBe(false);
  });

  it('compares versions as numbers, so 0.1.10 is after 0.1.9', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.9', '0.1.10')).toBeLessThan(0);
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0);
  });

  it('picks the newest of its releases and ignores the app’s', () => {
    expect(newestStudioVersion(['orb-studio-v0.1.9', 'v1.0.0-alpha.28', 'orb-studio-v0.1.10'])).toBe('0.1.10');
    expect(newestStudioVersion(['v1.0.0-alpha.28'])).toBeNull();
  });
});
