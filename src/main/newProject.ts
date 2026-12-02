/**
 * The New project page's handlers (2026-12-02): `fluxon new` on screen. A New tab asks; the
 * project is made by src/project/createProject.ts exactly as the command makes it, its
 * steps and output sent back to the asking tab alone, and the page opens it in that tab.
 *
 * What the page sends is checked field by field there, never trusted; the only folder it
 * can name is the one the project is made in, which must exist, and the project's own
 * folder must not.
 */
import { homedir } from 'node:os';
import { dirname } from 'node:path';

import { dialog, ipcMain } from 'electron';

import createText from '../../locales/en-US/create.json';
import projectText from '../../locales/en-US/project.json';
import { signedInAccounts } from '../engine/gh.ts';
import { listProjects, updateProject } from '../engine/projects.ts';
import { SettingsChannels as C, SettingsEvents, type NewProjectStart } from '../modules/settings/api.ts';
import { createProject } from '../project/createProject.ts';
import type { CreateResult } from '../project/createWords.ts';
import { checkRequest, type RequestProblem } from '../project/scaffold.ts';
import { createT } from '../shared/i18n.ts';
import { ownerOf } from './owner.ts';

const words = { project: createT(projectText), create: createT(createText) };

export function registerNewProjectHandlers(): void {
  ipcMain.handle(C.newProjectStart, async (): Promise<NewProjectStart> => {
    const newest = listProjects()[0];
    const accounts = await signedInAccounts().catch(() => null);

    return {
      parent: newest ? dirname(newest.root) : homedir(),
      accounts: accounts === null ? null : accounts.filter((account) => account.ok).map(({ login, active }) => ({ login, active })),
    };
  });

  ipcMain.handle(C.chooseNewParent, async (event, current: unknown): Promise<string | null> => {
    const owner = ownerOf(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: words.create('page.chooseTitle'),
      properties: ['openDirectory', 'createDirectory'],
      ...(typeof current === 'string' && current ? { defaultPath: current } : {}),
    };
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);

    return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
  });

  ipcMain.handle(C.checkNewProject, (_event, raw: unknown): readonly RequestProblem[] => {
    const checked = checkRequest(raw);

    return 'problems' in checked ? checked.problems : [];
  });

  ipcMain.handle(C.createNewProject, async (event, raw: unknown): Promise<CreateResult> => {
    const sender = event.sender;
    const result = await createProject(raw, words, (progress) => {
      if (!sender.isDestroyed()) {
        sender.send(SettingsEvents.newProjectProgress, progress);
      }
    });

    // The account that made its repository is the one its tab uses for GitHub.
    if (result.ok && result.account) {
      updateProject(result.folder, { githubAccount: result.account });
    }

    return result;
  });
}
