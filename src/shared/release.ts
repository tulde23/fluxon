/**
 * Orb Studio's own releases on GitHub, told apart from the app's (2026-11-20).
 *
 * `.github/workflows/orb-studio.yml` publishes each build as a release tagged
 * `orb-studio-v<version>`, beside the app's `v1.0.0-alpha.N` releases in the same
 * repository. The Builds tab suggests the app's next tag from the newest release, so it
 * skips these (`isStudioTag`); the updater reads only these.
 *
 * Pure, so the window, main and the tests share it.
 */

export const StudioTagPrefix = 'orb-studio-v';

export const isStudioTag = (tag: string): boolean => tag.startsWith(StudioTagPrefix);

/** "0.1.12" from "orb-studio-v0.1.12"; null for anything else, a pre-release suffix included. */
export function studioVersion(tag: string): string | null {
  const match = /^orb-studio-v(\d+\.\d+\.\d+)$/.exec(tag);

  return match?.[1] ?? null;
}

/** Negative when a is older than b, zero when the same, positive when newer. Numeric, not text: 0.1.10 is after 0.1.9. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);

  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

/** The newest Orb Studio version among the tags, or null when there is none. */
export function newestStudioVersion(tags: readonly string[]): string | null {
  return tags
    .map(studioVersion)
    .filter((version): version is string => version !== null)
    .reduce<string | null>((newest, version) => (newest === null || compareVersions(version, newest) > 0 ? version : newest), null);
}
