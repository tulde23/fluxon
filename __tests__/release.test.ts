import { describe, expect, it } from 'vitest';

import { compareVersions, isToolTag, newestReleaseVersion, releaseVersion } from '../src/shared/release.ts';

describe('Fluxon releases', () => {
  it('reads a version from its own tags only', () => {
    expect(releaseVersion('fluxon-v0.1.12')).toBe('0.1.12');
    expect(releaseVersion('orb-studio-v0.1.12')).toBeNull();
    expect(releaseVersion('v1.0.0-alpha.28')).toBeNull();
    expect(releaseVersion('fluxon-v0.1.12-beta')).toBeNull();
  });

  it('tells its tags, and Orb Studio’s from before the rename, from the project’s', () => {
    expect(isToolTag('fluxon-v0.1.12')).toBe(true);
    expect(isToolTag('orb-studio-v0.1.12')).toBe(true);
    expect(isToolTag('v1.0.0-alpha.28')).toBe(false);
  });

  it('compares versions as numbers, so 0.1.10 is after 0.1.9', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.9', '0.1.10')).toBeLessThan(0);
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0);
  });

  it('picks the newest of its releases and ignores everything else', () => {
    expect(newestReleaseVersion(['fluxon-v0.1.9', 'v1.0.0-alpha.28', 'fluxon-v0.1.10', 'orb-studio-v0.9.0'])).toBe('0.1.10');
    expect(newestReleaseVersion(['v1.0.0-alpha.28', 'orb-studio-v0.1.3'])).toBeNull();
  });
});
