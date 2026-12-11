/**
 * A tab per project (2026-12-01), as a browser has a tab per page. It was a window per
 * project (2026-11-24, as VS Code has one per folder) until a project turned out to be
 * something to flip between, not to arrange on the screen.
 *
 * A window is a `BaseWindow` holding two kinds of `WebContentsView`: the strip across the
 * top (the renderer with `?view=strip`, src/renderer/src/TabStrip.tsx), which is also the
 * title bar, and one page per tab under it. Each tab is still a whole page of its own, so
 * every module sees one project exactly as it did in a window of its own: main keeps which
 * project each page holds, by its web contents' id, and every IPC request runs inside that
 * project's scope (`scopedIpc`, engine/projectScope.ts), so the settings the modules read
 * (the checkout here and on the Mac, the GitHub account) answer for that tab, through every
 * await and child process the request starts. A tab that isn't showing stays loaded, so a
 * log, a boot or a scroll position is where it was. What is not any project's stays shared
 * by every tab: devices, machines, the build queue, Keylo and updates.
 *
 * Opening a project that already has a tab shows that tab. A tab can have no project (a
 * New tab: the recent list), or a folder with no fluxon.yaml yet, which shows the setup
 * steps (src/main/setup.ts). The tabs are kept for the next start (`tabs.json`).
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { app, BaseWindow, dialog, ipcMain, type IpcMain, Menu, type MenuItemConstructorOptions, nativeImage, shell, type WebContents, WebContentsView } from 'electron';

import shellText from '../../locales/en-US/shell.json';
import { projectFlags } from '../engine/appLaunch.ts';
import { checkoutState, listBranches, switchTo, switchToDefault } from '../engine/checkout.ts';
import { publish } from '../engine/events.ts';
import { run, text } from '../engine/exec.ts';
import { inProject, type ProjectScope } from '../engine/projectScope.ts';
import { forgetProject, listProjects, projectName, projectRecord, readProjects, recordOpened, sameFolder, scopeOf, setPinned } from '../engine/projects.ts';
import { isRepoFolder } from '../engine/repo.ts';
import { findProjectIcon } from '../project/projectIcon.ts';
import { settingsFile, tidyFolder } from '../engine/settings.ts';
import { pull } from '../modules/builds/pull.ts';
import { listJobs } from '../modules/builds/service.ts';
import {
  type OpenResult,
  type OpenWhere,
  type ProjectBranch,
  type ProjectPullResult,
  type RecentProject,
  SettingsChannels as C,
  type TabsView,
  type TabView,
  type WindowProject,
} from '../modules/settings/api.ts';
import type { OpenProject } from '../shared/events.ts';
import { createT } from '../shared/i18n.ts';
import { ownerOf } from './owner.ts';
import { afterClose, moved, parseSession, ReopenDepth, type Session, shortcutFor, type TabShortcut, targetIndex } from './tabsModel.ts';

const t = createT(shellText);

/**
 * The window and taskbar icon: the mark on its tile (assets/icon.svg), written to
 * icon.png by `npm run icons`, never drawn by hand.
 */
const Icon = join(__dirname, '..', '..', 'assets', 'icon.png');

/** The strip's height: the title bar's, so Windows draws its buttons at this height too. */
export const StripHeight = 40;

/** --bar and --bg in styles.css: what shows before each page has drawn anything. */
const BarColour = '#051116';
const PageColour = '#07161C';

const mac = process.platform === 'darwin';

/** Room for the system's window buttons: the Mac's three at the left, Windows' three at the right. */
const InsetLeft = mac ? 78 : 0;
const InsetRight = mac ? 0 : 140;

interface Tab {
  readonly id: number;
  readonly view: WebContentsView;
}

interface Shell {
  readonly window: BaseWindow;
  readonly strip: WebContentsView;
  tabs: Tab[];
  active: number;

  /** Folders of the tabs closed here, newest last, for Ctrl+Shift+T. */
  closed: string[];
}

const shells: Shell[] = [];

/** Each tab's project folder, by its page's web contents id; absent for a New tab. */
const projectOf = new Map<number, string>();

/** The first tab of a run shows the splash; every later one opens straight onto its project. */
let splashShown = false;

const webPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
} as const;

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Whether a tab's folder still lacks fluxon.yaml, and so shows the setup steps. */
const needsSetup = (root: string): boolean => !isRepoFolder(root);

const tabRoot = (tab: Tab): string | undefined => projectOf.get(tab.view.webContents.id);

const activeTab = (owner: Shell): Tab | undefined => owner.tabs.find((tab) => tab.id === owner.active);

/** The window a page belongs to, strip or tab. */
const shellOf = (contents: WebContents): Shell | undefined =>
  shells.find((owner) => owner.strip.webContents === contents || owner.tabs.some((tab) => tab.view.webContents === contents));

const tabOf = (contents: WebContents): { readonly owner: Shell; readonly tab: Tab } | undefined => {
  for (const owner of shells) {
    const tab = owner.tabs.find((candidate) => candidate.view.webContents === contents);

    if (tab) {
      return { owner, tab };
    }
  }

  return undefined;
};

/** Every page that hears application events: each window's strip and every tab. */
export function allPages(): WebContents[] {
  return shells.flatMap((owner) => [owner.strip.webContents, ...owner.tabs.map((tab) => tab.view.webContents)]).filter((contents) => !contents.isDestroyed());
}

/** The folder a tab holds, for the setup steps; undefined for a New tab or the strip. */
export const tabFolder = (contents: WebContents): string | undefined => projectOf.get(contents.id);

function openProjects(): OpenProject[] {
  return shells
    .flatMap((owner) => owner.tabs.map(tabRoot))
    .filter((root): root is string => root !== undefined)
    .map((root) => ({ root, name: projectName(root) }));
}

const sessionFile = (): string => join(dirname(settingsFile()), 'tabs.json');

/** The first window's tabs, for the next start. Losing it costs the tabs, never the app. */
function saveSession(): void {
  const owner = shells[0];

  if (!owner) {
    return;
  }

  const roots = owner.tabs.map((tab) => tabRoot(tab));
  const tabs = roots.filter((root): root is string => root !== undefined);
  const showing = tabRoot(activeTab(owner) ?? owner.tabs[0] ?? ({} as Tab));
  const session: Session = { tabs, active: Math.max(0, showing ? tabs.findIndex((root) => sameFolder(root, showing)) : 0) };

  try {
    writeFileSync(sessionFile(), `${JSON.stringify(session, null, 2)}\n`);
  } catch {
    // The next start opens the last project instead.
  }
}

