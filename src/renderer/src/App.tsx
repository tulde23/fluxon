import { useEffect, useState } from 'react';

import { type ModuleId, ModuleIds } from '../../shared/module.ts';
import { ConfirmLayer } from '../../ui/Confirm.tsx';
import { PopoverLayer } from '../../ui/Popover.tsx';
import { SettingsPage, type SettingsSection } from '../../modules/settings/view.tsx';
import { TabModules, Views } from './modules.ts';
import { SetupSteps } from './SetupSteps.tsx';
import { Splash } from './Splash.tsx';
import { StatusBar } from './StatusBar.tsx';
import { TopBar } from './TopBar.tsx';
import { Welcome } from './Welcome.tsx';
import type { WindowProject } from '../../modules/settings/api.ts';
import { windowProject } from '../../ui/project.ts';

/*
 * The chosen module is a convenience for this viewer, so it lives in localStorage, read and written inside try/catch: storage can be blocked or
 * throw, and the window has to open either way.
 */
const ActiveKey = 'fluxon.module';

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

/** Only a run's first tab shows the splash (src/main/windows.ts); every later tab opens straight onto its project. */
const withSplash = new URLSearchParams(window.location.search).get('splash') === '1';

function initialModule(): ModuleId {
  const stored = read(ActiveKey);

  return TabModules.find((id) => id === stored) ?? TabModules[0] ?? ModuleIds[0];
}

export function App() {
  const [active, setActive] = useState<ModuleId>(initialModule);

  // This tab's project (src/main/windows.ts): undefined while asking, null for a New tab.
  const [project, setProject] = useState<WindowProject | null | undefined>(undefined);

  useEffect(() => {
    void windowProject().then(setProject, () => setProject(null));
  }, []);
  const [version, setVersion] = useState<string | undefined>(undefined);
  const [settings, setSettings] = useState<SettingsSection | null>(null);

  useEffect(() => {
    window.fluxon.settings.version().then(setVersion, () => undefined);
  }, []);

  // A module tab leaves Settings, as choosing any other screen would.
  const choose = (id: ModuleId) => {
    setActive(id);
    setSettings(null);
    write(ActiveKey, id);
  };

  const inSettings = settings !== null;

  // A folder with no fluxon.yaml yet shows the setup steps, and mounts no module: each would
  // ask about a project there isn't yet.
  const ready = project && !project.setup ? project : null;

  return (
    <div className="shell">
      <TopBar
        project={ready}
        active={inSettings ? null : active}
        settingsOpen={inSettings}
        onChoose={choose}
        onOpenSettings={() => setSettings(inSettings ? null : ready ? 'project' : 'about')}
      />
      {/* Settings is a page in the tab; what it covers stays mounted, so nothing under it is lost. */}
      <SettingsPage section={settings} onSection={setSettings} onClose={() => setSettings(null)} />
      {project === null ? (
        <div className="page-host" hidden={inSettings}>
          <Welcome />
        </div>
      ) : null}
      {project?.setup ? (
        <div className="page-host" hidden={inSettings}>
          <SetupSteps project={project} />
        </div>
      ) : null}
      <main className="stage" hidden={!ready || inSettings}>
        {/* The page's heading, for a screen reader: the active tab already shows it. */}
        <h1 className="visually-hidden">{Views[active].title}</h1>
        {/*
          Every module stays mounted and the others are hidden, so switching away from
          Devices mid-boot, or with a screenshot refreshing, does not lose it.
        */}
        {/* A window with no project mounts no module: each would ask about a project it hasn't got. */}
        {(ready ? TabModules : []).map((id) => {
          const { View } = Views[id];

          return (
            <section key={id} className="module" hidden={id !== active}>
              <View />
            </section>
          );
        })}
      </main>
      <StatusBar project={ready} onOpenBuilds={() => choose('builds')} onOpenSettings={() => setSettings('about')} />
      <PopoverLayer />
      <ConfirmLayer />
      {withSplash ? <Splash version={version} /> : null}
    </div>
  );
}
