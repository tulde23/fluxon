/**
 * A run's report as the player's steps (2026-12-10): every top-level step Maestro timed, with
 * its flow, on the clock the recording's parts use (maestro.ts reads `at` from commands.json).
 * Nested steps (a runFlow's insides) stay in the report; on a timeline they'd crowd it.
 */
import type { RunReport } from '../project/maestro.ts';
import type { PlayerStep } from './RecordingPlayer.tsx';

export function reportSteps(report: RunReport): PlayerStep[] {
  return report.flows
    .flatMap((flow) => flow.steps.filter((step) => step.depth === 0 && step.at !== undefined).map((step) => ({ at: step.at as number, label: step.label, status: step.status, flow: flow.name })))
    .sort((a, b) => a.at - b.at);
}