function readSession(): Session | undefined {
  try {
    return parseSession(readFileSync(sessionFile(), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Tells everyone: the projects open (`windows.changed`), and this window's strip (`tabs.changed`). */
function announce(owner?: Shell): void {
  publish('windows.changed', { open: openProjects() });

  for (const each of owner ? [owner] : shells) {
    publish('tabs.changed', { window: each.window.id });
  }

  saveSession();
}

function titleFor(root: string | undefined): string {
  return root ? t('windowTitle', { project: projectName(root) }) : t('brand');
}

/**
 * The scope a tab's requests run in: its project's record, or nothing for a New tab and
 * for a folder still being set up, which has no project for a module to read yet.
 */
function scopeFor(contents: WebContents): ProjectScope | undefined {
  const root = projectOf.get(contents.id);

  if (root === undefined || needsSetup(root)) {
    return undefined;
  }

  return scopeOf(projectRecord(root) ?? { root, lastOpened: new Date().toISOString() });
}

/**
 * What the modules register their handlers on: `ipcMain`, with every request run in its
 * tab's project. The modules themselves never see a window, a tab or a project.
 */
export const scopedIpc: Pick<IpcMain, 'handle'> = {
  handle: (channel, listener) => ipcMain.handle(channel, (event, ...args) => inProject(scopeFor(event.sender), () => listener(event, ...args))),
};

/** The renderer, from the dev server or the built files, with a query naming what it shows. */
function load(contents: WebContents, query: Record<string, string>): void {
  const devServer = process.env['ELECTRON_RENDERER_URL'];
  const search = new URLSearchParams(query).toString();

  if (devServer) {
    void contents.loadURL(search ? `${devServer}?${search}` : devServer);
  } else {
    void contents.loadFile(join(__dirname, '../renderer/index.html'), { query });
  }
}

/** Nothing in a page navigates anywhere; a link that tries opens in the browser. */
function guard(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }

    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => event.preventDefault());
}

/** Lays the strip across the top and every tab under it; only the active tab is visible. */
function layout(owner: Shell): void {
  const { width, height } = owner.window.getContentBounds();

  owner.strip.setBounds({ x: 0, y: 0, width, height: StripHeight });

  for (const tab of owner.tabs) {
    tab.view.setBounds({ x: 0, y: StripHeight, width, height: Math.max(0, height - StripHeight) });
    tab.view.setVisible(tab.id === owner.active);
  }
}

function select(owner: Shell, id: number): void {
  const tab = owner.tabs.find((candidate) => candidate.id === id);

  if (!tab) {
    return;
  }

  owner.active = id;
  layout(owner);
  owner.window.setTitle(titleFor(tabRoot(tab)));

  if (!owner.window.isFocused()) {
    owner.window.focus();
  }

  tab.view.webContents.focus();
  announce(owner);
}

/** A key press in the strip or any tab, before the page sees it: the tab keys only. */
function onKeys(owner: Shell, contents: WebContents): void {
  contents.on('before-input-event', (event, input) => {
    const shortcut = shortcutFor(input, mac);

    if (shortcut) {
      event.preventDefault();
      void runShortcut(owner, shortcut);
    }
  });
}

async function runShortcut(owner: Shell, shortcut: TabShortcut): Promise<void> {
  if (shortcut.kind === 'new') {
    addTab(owner);

    return;
  }

  if (shortcut.kind === 'close') {
    await closeTab(owner, owner.active);

    return;
  }

  if (shortcut.kind === 'reopen') {
    const root = owner.closed.pop();

    if (root && isFolder(root)) {
      openProject(root, 'new', owner.strip.webContents);
    }

    return;
  }

  const current = owner.tabs.findIndex((tab) => tab.id === owner.active);
  const index = targetIndex(shortcut, Math.max(0, current), owner.tabs.length);
  const target = index === undefined ? undefined : owner.tabs[index];

  if (target) {
    select(owner, target.id);
  }
}

/** A new tab in `owner`: a project, a folder to set up, or a New tab. Shown unless `background`. */
function addTab(owner: Shell, root?: string, background = false): Tab {
  const view = new WebContentsView({ webPreferences });
  const tab: Tab = { id: view.webContents.id, view };

  view.setBackgroundColor(PageColour);
  owner.window.contentView.addChildView(view);
  guard(view.webContents);
  onKeys(owner, view.webContents);

  if (root) {
    projectOf.set(tab.id, root);
    recordOpened(root);
  }

  // A tab that crashes says so in its strip by closing; nothing else depends on it.
  view.webContents.on('render-process-gone', () => undefined);

  load(view.webContents, splashShown ? {} : { splash: '1' });
  splashShown = true;
  owner.tabs.push(tab);

  if (background) {
    layout(owner);
    announce(owner);
  } else {
    select(owner, tab.id);
  }

  return tab;
}

/** Removes a tab's page for good. */
function dropTab(owner: Shell, tab: Tab): void {
  const root = tabRoot(tab);

  if (root) {
    owner.closed = [...owner.closed.filter((folder) => !sameFolder(folder, root)), root].slice(-ReopenDepth);
  }

  projectOf.delete(tab.id);
  owner.window.contentView.removeChildView(tab.view);

  if (!tab.view.webContents.isDestroyed()) {
    tab.view.webContents.close();
  }
}

/** A build running in this project's checkout, which a pull or a switch would move under it. */
function buildIn(root: string): string | undefined {
  return listJobs().find((job) => job.status === 'running' && job.project !== undefined && sameFolder(job.project, root))?.command;
}

/**
 * Closes a tab. One whose project has a build running asks first; the build goes on either
 * way, since the queue isn't any tab's. The last tab closing leaves a New tab, as the strip
 * always has one; the window's own close button closes the window.
 */
async function closeTab(owner: Shell, id: number): Promise<void> {
  const tab = owner.tabs.find((candidate) => candidate.id === id);

  if (!tab) {
    return;
  }

  const root = tabRoot(tab);
  const busy = root ? buildIn(root) : undefined;

  if (busy && root) {
    const answer = await dialog.showMessageBox(owner.window, {
      type: 'question',
      buttons: [t('tabs.closeAnyway'), t('tabs.keepOpen')],
      defaultId: 1,
      cancelId: 1,
      message: t('tabs.closeBusy', { name: projectName(root) }),
      detail: t('tabs.closeBusyDetail', { command: busy }),
    });

    if (answer.response !== 0) {
      return;
    }
  }

  const next = afterClose(
    owner.tabs.map((each) => each.id),
    id,
    owner.active,
  );

  owner.tabs = owner.tabs.filter((each) => each.id !== id);
  dropTab(owner, tab);

  if (next === undefined) {
    addTab(owner);
  } else {
    select(owner, next);
  }
}

function moveTab(owner: Shell, id: number, to: number): void {
  const from = owner.tabs.findIndex((tab) => tab.id === id);

  if (from < 0) {
    return;
  }

  owner.tabs = moved(owner.tabs, from, to);
  announce(owner);
}

/** A window with its strip, and a tab for each folder given (a New tab if none). */
export function createWindow(roots: readonly string[] = [], showing = 0): BaseWindow {
  const window = new BaseWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: BarColour,
    title: t('brand'),
    icon: Icon,
    // The strip is the title bar: Windows draws its three buttons over the strip's right
    // end, and a Mac its three at the left, which the strip leaves room for.
    titleBarStyle: 'hidden',
    ...(mac ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { color: BarColour, symbolColor: '#8db0bb', height: StripHeight } }),
    show: false,
  });
  const strip = new WebContentsView({ webPreferences });
  const owner: Shell = { window, strip, tabs: [], active: -1, closed: [] };

  strip.setBackgroundColor(BarColour);
  window.contentView.addChildView(strip);
  guard(strip.webContents);
  onKeys(owner, strip.webContents);
  load(strip.webContents, { view: 'strip' });
  shells.push(owner);

  // Shown once the strip has drawn, so the first thing seen is the strip, not a blank frame.
  strip.webContents.once('did-finish-load', () => window.show());
  setTimeout(() => {
    if (!window.isDestroyed() && !window.isVisible()) {
      window.show();
    }
  }, 3_000);

  window.on('resize', () => layout(owner));
  window.on('closed', () => {
    for (const tab of owner.tabs) {
      projectOf.delete(tab.id);

      if (!tab.view.webContents.isDestroyed()) {
        tab.view.webContents.close();
      }
    }

    if (!strip.webContents.isDestroyed()) {
      strip.webContents.close();
    }

    shells.splice(shells.indexOf(owner), 1);
    announce();
  });

  const folders = roots.filter(isFolder);

  if (folders.length === 0) {
    addTab(owner);
  } else {
    folders.forEach((root) => addTab(owner, root, true));

    const first = owner.tabs[Math.min(Math.max(0, showing), owner.tabs.length - 1)];

    if (first) {
      select(owner, first.id);
    }
  }

  return window;
}

