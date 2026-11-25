/**
 * A window per project (2026-11-24), as VS Code has a window per folder.
 *
 * Main keeps which project each window holds. Every IPC request runs inside its
 * window's project scope (`scopedIpc`, engine/projectScope.ts), so the settings the
 * modules read (the checkout here and on the Mac, the GitHub account) answer for that
 * window, and work a request starts, a build's later steps included, keeps that answer.
 * What is not any project's stays shared by every window: devices, machines, the build
 * queue, Keylo and updates.
 *
 * Opening a project that already has a window brings that window forward. A window can
 * also have no project: it shows the recent list until one is chosen.
 */
import { join } from 'node:path';

import { app, BrowserWindow, dialog, ipcMain, type IpcMain, shell, type WebContents } from 'electron';

import shellText from '../../locales/en-US/shell.json';
import { checkoutState, switchToDefault } from '../engine/checkout.ts';
import { publish } from '../engine/events.ts';
import { run, text } from '../engine/exec.ts';
import { inProject, type ProjectScope } from '../engine/projectScope.ts';
import { forgetProject, listProjects, projectName, projectRecord, readProjects, recordOpened, sameFolder, scopeOf } from '../engine/projects.ts';
import { isRepoFolder } from '../engine/repo.ts';
import { tidyFolder } from '../engine/settings.ts';
import { pull } from '../modules/builds/pull.ts';
import { listJobs } from '../modules/builds/service.ts';
import { type OpenResult, type OpenWhere, type ProjectBranch, type ProjectPullResult, type RecentProject, SettingsChannels as C, type WindowProject } from '../modules/settings/api.ts';
import type { OpenProject } from '../shared/events.ts';
import { createT } from '../shared/i18n.ts';

const t = createT(shellText);

/**
 * The window and taskbar icon: the mark on its tile (assets/icon.svg), written to
 * icon.png by `npm run icons`, never drawn by hand.
 */
const Icon = join(__dirname, '..', '..', 'assets', 'icon.png');

/** Each window's project folder, by its web contents' id; absent for a window with none. */
const projectOf = new Map<number, string>();

const windowOf = (root: string): BrowserWindow | undefined =>
  BrowserWindow.getAllWindows().find((window) => {
    const held = projectOf.get(window.webContents.id);

    return held !== undefined && sameFolder(held, root);
  });

function openProjects(): OpenProject[] {
  return BrowserWindow.getAllWindows()
    .map((window) => projectOf.get(window.webContents.id))
    .filter((root): root is string => root !== undefined)
    .map((root) => ({ root, name: projectName(root) }));
}

const announce = () => publish('windows.changed', { open: openProjects() });

function titleFor(root: string | undefined): string {
  return root ? t('windowTitle', { project: projectName(root) }) : t('brand');
}

/** The scope a window's requests run in: its project's record, or nothing. */
function scopeFor(contents: WebContents): ProjectScope | undefined {
  const root = projectOf.get(contents.id);

  if (root === undefined) {
    return undefined;
  }

  return scopeOf(projectRecord(root) ?? { root, lastOpened: new Date().toISOString() });
}

/**
 * What the modules register their handlers on: `ipcMain`, with every request run in its
 * window's project. The modules themselves never see a window or a project.
 */
export const scopedIpc: Pick<IpcMain, 'handle'> = {
  handle: (channel, listener) => ipcMain.handle(channel, (event, ...args) => inProject(scopeFor(event.sender), () => listener(event, ...args))),
};

export function createWindow(root?: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    // --bg in styles.css: what shows before the page has drawn anything.
    backgroundColor: '#07161C',
    title: titleFor(root),
    icon: Icon,
    autoHideMenuBar: true,
    // Shown at ready-to-show, so the splash is the first thing drawn, not a blank frame.
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const id = window.webContents.id;

  if (root) {
    projectOf.set(id, root);
    recordOpened(root);
  }

  // The window says which project it holds; the page's own <title> never replaces that.
  window.on('page-title-updated', (event) => event.preventDefault());

  // Nothing in the window navigates anywhere; a link that tries opens in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }

    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    projectOf.delete(id);
    announce();
  });

  const devServer = process.env['ELECTRON_RENDERER_URL'];

  if (devServer) {
    void window.loadURL(devServer);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  announce();

  return window;
}

/**
 * Opens a project: forward if a window has it already, into `from` when asked for
 * `here`, otherwise in a window of its own. Only a folder that is a project opens.
 */
export function openProject(folder: string, where: OpenWhere, from?: BrowserWindow): OpenResult {
  const root = tidyFolder(folder);

  if (!isRepoFolder(root)) {
    return { outcome: 'notProject', folder: root };
  }

  const existing = windowOf(root);

  if (existing) {
    if (existing.isMinimized()) {
      existing.restore();
    }

    existing.focus();

    return { outcome: 'focused' };
  }

  if (where === 'here' && from) {
    projectOf.set(from.webContents.id, root);
    recordOpened(root);
    from.setTitle(titleFor(root));
    // Every module mounts afresh in the new project, as a new window's would.
    from.webContents.reload();
    announce();
  } else {
    createWindow(root);
  }

  return { outcome: 'opened' };
}

