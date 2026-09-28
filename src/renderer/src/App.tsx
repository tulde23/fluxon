import { useState } from 'react';

import { type ModuleId, ModuleIds } from '../../shared/module.ts';
import { Views } from './modules.ts';
import { Sidebar } from './Sidebar.tsx';

/*
 * The chosen module and the sidebar's width are conveniences for this viewer, so they
 * live in localStorage, read and written inside try/catch: storage can be blocked or
 * throw, and the window has to open either way.
 */
const ActiveKey = 'orb-insights.module';
const CollapsedKey = 'orb-insights.sidebarCollapsed';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Remembering is a nicety; forgetting costs one click.
  }
}

function initialModule(): ModuleId {
  const stored = read(ActiveKey);

  return ModuleIds.find((id) => id === stored) ?? ModuleIds[0];
}

export function App() {
  const [active, setActive] = useState<ModuleId>(initialModule);
  const [collapsed, setCollapsed] = useState(() => read(CollapsedKey) === 'true');

  const choose = (id: ModuleId) => {
    setActive(id);
    write(ActiveKey, id);
  };

  const toggle = () => {
    setCollapsed(!collapsed);
    write(CollapsedKey, String(!collapsed));
  };

  return (
    <div className="shell">
      <Sidebar active={active} collapsed={collapsed} onChoose={choose} onToggle={toggle} />
      <main className="stage">
        <header className="stage-head">
          <h1>{Views[active].title}</h1>
        </header>
        {/*
          Every module stays mounted and the others are hidden, so switching away from
          Devices mid-boot, or with a screenshot refreshing, does not lose it.
        */}
        {ModuleIds.map((id) => {
          const { View } = Views[id];

          return (
            <section key={id} className="module" hidden={id !== active}>
              <View />
            </section>
          );
        })}
      </main>
    </div>
  );
}