/**
 * Opens a folder: its tab shown if one has it already, into the asking tab when asked for
 * `here`, otherwise in a new tab of the asking window. A folder with no fluxon.yaml opens
 * too, onto the setup steps; only something that isn't a folder is refused.
 */
export function openProject(folder: string, where: OpenWhere, from?: WebContents): OpenResult {
  const root = tidyFolder(folder);

  if (!isFolder(root)) {
    return { outcome: 'notProject', folder: root };
  }

  for (const owner of shells) {
    const existing = owner.tabs.find((tab) => {
      const held = tabRoot(tab);

      return held !== undefined && sameFolder(held, root);
    });

    if (existing) {
      if (owner.window.isMinimized()) {
        owner.window.restore();
      }

      select(owner, existing.id);

      return { outcome: 'focused' };
    }
  }

  const asking = from ? tabOf(from) : undefined;
  const owner = asking?.owner ?? (from ? shellOf(from) : undefined) ?? shells[0];

  if (!owner) {
    createWindow([root]);

    return { outcome: 'opened' };
  }

  if (where === 'here' && asking) {
    projectOf.set(asking.tab.id, root);
    recordOpened(root);
    // Every module mounts afresh in the new project, as a new tab's would.
    asking.tab.view.webContents.reload();
    select(owner, asking.tab.id);
  } else {
    addTab(owner, root);
  }

  return { outcome: 'opened' };
}

