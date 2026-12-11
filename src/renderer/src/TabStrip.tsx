import { type DragEvent, type MouseEvent, useCallback, useEffect, useState } from 'react';

import mark from '../../../assets/mark.svg';
import shellText from '../../../locales/en-US/shell.json';
import type { Job } from '../../modules/builds/api.ts';
import type { ProjectBranch, TabsView, TabView } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import './strip.css';

const t = createT(shellText);

const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** How a tab's last build ended while it wasn't showing: a halo until it is opened. */
type Finished = 'succeeded' | 'failed';

/**
 * The strip across the top of a window (2026-12-01): a tab per project, then New tab, and
 * at the far end what isn't any one project's, the builds running. It is the title bar
 * too: its empty space drags the window, and Windows draws its own three buttons over its
 * right end (src/main/windows.ts leaves the room).
 *
 * Each tab says what its project is doing, from the shared queue and local git alone: a
 * ring while one of its builds runs, a green or red halo when one ended while another tab
 * was showing (until it is opened), and its branch, in amber off the default one.
 * Middle-click closes; a tab drags to another place; right-click is the tab's menu (Pull,
 * Switch to the default branch, Show the folder, Close, Close others), drawn by main.
 */
export function TabStrip() {
  const [view, setView] = useState<TabsView | null>(null);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [branches, setBranches] = useState<Readonly<Record<string, ProjectBranch>>>({});
  const [finished, setFinished] = useState<Readonly<Record<string, Finished>>>({});
  const [dragging, setDragging] = useState<number | null>(null);

  const loadTabs = useCallback(() => {
    void window.fluxon.settings.tabs().then(setView).catch(() => undefined);
  }, []);
  const loadBranches = useCallback(() => {
    void window.fluxon.settings.projectBranches().then(setBranches).catch(() => undefined);
  }, []);

  useEffect(() => {
    loadTabs();
    loadBranches();
    void window.fluxon.builds.jobs().then(setJobs).catch(() => undefined);
  }, [loadTabs, loadBranches]);

  useAppEvent('tabs.changed', loadTabs);
  useAppEvent('windows.changed', loadBranches);
  useAppEvent('checkout.changed', loadBranches);
  useAppEvent('job.changed', (job) => {
    setJobs((list) => [...list.filter((each) => each.id !== job.id), job]);

    if (job.status === 'running') {
      return;
    }

    loadBranches();

    // Ended while its tab wasn't the one showing: say so on the tab until it is opened.
    const showing = view?.tabs.find((tab) => tab.id === view.active)?.root;

    if (job.project && !same(job.project, showing) && (job.status === 'succeeded' || job.status === 'failed')) {
      const root = job.project;

      setFinished((state) => ({ ...state, [root.toLowerCase()]: job.status as Finished }));
    }
  });

  // Opening a tab is seeing it: its halo goes.
  useEffect(() => {
    const showing = view?.tabs.find((tab) => tab.id === view.active)?.root;

    if (showing && finished[showing.toLowerCase()]) {
      setFinished((state) => Object.fromEntries(Object.entries(state).filter(([root]) => root !== showing.toLowerCase())));
    }
  }, [view, finished]);

  if (!view) {
    return <div className="strip" />;
  }

  const running = jobs.filter((job) => job.status === 'running');
  const branchOf = (root: string | undefined): ProjectBranch => (root ? (Object.entries(branches).find(([key]) => same(key, root))?.[1] ?? null) : null);

  const close = (tab: TabView) => void window.fluxon.settings.closeTab(tab.id);

  const auxClick = (event: MouseEvent, tab: TabView) => {
    if (event.button === 1) {
      event.preventDefault();
      close(tab);
    }
  };

  const drop = (event: DragEvent, to: number) => {
    event.preventDefault();

    if (dragging !== null) {
      void window.fluxon.settings.moveTab(dragging, to);
    }

    setDragging(null);
  };

  const showRunning = () => {
    const root = running[0]?.project;
    const tab = view.tabs.find((each) => same(each.root, root));

    if (tab) {
      void window.fluxon.settings.selectTab(tab.id);
    }
  };

  return (
    <div className="strip" style={{ paddingLeft: 10 + view.insetLeft, paddingRight: view.insetRight }}>
      <img className="strip-mark" src={mark} alt="" />
      <span className="strip-brand">{t('brand')}</span>
      <div className="strip-tabs" role="tablist" aria-label={t('tabs.label')}>
        {view.tabs.map((tab, index) => {
          const active = tab.id === view.active;
          const building = running.some((job) => same(job.project, tab.root));
          const halo = tab.root ? finished[tab.root.toLowerCase()] : undefined;
          const branch = branchOf(tab.root);
          const offDefault = branch?.branch !== undefined && branch.branch !== branch.defaultBranch;
          const tip = building ? t('tabs.building', { name: tab.name }) : halo ? t(`tabs.${halo}`, { name: tab.name }) : (tab.root ?? tab.name);

          return (
            <div
              key={tab.id}
              className={['strip-tab', active ? 'active' : '', dragging === tab.id ? 'dragging' : ''].filter(Boolean).join(' ')}
              draggable
              onDragStart={(event) => {
                setDragging(tab.id);
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => drop(event, index)}
              onAuxClick={(event) => auxClick(event, tab)}
              onContextMenu={(event) => {
                event.preventDefault();
                void window.fluxon.settings.tabMenu(tab.id);
              }}
              onMouseDown={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                }
              }}
            >
              <button type="button" role="tab" aria-selected={active} className="strip-pick" title={tip} onClick={() => void window.fluxon.settings.selectTab(tab.id)}>
                {building ? (
                  <svg className="strip-ring" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line)" strokeWidth="2" />
                    <path d="M8 2 A6 6 0 0 1 14 8" fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : tab.root ? (
                  <span className={['strip-dot', tab.setup ? 'setup' : '', halo ?? '', offDefault ? 'warn' : ''].filter(Boolean).join(' ')} aria-hidden="true" />
                ) : null}
                {tab.icon ? <img className="strip-icon" src={tab.icon} alt="" aria-hidden="true" draggable={false} /> : null}
                <span className="strip-name">{tab.name}</span>
                {tab.setup ? (
                  <span className="strip-branch">{t('tabs.setup')}</span>
                ) : branch?.branch ? (
                  <span className={offDefault ? 'strip-branch warn' : 'strip-branch'}>{branch.branch}</span>
                ) : null}
              </button>
              <button type="button" className="strip-close" aria-label={t('tabs.close', { name: tab.name })} title={t('tabs.closeHint')} onClick={() => close(tab)}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          );
        })}
        <button type="button" className="strip-new" aria-label={t('tabs.newTab')} title={t('tabs.newTabHint')} onClick={() => void window.fluxon.settings.newTab()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => drop(event, view.tabs.length)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="strip-fill" />
      {running.length > 0 ? (
        <button type="button" className="strip-running" title={t('tabs.runningHint')} onClick={showRunning}>
          <svg className="strip-ring" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line)" strokeWidth="2" />
            <path d="M8 2 A6 6 0 0 1 14 8" fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" />
          </svg>
          {t('tabs.running', { count: running.length })}
        </button>
      ) : null}
    </div>
  );
}
