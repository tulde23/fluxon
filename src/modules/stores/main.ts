/** The Stores module in the main process. A page names an app and a store of this project's; every other field is checked (actions.ts). */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { type Capture, isInside, listCaptures, mediaUrl } from '../../engine/captures.ts';
import { repoRoot } from '../../engine/repo.ts';
import { mediaRoots } from '../../main/media.ts';
import { type App, type Project, ProjectFileName, readProject } from '../../project/project.ts';
import type { MainModule } from '../../shared/module.ts';
import { listJobs } from '../builds/service.ts';
import { NotesLimit, parseAction } from './actions.ts';
import { type ActAnswer, type MetricsAnswer, type StoresAnswer, StoresChannels as C, type StoresProblem, type StoresSnapshot } from './api.ts';
import { maybeUploading, newestShot, storeSite } from './model.ts';
import { draftNotes } from './notes.ts';
import { mergeStores, messageKey, replaceStore, savedStores, saveStores, stillThere } from './saved.ts';
import { actOnStore, readMetrics, readStores } from './service.ts';

interface Loaded {
  readonly root: string;
  readonly project: Project;
}

function load(): Loaded | undefined {
  const root = repoRoot();
  const file = join(root, ProjectFileName);
  const project = existsSync(file) ? readProject(file).project : undefined;

  return project ? { root, project } : undefined;
}

/** A watch's app: its own version-code range, or its folder's name (as Devices tells it). */
const isWatch = (app: App | undefined): boolean => (app?.android?.versionCodeBase ?? 0) > 0 || /(^|[\\/])(wear|watch)/i.test(app?.root ?? '');

function snapshot({ root, project }: Loaded): StoresSnapshot {
  const saved = savedStores(root);
  const roots = mediaRoots();
  const captures: readonly Capture[] = listCaptures(root).filter((each) => roots.some((folder) => isInside(folder, each.file)));

  return {
    at: saved?.at || null,
    apps: stillThere(saved, project).map(({ app, stores }) => {
      const watch = isWatch(project.apps.find((each) => each.key === app));

      return {
        app,
        watch,
        stores: stores.map((store) => {
          const found = newestShot(captures, root, store.store === 'play' ? 'android' : 'ios', watch);

          const prefix = messageKey(store.store, store.id, '');
          const messages = Object.fromEntries(Object.entries(saved?.messages ?? {}).flatMap(([key, text]) => (key.startsWith(prefix) ? [[key.slice(prefix.length), text]] : [])));
          const shown = { ...store, site: storeSite(project, store), ...(Object.keys(messages).length > 0 ? { messages } : {}) };

          return found ? { ...shown, shot: { url: mediaUrl(found.file), at: found.at, ...(found.deviceName ? { deviceName: found.deviceName } : {}) } } : shown;
        }),
      };
    }),
  };
}

/**
 * One thing at a time per project, each its own approval in Keylo: a second press of the same
 * Refresh joins the first, and anything else waits for it to end.
 */
const going = new Map<string, { readonly kind: string; readonly work: Promise<unknown> }>();

function alone<T>(root: string, kind: string, start: () => Promise<T>): Promise<T> | { readonly ok: false; readonly problem: StoresProblem } {
  const now = going.get(root);

  if (now) {
    return now.kind === kind && kind !== 'act' ? (now.work as Promise<T>) : { ok: false, problem: 'busy' };
  }

  const work = start().finally(() => going.delete(root));

  going.set(root, { kind, work });

  return work;
}

const noProject = { ok: false, problem: 'noProject' } as const;
const MaxMessage = 20_000;

/** An app and a store of it, as a page named them. */
function named(project: Project, app: unknown, store: unknown) {
  const found = project.apps.find((each) => each.key === app);
  const id = store === 'play' ? found?.android?.id : store === 'appStore' ? found?.ios?.id : undefined;

  return found && id ? { app: found, store: store as 'play' | 'appStore', id } : undefined;
}

export const storesMain: MainModule = {
  register(ipc) {
    ipc.handle(C.view, (): StoresAnswer => {
      const loaded = load();

      return loaded ? { ok: true, value: snapshot(loaded) } : noProject;
    });

    ipc.handle(C.refresh, (): StoresAnswer | Promise<StoresAnswer> => {
      const loaded = load();

      if (!loaded) {
        return noProject;
      }

      if (listJobs().some(maybeUploading)) {
        return { ok: false, problem: 'uploading' };
      }

      const { root, project } = loaded;

      return alone(root, 'read', async (): Promise<StoresAnswer> => {
        const apps = await readStores(project, root);

        saveStores(root, mergeStores(savedStores(root), apps, new Date().toISOString()));

        return { ok: true, value: snapshot(loaded) };
      });
    });

    ipc.handle(C.act, (_event, raw: unknown): ActAnswer | Promise<ActAnswer> => {
      const loaded = load();

      if (!loaded) {
        return noProject;
      }

      const { root, project } = loaded;
      const action = parseAction(raw, project);

      if (!action) {
        throw new Error('Not an action Fluxon knows.');
      }

      if (action.store === 'play' && listJobs().some(maybeUploading)) {
        return { ok: false, problem: 'uploading' };
      }

      return alone(root, 'act', async (): Promise<ActAnswer> => {
        const { result, view } = await actOnStore(project, root, action);

        if (view) {
          saveStores(root, replaceStore(savedStores(root), action.app, view, new Date().toISOString()));
        }

        return { ok: true, result, value: snapshot(loaded) };
      });
    });

    ipc.handle(C.notes, (_event, app: unknown, store: unknown) => {
      const loaded = load();
      const target = loaded && named(loaded.project, app, store);

      if (!loaded || !target) {
        throw new Error('Not an app of this project.');
      }

      const view = savedStores(loaded.root)?.apps.find((each) => each.app === target.app.key)?.stores.find((each) => each.store === target.store);

      return draftNotes(loaded.root, target.app, target.store, view, NotesLimit[target.store]);
    });

    ipc.handle(C.keepMessage, (_event, app: unknown, store: unknown, build: unknown, text: unknown): StoresAnswer => {
      const loaded = load();
      const target = loaded && named(loaded.project, app, store);
      const saved = loaded && savedStores(loaded.root);

      if (!loaded || !target || !saved || typeof build !== 'string' || !/^[\w.-]{1,40}$/.test(build) || typeof text !== 'string' || text.length > MaxMessage) {
        throw new Error('Not a rejection of this project.');
      }

      const key = messageKey(target.store, target.id, build);
      const { [key]: _before, ...others } = saved.messages ?? {};

      saveStores(loaded.root, { ...saved, messages: text.trim() ? { ...others, [key]: text.trim() } : others });

      return { ok: true, value: snapshot(loaded) };
    });

    ipc.handle(C.metrics, (): MetricsAnswer => {
      const loaded = load();

      return loaded ? { ok: true, value: savedStores(loaded.root)?.metrics ?? { at: null, listings: [] } } : noProject;
    });

    ipc.handle(C.refreshMetrics, (): MetricsAnswer | Promise<MetricsAnswer> => {
      const loaded = load();

      if (!loaded) {
        return noProject;
      }

      const { root, project } = loaded;

      return alone(root, 'metrics', async (): Promise<MetricsAnswer> => {
        const value = { at: new Date().toISOString(), listings: await readMetrics(project, root) };

        saveStores(root, { ...(savedStores(root) ?? { at: '', apps: [] }), metrics: value });

        return { ok: true, value };
      });
    });
  },
};