/** Reloads a tab onto its own folder: after the setup steps write its fluxon.yaml. */
export function reopenTab(contents: WebContents): void {
  const found = tabOf(contents);

  if (found) {
    contents.reload();
    select(found.owner, found.tab.id);
  }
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

/**
 * The first window at launch: every `--project` the launch names, in order (an update
 * restarts with one for each tab that was open, update.ts), else the tabs kept from the
 * last run, else the last project opened.
 */
export function startWindow(argv: readonly string[]): void {
  const flagged = projectFlags(argv).map(tidyFolder);

  if (flagged.length > 0) {
    createWindow(flagged);

    return;
  }

  const named = projectArgument(argv);

  if (named) {
    createWindow([tidyFolder(named)]);

    return;
  }

  const session = readSession();
  const kept = session?.tabs.filter((root) => existsSync(root)) ?? [];

  if (session && kept.length > 0) {
    createWindow(kept, Math.min(session.active, kept.length - 1));

    return;
  }

  const last = firstProject([]);

  createWindow(last ? [last] : []);
}

export const windowCount = (): number => shells.length;

const where = (value: unknown): OpenWhere => (value === 'here' ? 'here' : 'new');

const tabId = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error('Not a tab');
  }

  return value;
};

/**
 * A folder a page may run git in: one on the recent list, never any path a page names.
 * The switcher only offers these, so anything else is refused.
 */
function recentRoot(raw: unknown): string {
  const root = typeof raw === 'string' ? listProjects().find((project) => sameFolder(project.root, raw))?.root : undefined;

  if (!root) {
    throw new Error('Not a project on the recent list');
  }

  return root;
}

/** Fast-forwards a checkout, unless a build is running in it (builds/pull.ts). */
async function pullRoot(root: string): Promise<ProjectPullResult> {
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
}

/**
 * Puts a checkout on its default branch, or on `branch` when one is named, up to date, unless a
 * build is running in it (engine/checkout.ts, which checks the name is a branch it lists).
 */
async function switchRoot(root: string, branch?: string) {
  const busy = buildIn(root);
  const waiting = busy ? t('projects.busy', { command: busy }) : undefined;
  const report = branch === undefined ? await switchToDefault(root, waiting) : await switchTo(root, branch, waiting);

  if (report.outcome === 'switched' || report.outcome === 'pulled') {
    publish('checkout.changed', { root });
  }

  return report;
}

/** Says what a menu's Pull or Switch came to when it didn't simply work: success shows on the tab itself. */
async function tell(owner: Shell, line: string): Promise<void> {
  await dialog.showMessageBox(owner.window, { type: 'warning', message: line });
}

/**
 * A tab's own menu, right-clicked in the strip (2026-12-01): native, since the strip is
 * 40 px tall and a page's menu would be cut off at its foot. Pull and Switch act on the
 * tab's checkout as the status bar's do; Switch asks first, as it always has.
 */
