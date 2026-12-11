import { shell } from 'electron';

import { publish } from '../../engine/events.ts';
import { repoRoot } from '../../engine/repo.ts';
import type { MainModule } from '../../shared/module.ts';
import { CheckIds, DoctorChannels, DoctorEvents, failingChecks } from './api.ts';
import { installTool, runDoctor } from './service.ts';

export const doctorMain: MainModule = {
  register(ipc, emit) {
    // Every run tells the status bars how many need fixing; Doctor lives in Settings, out of sight.
    ipc.handle(DoctorChannels.run, async () => {
      const checks = await runDoctor();

      publish('doctor.checked', { root: repoRoot(), failing: failingChecks(checks) });

      return checks;
    });

    // Only a check's id crosses from the page; how it's installed is decided here.
    ipc.handle(DoctorChannels.install, (_event, raw: unknown) => {
      const id = CheckIds.find((each) => each === raw);

      if (!id) {
        throw new Error('Not a check Doctor knows');
      }

      return installTool(
        id,
        (line) => emit(DoctorEvents.installOutput, { id, line }),
        (url) => void shell.openExternal(url),
      );
    });
  },
};
