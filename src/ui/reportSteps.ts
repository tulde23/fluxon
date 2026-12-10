/**
 * A run's report as the player's steps (2026-12-10): every top-level step Maestro timed, with
 * its flow, on the clock the recording's parts use (maestro.ts reads `at` from commands.json).
 * Nested steps (a runFlow's insides) stay in the report; on a timeline they'd crowd it.
 *
 * A step that took a named screenshot (`takeScreenshot`) says so, and a failed step of a flow
 * that then passed on its retry is marked `retried`: the player draws it amber, and a
 * walkthrough can leave it out.
 */
import type { RunReport } from '../project/maestro.ts';
import type { PlayerShot, PlayerStep } from './RecordingPlayer.tsx';

/** A named screenshot's name, from its path in the run's folder. */
const shotName = (path: string) => path.replace(/^.*?\/takeScreenshot\//, '').replace(/\.png$/i, '');

export function reportSteps(report: RunReport, flaky: readonly string[] = []): PlayerStep[] {
  return report.flows
    .flatMap((flow) =>
      flow.steps
        .filter((step) => step.depth === 0 && step.at !== undefined)
        .map(
          (step): PlayerStep => ({
            at: step.at as number,
            label: step.label,
            status: step.status,
            flow: flow.name,
            ...(step.taken ? { shot: shotName(step.taken) } : {}),
            ...(step.status === 'failed' && flaky.includes(flow.name) ? { retried: true } : {}),
          }),
        ),
    )
    .sort((a, b) => a.at - b.at);
}

/** A run's named screenshots as the player shows them, each with a URL and the moment it was taken. */
export async function runShots(runId: string, report: RunReport): Promise<PlayerShot[]> {
  const taken = report.flows.flatMap((flow) =>
    flow.screenshots.map((shot) => ({ ...shot, at: flow.steps.find((step) => step.taken === shot.path)?.at })),
  );
  const found = await Promise.all(
    taken.map(async (shot) => {
      try {
        const url = await window.fluxon.tests.shotUrl(runId, shot.path);

        return [{ name: shot.name, url, ...(shot.at !== undefined ? { at: shot.at } : {}) }];
      } catch {
        return [];
      }
    }),
  );

  return found.flat();
}