/** The project a launch names: `--project=<folder>`, or a folder as the last argument. */
export function projectArgument(argv: readonly string[]): string | undefined {
  const flag = argv.find((arg) => arg.startsWith('--project='));

  if (flag) {
    return flag.slice('--project='.length);
  }

  const last = argv.at(-1);

  return last && !last.startsWith('-') && isRepoFolder(tidyFolder(last)) ? last : undefined;
}

/** What the first window opens: the project named at launch, else the last one opened that is still there. */
export function firstProject(argv: readonly string[]): string | undefined {
  const named = projectArgument(argv);

  if (named && isRepoFolder(tidyFolder(named))) {
    return tidyFolder(named);
  }

  return readProjects()
    .sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))
    .find((record) => isRepoFolder(record.root))?.root;
}

const where = (value: unknown): OpenWhere => (value === 'here' ? 'here' : 'new');

/**
 * A folder a window may run git in: one on the recent list, never any path a window
 * names. The switcher only offers these, so anything else is refused.
 */
function recentRoot(raw: unknown): string {
  const root = typeof raw === 'string' ? listProjects().find((project) => sameFolder(project.root, raw))?.root : undefined;

  if (!root) {
    throw new Error('Not a project on the recent list');
  }

  return root;
}

/** A build running in this project's checkout, which a pull or a switch would move under it. */
function buildIn(root: string): string | undefined {
  return listJobs().find((job) => job.status === 'running' && job.project !== undefined && sameFolder(job.project, root))?.command;
}

/** The calls a window makes about projects and windows, on the Settings bridge's channels. */
export function registerWindowHandlers(): void {
  ipcMain.handle(C.project, (event): WindowProject | null => {
    const root = projectOf.get(event.sender.id);

    return root ? { root, name: projectName(root) } : null;
  });

  ipcMain.handle(C.projects, (): RecentProject[] => {
    const open = openProjects();

    return listProjects().map(({ root, name, lastOpened, available, hasProjectFile }) => ({
      root,
      name,
      lastOpened,
      available,
      hasProjectFile,
      open: open.some((project) => sameFolder(project.root, root)),
    }));
  });

  ipcMain.handle(C.openProject, (event, root: unknown, to: unknown) => {
    if (typeof root !== 'string' || root.length > 1024) {
      throw new Error('Not a folder');
    }

    return openProject(root, where(to), BrowserWindow.fromWebContents(event.sender) ?? undefined);
  });

  ipcMain.handle(C.chooseProject, async (event, to: unknown): Promise<OpenResult> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = { title: t('projects.chooseTitle'), properties: ['openDirectory'] };
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    const folder = chosen.canceled ? undefined : chosen.filePaths[0];

    return folder ? openProject(folder, where(to), owner ?? undefined) : { outcome: 'cancelled' };
  });

  ipcMain.handle(C.projectBranches, async (): Promise<Record<string, ProjectBranch>> => {
    const roots = listProjects()
      .filter((project) => project.available)
      .map((project) => project.root);
    const states = await Promise.all(roots.map((root) => checkoutState(root).catch(() => null)));

    return Object.fromEntries(roots.map((root, index) => [root, states[index] ?? null]));
  });

  ipcMain.handle(C.pullProject, async (_event, raw: unknown): Promise<ProjectPullResult> => {
    const root = recentRoot(raw);
    const busy = buildIn(root);

    if (busy) {
      return { outcome: 'failed', detail: t('projects.busy', { command: busy }) };
    }

    const report = await pull('local', async (args) => {
      const result = await run('git', ['-C', root, ...args], { timeoutMs: 120_000 });

      return { code: result.code, out: text(result), err: result.stderr };
    });

    publish('checkout.changed', { root });

    return {
      outcome: report.outcome,
      ...(report.branch ? { branch: report.branch } : {}),
      ...(report.detail ? { detail: report.detail } : {}),
      ...(report.blockers ? { blockers: report.blockers } : {}),
    };
  });

  ipcMain.handle(C.switchToDefault, async (_event, raw: unknown) => {
    const root = recentRoot(raw);
    const busy = buildIn(root);
    const report = await switchToDefault(root, busy ? t('projects.busy', { command: busy }) : undefined);

    if (report.outcome === 'switched' || report.outcome === 'pulled') {
      publish('checkout.changed', { root });
    }

    return report;
  });

  ipcMain.handle(C.forgetProject, (_event, root: unknown) => {
    if (typeof root === 'string') {
      forgetProject(root);
      announce();
    }
  });

  ipcMain.handle(C.newWindow, () => {
    createWindow();
  });

  // A second launch (the .exe again, or a shortcut) opens a window here, in this one
  // process, so every window shares the devices, the build queue and the updater.
  app.on('second-instance', (_event, argv) => {
    const named = projectArgument(argv);

    if (named) {
      openProject(named, 'new');
    } else {
      createWindow();
    }
  });
}
