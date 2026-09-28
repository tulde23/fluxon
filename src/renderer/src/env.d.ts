import type { OrbInsightsApi } from '../../preload/bridges.ts';

declare global {
  interface Window {
    /** Set by the preload; the window's only way out. One bridge per module. */
    readonly orb: OrbInsightsApi;
  }
}

