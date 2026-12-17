/** `fluxon stores [app]`: what's live, in review and in testing on both stores. Read-only. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type StoresText from '../../../locales/en-US/stores.json';
import { repoRoot } from '../../engine/repo.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { readStores } from './service.ts';

const t = loadT<typeof StoresText>('stores');

const stores: CliCommand = {
  name: 'stores',
  usage: "stores [app]   what's live, in review and in testing on the App Store and Google Play",
  async run(args, json) {
    if (args.length > 1) {
      return 2;
    }

    const dir = repoRoot();
    const file = join(dir, ProjectFileName);
    const project = existsSync(file) ? readProject(file).project : undefined;

    if (!project) {
      console.error(t('cli.noProject'));

      return 1;
    }

    const [app] = args;

    if (app !== undefined && !project.apps.some((each) => each.key === app)) {
      console.error(t('cli.noApp', { app, apps: project.apps.map((each) => each.key).join(', ') }));

      return 1;
    }

    const found = (await readStores(project, dir)).filter((each) => app === undefined || each.app === app);

    if (json) {
      console.log(JSON.stringify(found, null, 2));
    } else {
      for (const each of found) {
        console.log(t('cli.app', { app: each.app }));

        for (const store of each.stores) {
          console.log(t('cli.store', { store: t(`stores.${store.store}`), id: store.id }));

          if (!store.ok) {
            console.log(t('cli.problem', { problem: t(`problems.${store.problem}`, { detail: store.detail ?? '' }) }));
            continue;
          }

          if (store.releases.length === 0) {
            console.log(t('cli.none'));
          }

          for (const release of store.releases) {
            const state = release.state === 'other' && release.raw ? release.raw : t(`states.${release.state}`);

            console.log(
              t('cli.release', {
                stage: t(`stages.${release.stage}`).padEnd(8),
                version: `${release.version ?? '?'} (${release.build ?? '?'})`.padEnd(18),
                state: (release.percent === undefined ? state : t('cli.percent', { state, percent: release.percent })).padEnd(24),
                where: release.where,
              }),
            );
          }
        }
      }
    }

    return found.some((each) => each.stores.some((store) => !store.ok && store.problem !== 'noKey')) ? 1 : 0;
  },
};

export const storesCli: readonly CliCommand[] = [stores];
