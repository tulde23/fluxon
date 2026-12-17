import { buildsView } from '../../modules/builds/view.tsx';
import { devicesView } from '../../modules/devices/view.tsx';
import { doctorView } from '../../modules/doctor/view.tsx';
import { githubView } from '../../modules/github/view.tsx';
import { settingsView } from '../../modules/settings/view.tsx';
import { storesView } from '../../modules/stores/view.tsx';
import { testsView } from '../../modules/tests/view.tsx';
import { type ModuleId, ModuleIds } from '../../shared/module.ts';
import type { ModuleView } from '../../ui/module.ts';

/** Keyed by module, so a module added to `ModuleIds` and not here fails to typecheck. */
export const Views: Record<ModuleId, ModuleView> = {
  devices: devicesView,
  tests: testsView,
  builds: buildsView,
  stores: storesView,
  doctor: doctorView,
  github: githubView,
  settings: settingsView,
};

/** The modules with a tab. Settings opens as a dialog from the top bar's cog instead. */
/** Settings and Doctor (2026-12-11) are Fluxon's, not a project's work: both live in the Settings page. */
export const TabModules = ModuleIds.filter((id) => id !== 'settings' && id !== 'doctor');
