/**
 * The doctor module's bridge and its data. Free of Node and React, like every api.ts,
 * because the preload and the window both import it.
 */
import type { Transport } from '../../shared/module.ts';
import type { MachineId } from '../../shared/types.ts';

export type CheckStatus = 'ok' | 'missing' | 'warn';

export type CheckId = 'adb' | 'emulator' | 'avds' | 'keylo' | 'ssh' | 'xcode' | 'simulators' | 'macAdb' | 'macRepo';

/**
 * One doctor line. `id` selects the wording in doctor.json; `value` is a fact to show
 * beside it (a version, a count, a path), never a sentence.
 */
export interface Check {
  readonly machine: MachineId;
  readonly id: CheckId;
  readonly status: CheckStatus;
  readonly value?: string;
}

export const DoctorChannels = {
  run: 'doctor:run',
} as const;

export interface DoctorApi {
  run(): Promise<readonly Check[]>;
}

export const doctorBridge = ({ invoke }: Transport): DoctorApi => ({
  run: () => invoke(DoctorChannels.run) as Promise<readonly Check[]>,
});
