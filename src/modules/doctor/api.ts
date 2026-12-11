/**
 * The doctor module's bridge and its data. Free of Node and React, like every api.ts,
 * because the preload and the window both import it.
 */
import type { Transport } from '../../shared/module.ts';
import type { MachineId } from '../../shared/types.ts';
import type { InstallView } from './install.ts';

/**
 * `optional`: absent, and nothing the open project has needs it (Flutter with no Flutter
 * app). Shown so it's known before it's needed, never counted as something to fix.
 */
export type CheckStatus = 'ok' | 'missing' | 'warn' | 'optional';

/** Every check, in one place: the window's Install sends an id, and main accepts only these. */
export const CheckIds = ['adb', 'emulator', 'avds', 'keylo', 'git', 'node', 'gh', 'flutter', 'maestro', 'ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods', 'macJava', 'macAndroidSdk', 'macMaestro'] as const;

export type CheckId = (typeof CheckIds)[number];

/**
 * One doctor line. `id` selects the wording in doctor.json; `value` is a fact to show
 * beside it (a version, a count, a path), never a sentence.
 */
export interface Check {
  readonly machine: MachineId;
  readonly id: CheckId;
  readonly status: CheckStatus;
  readonly value?: string;

  /**
   * The Flutter version the open project pins (flutterSdk.ts), on the Flutter checks: what
   * was looked for is that version, not whichever Flutter is on the PATH.
   */
  readonly pinned?: string;

  /** How to install it, when it isn't OK and something can (install.ts). */
  readonly install?: InstallView;
}

/** What Install did: ran the command (its exit code), or opened the download page. */
export type InstallResult = { readonly kind: 'run'; readonly code: number } | { readonly kind: 'page' } | { readonly kind: 'none' };

export const DoctorChannels = {
  run: 'doctor:run',
  install: 'doctor:install',
} as const;

/** An installer's output, line by line, for the row that started it. */
export const DoctorEvents = {
  installOutput: 'doctor:install-output',
} as const;

export interface DoctorApi {
  run(): Promise<readonly Check[]>;

  /** Installs what a check found missing, as main works out how; the window never names a command. */
  install(id: CheckId): Promise<InstallResult>;
  onInstallOutput(listener: (output: { readonly id: CheckId; readonly line: string }) => void): () => void;
}

export const doctorBridge = ({ invoke, on }: Transport): DoctorApi => ({
  run: () => invoke(DoctorChannels.run) as Promise<readonly Check[]>,
  install: (id) => invoke(DoctorChannels.install, id) as Promise<InstallResult>,
  onInstallOutput: (listener) => on(DoctorEvents.installOutput, (payload) => listener(payload as { id: CheckId; line: string })),
});

/** The checks that need fixing: a tool the project doesn't need is shown, never counted. */
export const failingChecks = (checks: readonly Check[]): number => checks.filter((check) => check.status !== 'ok' && check.status !== 'optional').length;
