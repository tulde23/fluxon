/** The Stores module's bridge and its data (2026-12-17). Free of Node and React. Only `act` changes a store. */
import type { Transport } from '../../shared/module.ts';
import type { ActionResult, StoreAction } from './actions.ts';
import type { ListingMetrics } from './metrics.ts';
import type { StoreId, StoreView } from './model.ts';
import type { NotesDraft } from './notes.ts';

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
    readonly stores: readonly (ShownStore & { readonly shot?: StoreShot; readonly site: StoreSite; readonly messages?: Readonly<Record<string, string>> })[];
  }[];
}

export type StoresAnswer = { readonly ok: true; readonly value: StoresSnapshot } | { readonly ok: false; readonly problem: StoresProblem };

export type StoresProblem = 'noProject' | 'uploading' | 'busy';

/** What an action did, and the stores as they are after it. */
export type ActAnswer = { readonly ok: true; readonly result: ActionResult; readonly value: StoresSnapshot } | { readonly ok: false; readonly problem: StoresProblem };

export interface MetricsSnapshot {
  readonly at: string | null;
  readonly listings: readonly ListingMetrics[];
}

export type MetricsAnswer = { readonly ok: true; readonly value: MetricsSnapshot } | { readonly ok: false; readonly problem: StoresProblem };

export const StoresChannels = {
  view: 'stores:view',
  refresh: 'stores:refresh',
  act: 'stores:act',
  notes: 'stores:notes',
  keepMessage: 'stores:keep-message',
  metrics: 'stores:metrics',
  refreshMetrics: 'stores:refresh-metrics',
} as const;

export interface StoresApi {
  /** What was last read, and today's screenshots. Never asks a store or Keylo. */
  view(): Promise<StoresAnswer>;

  /** Asks both stores. Keylo may ask for the identity check, once. */
  refresh(): Promise<StoresAnswer>;

  /** One change on one store, already confirmed by the person. Main checks every field; the store is read again after. */
  act(action: StoreAction): Promise<ActAnswer>;

  /** A draft of what's new since the live build, from git and GitHub. Asks no store. */
  notes(app: string, store: StoreId): Promise<NotesDraft>;

  /** Keeps (or, empty, forgets) a rejection's message, pasted from the store's site, with its build. */
  keepMessage(app: string, store: StoreId, build: string, text: string): Promise<StoresAnswer>;

  /** The figures last read. Never asks a store. */
  metrics(): Promise<MetricsAnswer>;

  refreshMetrics(): Promise<MetricsAnswer>;
}

export const storesBridge = ({ invoke }: Transport): StoresApi => ({
  view: () => invoke(StoresChannels.view) as Promise<StoresAnswer>,
  refresh: () => invoke(StoresChannels.refresh) as Promise<StoresAnswer>,
  act: (action) => invoke(StoresChannels.act, action) as Promise<ActAnswer>,
  notes: (app, store) => invoke(StoresChannels.notes, app, store) as Promise<NotesDraft>,
  keepMessage: (app, store, build, text) => invoke(StoresChannels.keepMessage, app, store, build, text) as Promise<StoresAnswer>,
  metrics: () => invoke(StoresChannels.metrics) as Promise<MetricsAnswer>,
  refreshMetrics: () => invoke(StoresChannels.refreshMetrics) as Promise<MetricsAnswer>,
});
