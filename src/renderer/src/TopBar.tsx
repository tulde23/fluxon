import helpText from '../../../locales/en-US/help.json';
import shellText from '../../../locales/en-US/shell.json';
import type { WindowProject } from '../../modules/settings/api.ts';
import type { ModuleId } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { HelpGlyph } from './HelpPage.tsx';
import { TabModules, Views } from './modules.ts';

const t = createT(shellText);
const help = createT(helpText);

interface TopBarProps {
  /** This tab's project; none (a New tab, or a folder being set up) shows the bar without the modules. */
  readonly project: WindowProject | null;
  /** The module showing; none while Settings is. */
  readonly active: ModuleId | null;
  readonly settingsOpen: boolean;
  readonly helpOpen: boolean;
  readonly onChoose: (id: ModuleId) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenHelp: () => void;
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
export function TopBar({ project, active, settingsOpen, helpOpen, onChoose, onOpenSettings, onOpenHelp }: TopBarProps) {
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
              data-tip={view.title}
              data-tip-hint={help(`tabs.${id}`)}
              aria-description={help(`tabs.${id}`)}
            >
              {view.icon}
              <span>{view.title}</span>
            </button>
          );
        })}
      </nav>
      ) : null}
      {/* Settings is a page of the tab (settings/view.tsx), at the bar's right end beside Help: the app's, not a module's. */}
      {/* Named like the module tabs, icon and word, and marked the same way when open. */}
      <button type="button" className={settingsOpen ? 'tab topbar-settings active' : 'tab topbar-settings'} aria-pressed={settingsOpen} onClick={onOpenSettings} data-tip={Views.settings.title} data-tip-hint={help('tabs.settings')} aria-description={help('tabs.settings')}>
        {Views.settings.icon}
        <span>{Views.settings.title}</span>
      </button>
      {/* Help, last: what every tab does, and the keys (HelpPage.tsx). F1 opens it too. */}
      <button type="button" className={helpOpen ? 'tab topbar-help active' : 'tab topbar-help'} aria-pressed={helpOpen} onClick={onOpenHelp} data-tip={help('button')} data-tip-hint={help('buttonHint')} aria-description={help('buttonHint')}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={HelpGlyph} />
        </svg>
        <span>{help('button')}</span>
      </button>
    </header>
  );
}
