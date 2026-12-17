/**
 * The stores' last answer, kept per project in `stores.json` beside the settings, since
 * every read may ask for an identity check. Versions and states only, never a key.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { settingsFile } from '../../engine/settings.ts';
import type { Project } from '../../project/project.ts';
import type { ShownStore } from './api.ts';

export interface SavedStores {
  readonly at: string;
  readonly apps: readonly { readonly app: string; readonly stores: readonly ShownStore[] }[];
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

/** The saved answer as the project is now: an app or store id it no longer has is dropped. */
export const stillThere = (saved: SavedStores | undefined, project: Project): SavedStores['apps'] =>
  (saved?.apps ?? []).flatMap(({ app, stores }) => {
    const now = project.apps.find((each) => each.key === app);

    return now ? [{ app, stores: stores.filter((store) => store.id === (store.store === 'play' ? now.android?.id : now.ios?.id)) }] : [];
  });
