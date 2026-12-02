import { useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { OpenWhere, RecentProject } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { openProblem } from './BranchBar.tsx';
import { NewProject } from './NewProject.tsx';
import './project.css';

const t = createT(shellText);

/**
 * A New tab (or the first one on a PC that has never opened a project): the recent projects
 * and Open folder. Choosing one opens it in this tab; one already open in another tab shows
 * that tab instead. A folder with no fluxon.yaml opens here onto the setup steps. New
 * project makes one from scratch (NewProject.tsx) and opens it here.
 */
export function Welcome() {
  const [recent, setRecent] = useState<readonly RecentProject[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  const load = useCallback(() => {
    void window.fluxon.settings.projects().then(setRecent).catch(() => undefined);
  }, []);

  useEffect(load, [load]);
  useAppEvent('windows.changed', load);
  useAppEvent('tabs.changed', load);

  const go = async (root: string | undefined, where: OpenWhere) => {
    const result = root ? await window.fluxon.settings.openProject(root, where) : await window.fluxon.settings.chooseProject(where);

    setProblem(openProblem(result));
  };

  if (making) {
    return <NewProject onBack={() => setMaking(false)} />;
  }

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
                <li key={item.root} className="project-row">
                  <button type="button" className="project-pick" disabled={!item.available} onClick={() => void go(item.root, 'here')}>
                    <span className={item.open ? 'project-dot open' : 'project-dot'} aria-hidden="true" />
                    <span className="project-names">
                      <span className="project-name">{item.name}</span>
                      <span className="project-root">{item.root}</span>
                    </span>
                    <span className="project-note">
                      {!item.available ? t('projects.missing') : item.open ? t('projects.goTo') : !item.hasProjectFile ? t('projects.noProjectFile') : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="welcome-lead">{t('projects.welcomeEmpty')}</p>
        )}
      </section>

      <aside className="welcome-shared" aria-labelledby="welcome-shared">
        <h2 id="welcome-shared">{t('projects.shared')}</h2>
        <p>{t('projects.sharedDevices')}</p>
        <p>{t('projects.sharedMachines')}</p>
        <p>{t('projects.sharedQueue')}</p>
        <p>{t('projects.sharedKeylo')}</p>
      </aside>
    </div>
  );
}