async function tabMenu(owner: Shell, id: number): Promise<void> {
  const tab = owner.tabs.find((each) => each.id === id);

  if (!tab) {
    return;
  }

  const root = tabRoot(tab);
  const state = root && !needsSetup(root) ? await checkoutState(root).catch(() => null) : null;
  const name = root ? projectName(root) : t('tabs.newTab');
  const template: MenuItemConstructorOptions[] = [];

  if (root && state) {
    if (state.branch && state.upstream) {
      const branch = state.branch;

      template.push({
        label: t('tabs.menu.pull', { branch }),
        click: () =>
          void pullRoot(root).then((result) =>
            result.outcome === 'fastForwarded' || result.outcome === 'upToDate'
              ? undefined
              : tell(owner, t(`projects.pullOutcome.${result.outcome}`, { name, detail: result.detail ?? '', files: (result.blockers ?? []).join(', ') })),
          ),
      });
    }

    if (state.branch !== state.defaultBranch) {
      const from = state.branch ?? t('projects.detached');

      template.push({
        label: t('projects.switch', { branch: state.defaultBranch }),
        click: () =>
          void (async () => {
            const answer = await dialog.showMessageBox(owner.window, {
              type: 'question',
              buttons: [t('projects.switchYes'), t('projects.switchNo', { from })],
              defaultId: 0,
              cancelId: 1,
              message: t('projects.switchAsk', { name, from, branch: state.defaultBranch }),
              detail: t('projects.switchHint', { branch: state.defaultBranch, from }),
            });

            if (answer.response === 0) {
              const report = await switchRoot(root);

              if (report.outcome !== 'switched' && report.outcome !== 'pulled' && report.outcome !== 'upToDate') {
                await tell(owner, t(`projects.outcome.${report.outcome}`, { name, to: report.to, detail: report.detail ?? '' }));
              }
            }
          })(),
      });
    }

    if (template.length > 0) {
      template.push({ type: 'separator' });
    }
  }

  if (root) {
    template.push({ label: t('tabs.menu.reveal'), click: () => void shell.openPath(root) }, { type: 'separator' });
  }

  template.push(
    { label: t('tabs.menu.close'), accelerator: mac ? 'Cmd+W' : 'Ctrl+W', click: () => void closeTab(owner, id) },
    {
      label: t('tabs.menu.closeOthers'),
      enabled: owner.tabs.length > 1,
      click: () =>
        void (async () => {
          for (const other of owner.tabs.filter((each) => each.id !== id)) {
            await closeTab(owner, other.id);
          }
        })(),
    },
  );

  Menu.buildFromTemplate(template).popup({ window: owner.window });
}

/** Each project's tab picture, found again when its fluxon.yaml changes (a new `icon:`). */
const icons = new Map<string, { readonly stamp: number; readonly url?: string }>();

/** The largest picture sent to the strip as it is (an SVG, or a WebP Electron can't scale). */
const RawIconBytes = 128 * 1024;

function projectIcon(root: string): string | undefined {
  let stamp = 0;

  try {
    stamp = statSync(join(root, 'fluxon.yaml')).mtimeMs;
  } catch {
    // No fluxon.yaml yet: the app's own icon is still looked for.
  }

  const known = icons.get(root);

  if (known && known.stamp === stamp) {
    return known.url;
  }

  let url: string | undefined;

  try {
    const file = findProjectIcon(root);

    if (file) {
      // PNG, JPEG and ICO are scaled to the strip's size here, so a 1024 px icon crosses as a few KB.
      const image = /\.(png|jpe?g|ico)$/i.test(file) ? nativeImage.createFromPath(file) : undefined;

      if (image && !image.isEmpty()) {
        url = image.resize({ height: 32, quality: 'best' }).toDataURL();
      } else if (statSync(file).size <= RawIconBytes) {
        const type = /\.svg$/i.test(file) ? 'image/svg+xml' : /\.webp$/i.test(file) ? 'image/webp' : /\.gif$/i.test(file) ? 'image/gif' : undefined;

        url = type ? `data:${type};base64,${readFileSync(file).toString('base64')}` : undefined;
      }
    }
  } catch {
    url = undefined;
  }

  icons.set(root, { stamp, url });

  return url;
}

function tabsView(owner: Shell): TabsView {
  const tabs: TabView[] = owner.tabs.map((tab) => {
    const root = tabRoot(tab);
    const icon = root ? projectIcon(root) : undefined;

    return root ? { id: tab.id, root, name: projectName(root), setup: needsSetup(root), ...(icon ? { icon } : {}) } : { id: tab.id, name: t('tabs.newTab'), setup: false };
  });

  return { window: owner.window.id, tabs, active: owner.active, insetLeft: InsetLeft, insetRight: InsetRight };
}

