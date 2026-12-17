/**
 * The stores' last answer, kept per project in `stores.json` beside the settings, since
 * every read may ask for an identity check. Versions and states only, never a key.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { settingsFile } from '../../engine/settings.ts';
import type { Project } from '../../project/project.ts';
import type { MetricsSnapshot, ShownStore } from './api.ts';

export interface SavedStores {
  readonly at: string;
  readonly apps: readonly { readonly app: string; readonly stores: readonly ShownStore[] }[];

  /** Rejection messages the person pasted, by `<store>:<id>:<build>`: no API gives them. */
  readonly messages?: Readonly<Record<string, string>>;

  readonly metrics?: MetricsSnapshot;
}

const file = (): string => join(dirname(settingsFile()), 'stores.json');

function readAll(): Record<string, SavedStores> {
  try {
    const found = JSON.parse(readFileSync(file(), 'utf8')) as unknown;

    return typeof found === 'object' && found !== null && !Array.isArray(found) ? (found as Record<string, SavedStores>) : {};
  } catch {
    return {};
  }
}

export const savedStores = (root: string): SavedStores | undefined => readAll()[root];

export function saveStores(root: string, value: SavedStores): void {
  const temp = `${file()}.${process.pid}.tmp`;

  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(temp, JSON.stringify({ ...readAll(), [root]: value }, null, 2));
  renameSync(temp, file());
}

/** A store that didn't answer keeps its earlier answer, marked; one that refused the key doesn't. */
export function mergeStores(before: SavedStores | undefined, apps: SavedStores['apps'], at: string): SavedStores {
  return {
    ...before,
    at,
    apps: apps.map(({ app, stores }) => ({
      app,
      stores: stores.map((store): ShownStore => {
        const had = before?.apps.find((each) => each.app === app)?.stores.find((each) => each.store === store.store && each.id === store.id);

        return !store.ok && store.problem === 'failed' && before && had?.ok ? { ...had, staleSince: had.staleSince ?? before.at, ...(store.detail ? { detail: store.detail } : {}) } : store;
      }),
    })),
  };
}

export const messageKey = (store: string, id: string, build: string): string => `${store}:${id}:${build}`;

/** One store's new answer in its place, after an action on it; the others as they were. */
export function replaceStore(before: SavedStores | undefined, app: string, view: ShownStore, at: string): SavedStores {
  const apps = before?.apps ?? [];
  const now = mergeStores(before, [{ app, stores: [view] }], at).apps[0]?.stores[0] ?? view;

  return {
    ...before,
    at: before?.at ?? at,
    apps: apps.some((each) => each.app === app)
      ? apps.map((each) => (each.app !== app ? each : { app, stores: each.stores.some((store) => store.store === view.store) ? each.stores.map((store) => (store.store === view.store ? now : store)) : [...each.stores, now] }))
      : [...apps, { app, stores: [now] }],
  };
}

/** The saved answer as the project is now: an app or store id it no longer has is dropped. */
export const stillThere = (saved: SavedStores | undefined, project: Project): SavedStores['apps'] =>
  (saved?.apps ?? []).flatMap(({ app, stores }) => {
    const now = project.apps.find((each) => each.key === app);

    return now ? [{ app, stores: stores.filter((store) => store.id === (store.store === 'play' ? now.android?.id : now.ios?.id)) }] : [];
  });
