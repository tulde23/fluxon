/** The Stores module's bridge and its data (2026-12-17). Free of Node and React. Read-only: no call changes a store. */
import type { Transport } from '../../shared/module.ts';
import type { StoreView } from './model.ts';

/** A store's answer; `staleSince` when it didn't answer this time and an earlier answer is shown. */
export type ShownStore = StoreView & { readonly staleSince?: string; readonly detail?: string };

/** The app on a device: the newest screenshot taken on Devices, for the store's platform and the app's form. */
export interface StoreShot {
  readonly url: string;
  readonly at: string;
  readonly deviceName?: string;
}

/** The app on the store's own site; `exact` is false when only the site's front page is known. */
export interface StoreSite {
  readonly url: string;
  readonly exact: boolean;
}

export interface StoresSnapshot {
  /** When the stores were last read; null when they never were. */
  readonly at: string | null;
  readonly apps: readonly {
    readonly app: string;
    readonly watch: boolean;
    readonly stores: readonly (ShownStore & { readonly shot?: StoreShot; readonly site: StoreSite })[];
  }[];
}

export type StoresAnswer = { readonly ok: true; readonly value: StoresSnapshot } | { readonly ok: false; readonly problem: 'noProject' | 'uploading' };

export const StoresChannels = { view: 'stores:view', refresh: 'stores:refresh' } as const;

export interface StoresApi {
  /** What was last read, and today's screenshots. Never asks a store or Keylo. */
  view(): Promise<StoresAnswer>;

  /** Asks both stores. Keylo may ask for the identity check, once. */
  refresh(): Promise<StoresAnswer>;
}

export const storesBridge = ({ invoke }: Transport): StoresApi => ({
  view: () => invoke(StoresChannels.view) as Promise<StoresAnswer>,
  refresh: () => invoke(StoresChannels.refresh) as Promise<StoresAnswer>,
});
