import { buildsView } from '../../modules/builds/view.tsx';
import { devicesView } from '../../modules/devices/view.tsx';
import { doctorView } from '../../modules/doctor/view.tsx';
import { githubView } from '../../modules/github/view.tsx';
import { settingsView } from '../../modules/settings/view.tsx';
import type { ModuleId } from '../../shared/module.ts';
import type { ModuleView } from '../../ui/module.ts';

/** Keyed by module, so a module added to `ModuleIds` and not here fails to typecheck. */
export const Views: Record<ModuleId, ModuleView> = {
  devices: devicesView,
  builds: buildsView,
  doctor: doctorView,
  github: githubView,
  settings: settingsView,
};
