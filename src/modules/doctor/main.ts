import { shell } from 'electron';

import type { MainModule } from '../../shared/module.ts';
import { type CheckId, DoctorChannels, DoctorEvents } from './api.ts';
import { installTool, runDoctor } from './service.ts';

const CheckIds: readonly CheckId[] = ['adb', 'emulator', 'avds', 'keylo', 'git', 'node', 'gh', 'flutter', 'ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods'];

export const doctorMain: MainModule = {
  register(ipc, emit) {
    ipc.handle(DoctorChannels.run, () => runDoctor());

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
