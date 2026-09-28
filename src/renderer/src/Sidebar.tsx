import mark from '@orbit-assets/orbit-mark.svg';

import shellText from '../../../locales/en-US/shell.json';
import { GroupIds, type ModuleId, ModuleIds } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { Views } from './modules.ts';

const t = createT(shellText);

interface SidebarProps {
  readonly active: ModuleId;
  readonly collapsed: boolean;
  readonly onChoose: (id: ModuleId) => void;
  readonly onToggle: () => void;
}

/**
 * Full height, grouped, and collapsible to icons.
 *
 * Collapsed, the group headings become rules and each item keeps its icon with the
 * title as a tooltip and as its accessible name, so nothing is reachable only by
 * sight. A group with no modules in it is not drawn.
 */
export function Sidebar({ active, collapsed, onChoose, onToggle }: SidebarProps) {
  return (
    <nav className={collapsed ? 'sidebar collapsed' : 'sidebar'} aria-label={t('nav')}>
      <div className="sidebar-head">
        <img className="mark" src={mark} alt="" />
        {!collapsed && <span className="brand">{t('brand')}</span>}
        <button
          className="collapse"
          onClick={onToggle}
          aria-label={collapsed ? t('expand') : t('collapse')}
          title={collapsed ? t('expand') : t('collapse')}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={collapsed ? 'm9 6 6 6-6 6' : 'm15 6-6 6 6 6'} />
          </svg>
        </button>
      </div>
      <div className="sidebar-body">
        {GroupIds.map((group) => {
          const members = ModuleIds.filter((id) => Views[id].group === group);

          if (members.length === 0) {
            return null;
          }

          return (
            <div key={group} className="group">
              {collapsed ? <hr /> : <h3>{t(`groups.${group}`)}</h3>}
              {members.map((id) => {
                const view = Views[id];

                return (
                  <button
                    key={id}
                    className={id === active ? 'item active' : 'item'}
                    aria-current={id === active ? 'page' : undefined}
                    aria-label={collapsed ? view.title : undefined}
                    title={collapsed ? view.title : undefined}
                    onClick={() => onChoose(id)}
                  >
                    {view.icon}
                    {!collapsed && <span>{view.title}</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
