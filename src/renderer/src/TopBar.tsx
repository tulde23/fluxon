import mark from '@orbit-assets/orbit-mark.svg';

import shellText from '../../../locales/en-US/shell.json';
import { type ModuleId, ModuleIds } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { Views } from './modules.ts';

const t = createT(shellText);

interface TopBarProps {
  readonly active: ModuleId;
  readonly onChoose: (id: ModuleId) => void;
}

/**
 * One bar across the top: the mark, then a tab per module, each its icon and its name.
 *
 * It replaced a full-height sidebar with groups and a collapse button (2026-10-08).
 * Three modules did not need either, and on Devices the sidebar was the first of four
 * columns side by side (sidebar, device list, screen, tools), so the space went to the
 * screen instead. The active tab carries the name the stage heading used to repeat.
 */
export function TopBar({ active, onChoose }: TopBarProps) {
  return (
    <header className="topbar">
      <img className="mark" src={mark} alt="" />
      <span className="brand">{t('brand')}</span>
      <nav className="tabs" aria-label={t('nav')}>
        {ModuleIds.map((id) => {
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
    </header>
  );
}
