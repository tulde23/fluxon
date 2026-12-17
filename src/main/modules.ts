import { buildsMain } from '../modules/builds/main.ts';
import { devicesMain } from '../modules/devices/main.ts';
import { doctorMain } from '../modules/doctor/main.ts';
import { githubMain } from '../modules/github/main.ts';
import { settingsMain } from '../modules/settings/main.ts';
import { storesMain } from '../modules/stores/main.ts';
import { testsMain } from '../modules/tests/main.ts';
import type { MainModule, ModuleId } from '../shared/module.ts';

/** Keyed by module, so a module added to `ModuleIds` and not here fails to typecheck. */
export const MainModules: Record<ModuleId, MainModule> = {
  devices: devicesMain,
  tests: testsMain,
  builds: buildsMain,
  stores: storesMain,
  doctor: doctorMain,
  github: githubMain,
  settings: settingsMain,
};
