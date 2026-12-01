/**
 * The setup steps a tab shows for a folder with no fluxon.yaml (2026-12-01): `fluxon init`
 * on screen. The apps are read as `init` reads them (project/detect.ts), the Mac is asked
 * about the iOS ones as `init` asks (project/probe.ts), and the file is `init`'s own text,
 * with what the person changed or chose (a name, an id, a Keylo key, where the version is)
 * written in, and nothing written until they say so.
 *
 * Every handler acts on the asking tab's own folder, never one the page names. What the
 * page sends back is checked here field by field before any of it reaches the file, and
 * the file must read back with no error before it is written, never over one that exists.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ipcMain, type WebContents } from 'electron';

import projectText from '../../locales/en-US/project.json';
import { publish } from '../engine/events.ts';
import { projectRecord, updateProject } from '../engine/projects.ts';
import { macHost } from '../engine/settings.ts';
import { detectApps, detectWear, initText, projectNameOf, withMac } from '../project/detect.ts';
import { findKeylo, keyloItems } from '../project/keylo.ts';
import { probeMac } from '../project/probe.ts';
import { parseProject, ProjectFileName } from '../project/project.ts';
import { cleanPlan, keyCandidates } from '../project/setupPlan.ts';
import { SettingsChannels as C, type SetupFound, type SetupKeys, type SetupMac, type SetupPlan, type SetupPreview } from '../modules/settings/api.ts';
import { createT } from '../shared/i18n.ts';
import { isSafeMacPath } from '../shared/settings.ts';
import { reopenTab, tabFolder } from './windows.ts';

const t = createT(projectText);

function preview(folder: string, plan: SetupPlan): SetupPreview {
  const text = initText(plan.name, plan.apps, t, { ...(plan.marketing !== undefined ? { marketing: plan.marketing } : {}), numbers: plan.numbers, ...(plan.devices ? { devices: plan.devices } : {}) });
  const read = parseProject(text, folder);

  return { text, problems: read.problems.map(({ severity, line, code, values }) => ({ severity, line, code, values })) };
}

function folderOf(contents: WebContents): string {
  const folder = tabFolder(contents);

  if (!folder) {
    throw new Error('This tab has no folder to set up');
  }

  return folder;
}

export function registerSetupHandlers(): void {
  ipcMain.handle(C.setupDetect, (event): SetupFound => {
    const folder = folderOf(event.sender);
    const apps = detectApps(folder);
    const macRepo = projectRecord(folder)?.macRepo;

    return { folder, name: projectNameOf(apps, folder), apps, ...(macRepo ? { macRepo } : {}), macHost: macHost(), wear: detectWear(folder, apps) };
  });

  ipcMain.handle(C.setupMac, async (event, rawApps: unknown, rawRepo: unknown): Promise<SetupMac> => {
    const folder = folderOf(event.sender);
    const plan = cleanPlan({ name: 'x', apps: rawApps });
    const typed = typeof rawRepo === 'string' && rawRepo.trim() !== '' ? rawRepo.trim() : undefined;

    if (typed !== undefined && !isSafeMacPath(typed)) {
      return { ok: false, reason: `Not a Mac path Fluxon will use: ${typed}` };
    }

    // The checkout there is this project's, kept for it as Settings → This project keeps it.
    if (typed !== undefined) {
      updateProject(folder, { macRepo: typed });
    }

    const repo = typed ?? projectRecord(folder)?.macRepo;
    const probe = await probeMac(
      macHost(),
      repo,
      plan.apps.filter((app) => app.ios).map((app) => app.root),
    );

    if (!probe.ok) {
      return { ok: false, reason: probe.reason };
    }

    return {
      ok: true,
      apps: withMac(plan.apps, probe.findings),
      checkout: probe.findings.checkout,
      teams: probe.findings.distributionTeams,
      appStoreKeys: probe.findings.appStoreKeys.length,
    };
  });

  ipcMain.handle(C.setupKeys, async (): Promise<SetupKeys> => {
    const keylo = await findKeylo();

    if (!keylo.ok) {
      return { keylo: false, signing: [], play: [], appStore: [] };
    }

    try {
      return { keylo: true, ...keyCandidates((await keyloItems(keylo.path)).keys()) };
    } catch {
      return { keylo: true, signing: [], play: [], appStore: [] };
    }
  });

  ipcMain.handle(C.setupPreview, (event, raw: unknown): SetupPreview => preview(folderOf(event.sender), cleanPlan(raw)));

  ipcMain.handle(C.setupWrite, (event, raw: unknown): SetupPreview => {
    const folder = folderOf(event.sender);
    const file = join(folder, ProjectFileName);
    const result = preview(folder, cleanPlan(raw));

    if (existsSync(file)) {
      throw new Error(`${file} is there already; Fluxon never writes over one`);
    }

    if (result.problems.some((problem) => problem.severity === 'error')) {
      return result;
    }

    // `wx`: never over a file that appeared since the check above.
    writeFileSync(file, result.text, { encoding: 'utf8', flag: 'wx' });
    publish('project.changed', { root: folder });
    reopenTab(event.sender);

    return result;
  });
}
