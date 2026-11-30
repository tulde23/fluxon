import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { OpenResult, OpenWhere, ProjectBranch, RecentProject, WindowProject } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import './project.css';

const t = createT(shellText);

/** What opening said, for the line under the list: only a refusal needs words. */
export const openProblem = (result: OpenResult): string | null => (result.outcome === 'notProject' ? t('projects.notProject', { folder: result.folder }) : null);

/**
 * The project button at the top of the window, and the list it opens (2026-11-24): the
 * projects with a window open, then the recent ones, then Open folder and New window.
 *
 * Enter or a click switches this window to a project, or brings its window forward if it
 * has one; Ctrl with either, or a row's new-window button, opens it in a window of its
 * own. Switching used to be the Ctrl one and a click opened a window every time, when
 * mostly what was wanted was to change project (2026-11-30). Ctrl+R opens the list from
 * anywhere in the window.
 */
/** The branch line under a project: its branch, then only what needs saying. */
export function branchLine(state: ProjectBranch): string {
  if (!state) {
    return '';
  }

  return [
    state.branch ? t('projects.branch', { branch: state.branch }) : t('projects.detached'),
    state.changed > 0 ? t('projects.changed', { count: state.changed }) : '',
    state.ahead > 0 ? t('projects.ahead', { count: state.ahead }) : '',
    state.behind > 0 ? t('projects.behind', { count: state.behind }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ProjectSwitcher({ project }: { readonly project: WindowProject }) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<readonly RecentProject[]>([]);

  // Each project's checkout (engine/checkout.ts), by root; what a Pull or Switch said;
  // which row is asking to switch; which is working.
  const [branches, setBranches] = useState<Readonly<Record<string, ProjectBranch>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const find = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    void window.fluxon.settings.projects().then(setRecent).catch(() => undefined);
    void window.fluxon.settings.projectBranches().then(setBranches).catch(() => undefined);
  }, []);

  // The header shows this project's branch, so it is read at once, and again whenever a
  // checkout moves or a build finishes (a build can leave a checkout changed).
  const loadBranches = useCallback(() => {
    void window.fluxon.settings.projectBranches().then(setBranches).catch(() => undefined);
  }, []);

  useEffect(loadBranches, [loadBranches]);
  useAppEvent('checkout.changed', loadBranches);
  useAppEvent('job.changed', (job) => {
    if (job.status !== 'running') {
      loadBranches();
    }
  });

  useAppEvent('windows.changed', () => {
    if (open) {
      load();
    }
  });

  useEffect(() => {
    if (!open) {
      return;
    }

    load();
    setQuery('');
    setProblem(null);
    setNotice(null);
    setAsking(null);
    find.current?.focus();

    const outside = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    window.addEventListener('mousedown', outside);

    return () => window.removeEventListener('mousedown', outside);
  }, [open, load]);

  // Ctrl+R: the list, from anywhere in the window, as VS Code's Open Recent.
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r') {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };

    window.addEventListener('keydown', shortcut);

    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const go = async (root: string, where: OpenWhere) => {
    const result = await window.fluxon.settings.openProject(root, where);
    const refused = openProblem(result);

    if (refused) {
      setProblem(refused);
    } else {
      setOpen(false);
    }
  };

  const choose = async (where: OpenWhere) => {
    const result = await window.fluxon.settings.chooseProject(where);
    const refused = openProblem(result);

    if (refused) {
      setProblem(refused);
    } else if (result.outcome !== 'cancelled') {
      setOpen(false);
    }
  };

  const here = (root: string) => root.toLowerCase() === project.root.toLowerCase();
  const branchOf = (root: string): ProjectBranch => Object.entries(branches).find(([key]) => key.toLowerCase() === root.toLowerCase())?.[1] ?? null;

  const pullOne = async (item: RecentProject) => {
    setWorking(item.root);
    setNotice(null);

    try {
      const result = await window.fluxon.settings.pullProject(item.root);

      setNotice(t(`projects.pullOutcome.${result.outcome}`, { name: item.name, detail: result.detail ?? '', files: (result.blockers ?? []).join(', ') }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(null);
      loadBranches();
    }
  };

  const switchOne = async (item: RecentProject) => {
    setAsking(null);
    setWorking(item.root);
    setNotice(null);

    try {
      const report = await window.fluxon.settings.switchToDefault(item.root);

      setNotice(t(`projects.outcome.${report.outcome}`, { name: item.name, to: report.to, detail: report.detail ?? '' }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(null);
      loadBranches();
    }
  };

  /** The branch line and its two actions, under a row; nothing for a folder that isn't a checkout. */
  const git = (item: RecentProject) => {
    const state = branchOf(item.root);

    if (!state || !item.available) {
      return null;
    }

    const elsewhere = state.branch !== state.defaultBranch;
    const from = state.branch ?? t('projects.detached');
    const busy = working === item.root;

    if (asking === item.root) {
      return (
        <div className="project-git asking">
          <span className="project-branch">{t('projects.switchAsk', { name: item.name, from, branch: state.defaultBranch })}</span>
          <button type="button" className="project-git-action" onClick={() => void switchOne(item)}>
            {t('projects.switchYes')}
          </button>
          <button type="button" className="project-git-action quiet" onClick={() => setAsking(null)}>
            {t('projects.switchNo', { from })}
          </button>
        </div>
      );
    }

    return (
      <div className="project-git">
        <span className={state.changed > 0 || elsewhere ? 'project-branch warn' : 'project-branch'}>{branchLine(state)}</span>
        {busy ? <span className="project-branch">{t('projects.working')}</span> : null}
        {!busy && state.branch && state.upstream ? (
          <button type="button" className="project-git-action quiet" data-tip={t('projects.pullHint', { branch: state.branch })} onClick={() => void pullOne(item)}>
            {t('projects.pull')}
          </button>
        ) : null}
        {!busy && elsewhere ? (
          <button
            type="button"
            className="project-git-action"
            data-tip={t('projects.switchHint', { branch: state.defaultBranch, from })}
            onClick={() => setAsking(item.root)}
          >
            {t('projects.switch', { branch: state.defaultBranch })}
          </button>
        ) : null}
      </div>
    );
  };
  const matching = recent.filter((item) => `${item.name} ${item.root}`.toLowerCase().includes(query.trim().toLowerCase()));
  const windows = matching.filter((item) => item.open);
  const others = matching.filter((item) => !item.open);

  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
    } else if (event.key === 'Enter') {
      const first = matching.find((item) => !here(item.root) && item.available);

      if (first) {
        event.preventDefault();
        void go(first.root, event.ctrlKey || event.metaKey ? 'new' : 'here');
      }
    }
  };

  const row = (item: RecentProject) => {
    const current = here(item.root);
    const note = current ? t('projects.thisWindow') : !item.available ? t('projects.missing') : item.open ? t('projects.goTo') : !item.hasProjectFile ? t('projects.noProjectFile') : '';

    return (
      <li key={item.root} className="project-row">
        <button
          type="button"
          className={current ? 'project-pick current' : 'project-pick'}
          disabled={current || !item.available}
          onClick={(event) => void go(item.root, event.ctrlKey || event.metaKey ? 'new' : 'here')}
        >
          <span className={item.open ? 'project-dot open' : 'project-dot'} aria-hidden="true" />
          <span className="project-names">
            <span className="project-name">{item.name}</span>
            <span className="project-root">{item.root}</span>
          </span>
          {note ? <span className="project-note">{note}</span> : null}
        </button>
        {!current && !item.open && item.available ? (
          <button
            type="button"
            className="project-new-window"
            aria-label={`${t('projects.openNewWindow')}: ${item.name}`}
            data-tip={t('projects.openNewWindow')}
            onClick={() => void go(item.root, 'new')}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
            </svg>
          </button>
        ) : null}
        {!item.open ? (
          <button type="button" className="project-forget" aria-label={`${t('projects.forget')}: ${item.name}`} data-tip={t('projects.forget')} onClick={() => void window.fluxon.settings.forgetProject(item.root).then(load)}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        ) : null}
        {git(item)}
      </li>
    );
  };

  return (
    <div className="project-switch">
      <button
        ref={button}
        type="button"
        className={open ? 'project-button open' : 'project-button'}
        aria-label={t('projects.button')}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
      >
        <span className="project-dot open" aria-hidden="true" />
        <span className="project-name">{project.name}</span>
        {branchOf(project.root)?.branch ? (
          <span className={branchOf(project.root)?.branch === branchOf(project.root)?.defaultBranch ? 'project-chip' : 'project-chip warn'}>
            {branchOf(project.root)?.branch}
          </span>
        ) : null}
        <span className="project-root">{project.root}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d={open ? 'M3 7.5 6 4.5 9 7.5' : 'M3 4.5 6 7.5 9 4.5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>

      {open ? (
        <div ref={panel} className="project-panel" role="dialog" aria-label={t('projects.button')} onKeyDown={keys}>
          <label className="visually-hidden" htmlFor="project-find">
            {t('projects.find')}
          </label>
          <input id="project-find" ref={find} className="project-find" placeholder={t('projects.findPlaceholder')} value={query} onChange={(event) => setQuery(event.target.value)} />

          {windows.length > 0 ? (
            <>
              <div className="project-heading">{t('projects.openWindows')}</div>
              <ul className="project-list">{windows.map(row)}</ul>
            </>
          ) : null}
          {others.length > 0 ? (
            <>
              <div className="project-heading">{t('projects.recent')}</div>
              <ul className="project-list">{others.map(row)}</ul>
            </>
          ) : null}

          {problem ? <p className="project-problem" role="alert">{problem}</p> : null}
          {notice ? <p className="project-notice" role="status">{notice}</p> : null}

          <div className="project-actions">
            <button type="button" onClick={(event) => void choose(event.ctrlKey || event.metaKey ? 'new' : 'here')}>
              {t('projects.openFolder')}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void window.fluxon.settings.newWindow();
              }}
            >
              {t('projects.newWindow')}
            </button>
          </div>
          <p className="project-keys">{t('projects.keysHint')}</p>
        </div>
      ) : null}
    </div>
  );
}
