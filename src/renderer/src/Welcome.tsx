import { useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { OpenWhere, RecentProject } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { openProblem } from './BranchBar.tsx';
import { NewProject } from './NewProject.tsx';
import './project.css';

const t = createT(shellText);

/**
 * A New tab (or the first one on a PC that has never opened a project): Open folder and
 * New project, the recent projects, and the pinned ones beside them (2026-12-03, where
 * "Shared by every tab" was). Choosing one opens it in this tab; one already open in
 * another tab shows that tab instead. A folder with no fluxon.yaml opens here onto the
 * setup steps. New project makes one from scratch (NewProject.tsx) and opens it here.
 *
 * Pinning moves a project from Recent to Pinned, and keeps it on the list however long
 * since it was opened (engine/projects.ts); unpinning moves it back. Remove takes a
 * recent one off the list, its folder untouched.
 */
export function Welcome() {
  const [projects, setProjects] = useState<readonly RecentProject[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  const load = useCallback(() => {
    void window.fluxon.settings.projects().then(setProjects).catch(() => undefined);
  }, []);

  useEffect(load, [load]);
  useAppEvent('windows.changed', load);
  useAppEvent('tabs.changed', load);

  const go = async (root: string | undefined, where: OpenWhere) => {
    const result = root ? await window.fluxon.settings.openProject(root, where) : await window.fluxon.settings.chooseProject(where);

    setProblem(openProblem(result));
  };

  // Each change is announced (windows.changed), which reloads the list here and in every other tab.
  const act = async (work: () => Promise<void>) => {
    try {
      setProblem(null);
      await work();
    } catch (caught) {
      setProblem(message(caught));
    }
  };

  if (making) {
    return <NewProject onBack={() => setMaking(false)} />;
  }

  const recent = projects.filter((item) => !item.pinned);
  const pinned = projects.filter((item) => item.pinned).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="welcome">
      <section className="welcome-main" aria-labelledby="welcome-title">
        <h1 id="welcome-title">{t('projects.welcomeTitle')}</h1>
        <p className="welcome-lead">{t('projects.welcomeLead')}</p>
        <div className="welcome-actions">
          <button type="button" className="welcome-open" onClick={() => void go(undefined, 'here')}>
            {t('projects.openFolder')}
          </button>
          <button type="button" className="welcome-new" onClick={() => setMaking(true)}>
            {t('projects.newProject')}
          </button>
        </div>

        {problem ? <p className="project-problem" role="alert">{problem}</p> : null}

        {recent.length > 0 ? (
          <>
            <div className="project-heading">{t('projects.recent')}</div>
            <ul className="project-list">
              {recent.map((item) => (
                <ProjectRow key={item.root} item={item} open={() => void go(item.root, 'here')}>
                  <IconButton
                    label={t('projects.pin', { name: item.name })}
                    hint={t('projects.pinHint')}
                    path={Glyphs.pushpin}
                    onClick={() => void act(() => window.fluxon.settings.pinProject(item.root, true))}
                  />
                  <IconButton
                    label={t('projects.remove', { name: item.name })}
                    hint={t('projects.removeHint')}
                    path={Glyphs.close}
                    onClick={() => void act(() => window.fluxon.settings.forgetProject(item.root))}
                  />
                </ProjectRow>
              ))}
            </ul>
          </>
        ) : pinned.length === 0 ? (
          <p className="welcome-lead">{t('projects.welcomeEmpty')}</p>
        ) : null}
      </section>

      <aside className="welcome-pinned" aria-labelledby="welcome-pinned">
        <h2 id="welcome-pinned">{t('projects.pinned')}</h2>
        {pinned.length === 0 ? (
          <p className="welcome-pinned-empty">{t('projects.pinnedEmpty')}</p>
        ) : (
          <ul className="project-list">
            {pinned.map((item) => (
              <ProjectRow key={item.root} item={item} open={() => void go(item.root, 'here')}>
                <IconButton
                  label={t('projects.unpin', { name: item.name })}
                  hint={t('projects.unpinHint')}
                  path={Glyphs.pushpin}
                  pressed
                  onClick={() => void act(() => window.fluxon.settings.pinProject(item.root, false))}
                />
              </ProjectRow>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

/** One project: the button that opens it, with what it says about itself, then its own actions. */
function ProjectRow({ item, open, children }: { readonly item: RecentProject; readonly open: () => void; readonly children: React.ReactNode }) {
  return (
    <li className="project-row">
      <button type="button" className="project-pick" disabled={!item.available} onClick={open}>
        <span className={item.open ? 'project-dot open' : 'project-dot'} aria-hidden="true" />
        <span className="project-names">
          <span className="project-name">{item.name}</span>
          <span className="project-root">{item.root}</span>
        </span>
        {/* An open project is told by its dot; only what stops or changes opening it is said. */}
        <span className="project-note">{!item.available ? t('projects.missing') : !item.hasProjectFile ? t('projects.noProjectFile') : ''}</span>
      </button>
      <span className="project-row-actions">{children}</span>
    </li>
  );
}
