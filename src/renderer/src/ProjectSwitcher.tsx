import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { OpenResult, OpenWhere, RecentProject, WindowProject } from '../../modules/settings/api.ts';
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
 * Enter or a click opens a project in its own window, or brings its window forward if
 * it has one; Ctrl with either opens it in this window instead. Ctrl+R opens the list
 * from anywhere in the window.
 */
export function ProjectSwitcher({ project }: { readonly project: WindowProject }) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<readonly RecentProject[]>([]);
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const find = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    void window.fluxon.settings.projects().then(setRecent).catch(() => undefined);
  }, []);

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
        void go(first.root, event.ctrlKey || event.metaKey ? 'here' : 'new');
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
          onClick={(event) => void go(item.root, event.ctrlKey || event.metaKey ? 'here' : 'new')}
        >
          <span className={item.open ? 'project-dot open' : 'project-dot'} aria-hidden="true" />
          <span className="project-names">
            <span className="project-name">{item.name}</span>
            <span className="project-root">{item.root}</span>
          </span>
          {note ? <span className="project-note">{note}</span> : null}
        </button>
        {!item.open ? (
          <button type="button" className="project-forget" aria-label={`${t('projects.forget')}: ${item.name}`} data-tip={t('projects.forget')} onClick={() => void window.fluxon.settings.forgetProject(item.root).then(load)}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        ) : null}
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

          <div className="project-actions">
            <button type="button" onClick={(event) => void choose(event.ctrlKey || event.metaKey ? 'here' : 'new')}>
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
