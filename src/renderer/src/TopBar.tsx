import shellText from '../../../locales/en-US/shell.json';
import type { WindowProject } from '../../modules/settings/api.ts';
import type { ModuleId } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { TabModules, Views } from './modules.ts';

const t = createT(shellText);

interface TopBarProps {
  /** This tab's project; none (a New tab, or a folder being set up) shows the bar without the modules. */
  readonly project: WindowProject | null;
  /** The module showing; none while Settings is. */
  readonly active: ModuleId | null;
  readonly settingsOpen: boolean;
  readonly onChoose: (id: ModuleId) => void;
  readonly onOpenSettings: () => void;
}

/**
 * The project's own bar, under the window's tab strip: its switcher, then a tab per module,
 * each its icon and its name. The mark and the name moved up to the strip (2026-12-01).
 *
 * It replaced a full-height sidebar with groups and a collapse button (2026-10-08).
 * Three modules did not need either, and on Devices the sidebar was the first of four
 * columns side by side (sidebar, device list, screen, tools), so the space went to the
 * screen instead. The active tab carries the name the stage heading used to repeat.
 */
export function TopBar({ project, active, settingsOpen, onChoose, onOpenSettings }: TopBarProps) {
  return (
    <header className="topbar">
      {/* Only a tab with a project has modules: `hidden` alone lost to .tabs' display. */}
      {project ? (
      <nav className="tabs" aria-label={t('nav')}>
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
      ) : null}
      {/* Settings is a page of the tab, opened and left by the gear (settings/view.tsx). */}
      {/* Named like the module tabs beside it, icon and word, and marked the same way when open. */}
      <button type="button" className={settingsOpen ? 'tab topbar-settings active' : 'tab topbar-settings'} aria-pressed={settingsOpen} onClick={onOpenSettings}>
        {Views.settings.icon}
        <span>{Views.settings.title}</span>
      </button>
    </header>
  );
}
