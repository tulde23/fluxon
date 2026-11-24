/**
 * Fluxon's own releases on GitHub (2026-11-20; its own repository since 2026-11-24).
 *
 * `.github/workflows/release.yml` publishes each build of `main` as a release of
 * `tulde23/fluxon` tagged `fluxon-v<version>`, with the portable .exe attached, and the
 * updater reads only those (settings/update.ts).
 *
 * Before Fluxon left Orbit it was Orb Studio, released into the project's own
 * repository as `orb-studio-v<version>`, beside the app's `v1.0.0-alpha.N`. Those tags
 * are still there, so the Builds tab, suggesting a project's next tag from its newest
 * release, still skips both kinds (`isToolTag`).
 *
 * Pure, so the window, main and the tests share it.
 */

/** Where Fluxon is released: never the project's repository, which is the user's. */
export const ReleaseRepo = 'tulde23/fluxon';

export const ReleaseTagPrefix = 'fluxon-v';

/** Orb Studio's tags in Orbit's repository, from before the rename. */
const LegacyTagPrefix = 'orb-studio-v';

/** Whether a tag is one of this tool's releases rather than the project's. */
export const isToolTag = (tag: string): boolean => tag.startsWith(ReleaseTagPrefix) || tag.startsWith(LegacyTagPrefix);

/** "0.1.12" from "fluxon-v0.1.12"; null for anything else, a pre-release suffix included. */
export function releaseVersion(tag: string): string | null {
  const match = /^fluxon-v(\d+\.\d+\.\d+)$/.exec(tag);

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

/** The newest Fluxon version among the tags, or null when there is none. */
export function newestReleaseVersion(tags: readonly string[]): string | null {
  return tags
    .map(releaseVersion)
    .filter((version): version is string => version !== null)
    .reduce<string | null>((newest, version) => (newest === null || compareVersions(version, newest) > 0 ? version : newest), null);
}
