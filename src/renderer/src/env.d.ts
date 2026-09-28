import type { OrbInsightsApi } from '../../shared/types.ts';

declare global {
  interface Window {
    /** Set by the preload; the window's only way out. */
    readonly orb: OrbInsightsApi;
  }
}
