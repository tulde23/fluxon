import type { MainModule } from '../../shared/module.ts';
import { DoctorChannels } from './api.ts';
import { runDoctor } from './service.ts';

export const doctorMain: MainModule = {
  register(ipc) {
    ipc.handle(DoctorChannels.run, () => runDoctor());
  },
};