/** The calls a page makes about projects and tabs, on the Settings bridge's channels. */
export function registerWindowHandlers(): void {
  ipcMain.handle(C.project, (event): WindowProject | null => {
    const root = projectOf.get(event.sender.id);

    const icon = root ? projectIcon(root) : undefined;

    return root ? { root, name: projectName(root), ...(needsSetup(root) ? { setup: true } : {}), ...(icon ? { icon } : {}) } : null;
  });

  ipcMain.handle(C.projects, (): RecentProject[] => {
    const open = openProjects();

    return listProjects().map(({ root, name, lastOpened, available, hasProjectFile, pinned }) => ({
      root,
      name,
      lastOpened,
      available,
      hasProjectFile,
      open: open.some((project) => sameFolder(project.root, root)),
      pinned: pinned === true,
    }));
  });

  ipcMain.handle(C.openProject, (event, root: unknown, to: unknown) => {
    if (typeof root !== 'string' || root.length > 1024) {
      throw new Error('Not a folder');
    }

    return openProject(root, where(to), event.sender);
  });

  ipcMain.handle(C.chooseProject, async (event, to: unknown): Promise<OpenResult> => {
    const owner = ownerOf(event.sender);
    const options: Electron.OpenDialogOptions = { title: t('projects.chooseTitle'), properties: ['openDirectory'] };
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    const folder = chosen.canceled ? undefined : chosen.filePaths[0];

    return folder ? openProject(folder, where(to), event.sender) : { outcome: 'cancelled' };
  });

  ipcMain.handle(C.projectBranches, async (): Promise<Record<string, ProjectBranch>> => {
    const roots = listProjects()
      .filter((project) => project.available)
      .map((project) => project.root);
    const states = await Promise.all(roots.map((root) => checkoutState(root).catch(() => null)));

    return Object.fromEntries(roots.map((root, index) => [root, states[index] ?? null]));
  });

  ipcMain.handle(C.pullProject, (_event, raw: unknown): Promise<ProjectPullResult> => pullRoot(recentRoot(raw)));

  ipcMain.handle(C.switchToDefault, (_event, raw: unknown) => switchRoot(recentRoot(raw)));

  ipcMain.handle(C.projectBranchList, (_event, raw: unknown) => listBranches(recentRoot(raw)));

  ipcMain.handle(C.switchBranch, (_event, raw: unknown, branch: unknown) => {
    if (typeof branch !== 'string' || branch.length === 0 || branch.length > 255) {
      throw new Error('Not a branch name.');
    }

    return switchRoot(recentRoot(raw), branch);
  });

  ipcMain.handle(C.tabMenu, async (event, id: unknown) => {
    const owner = shellOf(event.sender);

    if (owner) {
      await tabMenu(owner, tabId(id));
    }
  });

  // Only a project the list already has (setPinned refuses any other), and a yes or no.
  ipcMain.handle(C.pinProject, (_event, root: unknown, pinned: unknown) => {
    if (typeof root !== 'string' || typeof pinned !== 'boolean') {
      throw new Error('Expected a project and whether to pin it');
    }

    setPinned(root, pinned);
    announce();
  });

  ipcMain.handle(C.forgetProject, (_event, root: unknown) => {
    if (typeof root === 'string') {
      forgetProject(root);
      announce();
    }
  });

  ipcMain.handle(C.newTab, (event) => {
    const owner = shellOf(event.sender);

    if (owner) {
      addTab(owner);
    }
  });

  ipcMain.handle(C.tabs, (event): TabsView | null => {
    const owner = shellOf(event.sender);

    return owner ? tabsView(owner) : null;
  });

  ipcMain.handle(C.selectTab, (event, id: unknown) => {
    const owner = shellOf(event.sender);

    if (owner) {
      select(owner, tabId(id));
    }
  });

  ipcMain.handle(C.closeTab, async (event, id: unknown) => {
    const owner = shellOf(event.sender);

    if (owner) {
      await closeTab(owner, tabId(id));
    }
  });

  ipcMain.handle(C.moveTab, (event, id: unknown, to: unknown) => {
    const owner = shellOf(event.sender);

    if (owner) {
      moveTab(owner, tabId(id), tabId(to));
    }
  });

  // A second launch (the .exe again, a shortcut, `fluxon open`) opens a tab here, in this
  // one process, so every tab shares the devices, the build queue and the updater.
  app.on('second-instance', (_event, argv) => {
    const named = projectArgument(argv);
    const owner = shells[0];

    if (!owner) {
      createWindow(named ? [tidyFolder(named)] : []);

      return;
    }

    if (owner.window.isMinimized()) {
      owner.window.restore();
    }

    if (named) {
      openProject(named, 'new', owner.strip.webContents);
    } else {
      addTab(owner);
    }

    owner.window.focus();
  });
}
