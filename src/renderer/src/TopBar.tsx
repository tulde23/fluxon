import mark from '../../../assets/mark.svg';

import shellText from '../../../locales/en-US/shell.json';
import type { WindowProject } from '../../modules/settings/api.ts';
import type { ModuleId } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { TabModules, Views } from './modules.ts';
import { ProjectSwitcher } from './ProjectSwitcher.tsx';

const t = createT(shellText);

interface TopBarProps {
  /** This window's project; none shows the bar without tabs, over the recent list. */
  readonly project: WindowProject | null;
  readonly active: ModuleId;
  readonly onChoose: (id: ModuleId) => void;
  readonly onOpenSettings: () => void;
}

/**
 * One bar across the top: the mark, then a tab per module, each its icon and its name.
 *
 * It replaced a full-height sidebar with groups and a collapse button (2026-10-08).
 * Three modules did not need either, and on Devices the sidebar was the first of four
 * columns side by side (sidebar, device list, screen, tools), so the space went to the
 * screen instead. The active tab carries the name the stage heading used to repeat.
 */
export function TopBar({ project, active, onChoose, onOpenSettings }: TopBarProps) {
  return (
    <header className="topbar">
      <img className="mark" src={mark} alt="" />
      <span className="brand">{t('brand')}</span>
      {project ? <ProjectSwitcher project={project} /> : null}
      <nav className="tabs" aria-label={t('nav')} hidden={!project}>
        {TabModules.map((id) => {
          const view = Views[id];

          return (
            <button
              key={id}
              className={id === active ? 'tab active' : 'tab'}
              aria-current={id === active ? 'page' : undefined}
              onClick={() => onChoose(id)}
            >
              {view.icon}
              <span>{view.title}</span>
            </button>
          );
        })}
      </nav>
      {/* Settings is a dialog over the tab, not a tab of its own (settings/view.tsx). */}
      <button type="button" className="topbar-settings" aria-label={Views.settings.title} data-tip={Views.settings.title} onClick={onOpenSettings}>
        {Views.settings.icon}
      </button>
    </header>
  );
}
