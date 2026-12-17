/** The Stores module in the main process: no call takes an argument, so a page can name nothing. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { type Capture, isInside, listCaptures, mediaUrl } from '../../engine/captures.ts';
import { repoRoot } from '../../engine/repo.ts';
import { mediaRoots } from '../../main/media.ts';
import { type App, type Project, ProjectFileName, readProject } from '../../project/project.ts';
import type { MainModule } from '../../shared/module.ts';
import { listJobs } from '../builds/service.ts';
import { type StoresAnswer, StoresChannels as C, type StoresSnapshot } from './api.ts';
import { maybeUploading, newestShot, storeSite } from './model.ts';
import { mergeStores, savedStores, saveStores, stillThere } from './saved.ts';
import { readStores } from './service.ts';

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
    at: saved?.at ?? null,
    apps: stillThere(saved, project).map(({ app, stores }) => {
      const watch = isWatch(project.apps.find((each) => each.key === app));

      return {
        app,
        watch,
        stores: stores.map((store) => {
          const found = newestShot(captures, root, store.store === 'play' ? 'android' : 'ios', watch);

          const shown = { ...store, site: storeSite(project, store) };

          return found ? { ...shown, shot: { url: mediaUrl(found.file), at: found.at, ...(found.deviceName ? { deviceName: found.deviceName } : {}) } } : shown;
        }),
      };
    }),
  };
}

/** One read at a time per project: a second press joins the first rather than asking Keylo again. */
const reading = new Map<string, Promise<StoresAnswer>>();

export const storesMain: MainModule = {
  register(ipc) {
    ipc.handle(C.view, (): StoresAnswer => {
      const loaded = load();

      return loaded ? { ok: true, value: snapshot(loaded) } : { ok: false, problem: 'noProject' };
    });

    ipc.handle(C.refresh, (): StoresAnswer | Promise<StoresAnswer> => {
      const loaded = load();

      if (!loaded) {
        return { ok: false, problem: 'noProject' };
      }

      const { root, project } = loaded;
      const going = reading.get(root);

      if (going) {
        return going;
      }

      if (listJobs().some(maybeUploading)) {
        return { ok: false, problem: 'uploading' };
      }

      const work = readStores(project, root)
        .then((apps): StoresAnswer => {
          saveStores(root, mergeStores(savedStores(root), apps, new Date().toISOString()));

          return { ok: true, value: snapshot(loaded) };
        })
        .finally(() => reading.delete(root));

      reading.set(root, work);

      return work;
    });
  },
};
