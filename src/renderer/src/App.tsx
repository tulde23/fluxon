import { useEffect, useState } from 'react';

import { type ModuleId, ModuleIds } from '../../shared/module.ts';
import { ConfirmLayer } from '../../ui/Confirm.tsx';
import { PopoverLayer } from '../../ui/Popover.tsx';
import { SettingsDialog, type SettingsSection } from '../../modules/settings/view.tsx';
import { TabModules, Views } from './modules.ts';
import { Splash } from './Splash.tsx';
import { StatusBar } from './StatusBar.tsx';
import { TopBar } from './TopBar.tsx';

/*
 * The chosen module is a convenience for this viewer, so it lives in localStorage, read and written inside try/catch: storage can be blocked or
 * throw, and the window has to open either way.
 */
const ActiveKey = 'orb-insights.module';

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

  return TabModules.find((id) => id === stored) ?? TabModules[0] ?? ModuleIds[0];
}

export function App() {
  const [active, setActive] = useState<ModuleId>(initialModule);
  const [version, setVersion] = useState<string | undefined>(undefined);
  const [settings, setSettings] = useState<SettingsSection | null>(null);

  useEffect(() => {
    window.orb.settings.version().then(setVersion, () => undefined);
  }, []);

  const choose = (id: ModuleId) => {
    setActive(id);
    write(ActiveKey, id);
  };

  return (
    <div className="shell">
      <TopBar active={active} onChoose={choose} onOpenSettings={() => setSettings('repository')} />
      <main className="stage">
        {/* The page's heading, for a screen reader: the active tab already shows it. */}
        <h1 className="visually-hidden">{Views[active].title}</h1>
        {/*
          Every module stays mounted and the others are hidden, so switching away from
          Devices mid-boot, or with a screenshot refreshing, does not lose it.
        */}
        {TabModules.map((id) => {
          const { View } = Views[id];

          return (
            <section key={id} className="module" hidden={id !== active}>
              <View />
            </section>
          );
        })}
      </main>
      <StatusBar onOpenBuilds={() => choose('builds')} onOpenSettings={() => setSettings('about')} />
      <PopoverLayer />
      <SettingsDialog section={settings} onSection={setSettings} onClose={() => setSettings(null)} />
      <ConfirmLayer />
      <Splash version={version} />
    </div>
  );
}
