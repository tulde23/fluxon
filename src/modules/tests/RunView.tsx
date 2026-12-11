/**
 * A run across devices (artboard 2, 2026-12-10): the runs started together, a lane per device
 * with each flow's mark, time and note, live from Maestro's console while it runs; and below,
 * the failure picked in a lane: the screen at the failed step, the steps up to it, a log line,
 * and what to do next.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { FlowReport, RunReport } from '../../project/maestro.ts';
import type { Device } from '../../shared/types.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { openModule } from '../../ui/navigate.ts';
import type { Suite, TestRun } from './api.ts';
import type { Preparing } from './FlowsPage.tsx';
import { followedLane, LiveScreen } from './LiveScreen.tsx';
import { type Batch, batchCounts, caseMark, type LaneFlow, parseProgress, tookSeconds } from './model.ts';
import type { DetailView } from './RunDetail.tsx';
import { Screenshot } from './RunDetail.tsx';
import { clock, flowNamesOf, MarkGlyph, minutesSeconds, newBatchId, runKind, t } from './shared.ts';

/** A run's lane: its flows as the log has them while it runs, else as its report has them. */
export function laneFlows(run: TestRun, suite: Suite | undefined, lines: readonly string[]): { readonly flows: readonly LaneFlow[]; readonly done: number } {
  const names = flowNamesOf(run, suite);

  if (run.status === 'running') {
    return parseProgress(lines, names);
  }

  const flows = names.map((name): LaneFlow => {
    const found = run.cases.find((each) => each.name === name);

    return found
      ? {
          name,
          state: caseMark(found),
          ...(found.seconds !== undefined ? { seconds: found.seconds } : {}),
          ...(found.flaky ? { note: t('runView.retried'), retried: true } : !found.ok && found.message ? { note: found.message } : {}),
        }
      : { name, state: 'notRun' };
  });

  return { flows, done: run.cases.length };
}

/** What a batch ran, in words: `tag smoke`, `sign-in`, `3 flows`, `all`. */
function whatRan(batch: Pick<Batch, 'flows' | 'tags'>, suite: Suite | undefined): string {
  if (batch.tags && batch.tags.length > 0) {
    return t('runView.whatTag', { tags: batch.tags.join(', ') });
  }

  if (batch.flows && batch.flows.length > 0) {
    const first = suite?.flows.find((flow) => flow.file === batch.flows![0])?.name ?? batch.flows[0]!.replace(/\.ya?ml$/i, '');

    return t('runView.whatFlows', { count: batch.flows.length, flow: first });
  }

  return t('runView.whatAll');
}

/** A line of the device's own log near a failure: an error the app logged, if the run's log holds one. */
function errorLine(lines: readonly string[]): string | undefined {
  return [...lines].reverse().find((line) => !line.startsWith('fluxon:') && /(\bE\/|\bFATAL\b|Exception|\bError:|\[error\])/.test(line))?.trim();
}

export function RunView({
  batch,
  preparing,
  suites,
  devices,
  lines,
  onBack,
  onReport,
  onStarted,
}: {
  readonly batch: Batch | undefined;
  readonly preparing: readonly Preparing[];
  readonly suites: readonly Suite[];
  readonly devices: readonly Device[];
  readonly lines: Readonly<Record<string, readonly string[]>>;
  readonly onBack: () => void;
  readonly onReport: (runId: string, view?: DetailView) => void;
  readonly onStarted: (batch: string) => void;
}) {
  const suite = suites.find((each) => each.app === batch?.app);
  const runs = batch?.runs ?? [];
  const [picked, setPicked] = useState<{ run: string; flow: string } | null>(null);

  const lanes = useMemo(() => runs.map((run) => ({ run, ...laneFlows(run, suite, lines[run.job] ?? []) })), [runs, suite, lines]);

  // The live screen follows the lane whose log moved last, unless one is pinned.
  const [pinned, setPinned] = useState<string | null>(null);
  const [lastMoved, setLastMoved] = useState<string | null>(null);
  const seen = useRef(new Map<string, number>());

  useEffect(() => {
    for (const run of runs) {
      const count = lines[run.job]?.length ?? 0;

      if (run.status === 'running' && count > (seen.current.get(run.job) ?? 0)) {
        setLastMoved(run.id);
      }

      seen.current.set(run.job, count);
    }
  }, [runs, lines]);

  const runningIds = lanes.filter((lane) => lane.run.status === 'running').map((lane) => lane.run.id);
  const watchedId = followedLane(runningIds, pinned, lastMoved);
  const watched = lanes.find((lane) => lane.run.id === watchedId);
  const watchedFlow = watched?.flows.find((flow) => flow.state === 'running');

  // The failure shown: the one picked, else the first a finished lane has.
  const firstFailure = lanes.flatMap((lane) => (lane.run.status === 'running' ? [] : lane.flows.filter((flow) => flow.state === 'failed').map((flow) => ({ run: lane.run.id, flow: flow.name }))))[0];
  const shown = picked ?? firstFailure ?? null;
  const shownRun = runs.find((run) => run.id === shown?.run);

  if (!batch && preparing.length === 0) {
    return (
      <section className="tests-runview">
        <div className="tests-page-head">
          <IconButton showLabel label={t('runView.back')} path={Glyphs.back} onClick={onBack} />
        </div>
        <p className="muted small">{t('run.starting')}</p>
      </section>
    );
  }

  const counts = batch ? batchCounts(batch) : { passed: 0, failed: 0, flaky: 0, running: 0 };
  const deviceCount = runs.length + preparing.length;
  const flowCount = Math.max(0, ...lanes.map((lane) => lane.flows.length));
  const startedAt = batch?.startedAt ?? new Date().toISOString();
  const live = runs.filter((run) => run.status === 'running');

  const cancelAll = async () => {
    for (const run of live) {
      await window.fluxon.builds.cancel(run.job).catch(() => undefined);
    }
  };

  return (
    <section className="tests-runview">
      <div className="tests-page-head">
        <IconButton showLabel label={t('runView.back')} path={Glyphs.back} onClick={onBack} />
        <h1>{t('runView.title', { when: clock(startedAt), what: whatRan(batch ?? {}, suite), flows: flowCount, devices: deviceCount, count: deviceCount })}</h1>
        <span className="muted small">
          {[...(batch?.commit ? [t('runView.commit', { commit: batch.commit })] : []), ...(batch?.from === 'cli' ? [t('runView.fromCli')] : [])].join(' · ')}
        </span>
        <span className="spacer" />
        <span className="tests-pill ok">{t('runView.passed', { count: counts.passed })}</span>
        {counts.failed > 0 ? <span className="tests-pill danger">{t('runView.failed', { count: counts.failed })}</span> : null}
        {counts.flaky > 0 ? <span className="tests-pill warn">{t('runView.flaky', { count: counts.flaky })}</span> : null}
        {counts.running + preparing.length > 0 ? <span className="tests-pill">{t('runView.running', { count: counts.running + preparing.length })}</span> : null}
        {live.length > 0 ? <IconButton showLabel tone="danger" label={t('runView.cancel')} hint={t('runView.cancelHint')} path={Glyphs.stop} onClick={() => void cancelAll()} /> : null}
      </div>

      <div className={watched ? 'tests-runview-body watching' : 'tests-runview-body'}>
        <div className="tests-lanes">
        {lanes.map((lane) => {
          const kind = runKind(lane.run);
          const total = lane.flows.length;
          const pct = total === 0 ? (lane.run.status === 'running' ? 0 : 100) : Math.round((lane.done / total) * 100);

          return (
            <section key={lane.run.id} className={lane.run.id === watchedId ? 'tests-lane watched' : 'tests-lane'} aria-label={lane.run.deviceName ?? lane.run.serial}>
              <header>
                <span className={`tests-dot ${kind.tone}`} />
                <strong>{lane.run.deviceName ?? lane.run.serial}</strong>
                <span className="muted small">{kind.word}</span>
                <span className="spacer" />
                <span className="muted small">
                  {lane.run.status === 'cancelled' ? t('runView.cancelled') : t('runView.progress', { done: lane.done, count: total })}
                </span>
                {lane.run.status === 'running' && runningIds.length > 1 && lane.run.id !== watchedId ? (
                  <IconButton label={t('live.watch')} hint={t('live.watchHint')} path={Glyphs.live} onClick={() => setPinned(lane.run.id)} />
                ) : null}
                {lane.run.status === 'running' ? (
                  <IconButton label={t('runView.stop')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(lane.run.job)} />
                ) : null}
                <IconButton label={t('runView.report')} hint={t('runView.reportHint')} path={Glyphs.lines} onClick={() => onReport(lane.run.id)} />
              </header>
              <div className="tests-lane-bar">
                <span style={{ width: `${pct}%` }} className={lane.run.status === 'running' ? 'live' : lane.flows.some((flow) => flow.state === 'failed') ? 'bad' : 'good'} />
              </div>
              <ul>
                {lane.flows.map((flow) => {
                  const failed = flow.state === 'failed';
                  const selected = shown?.run === lane.run.id && shown.flow === flow.name;

                  return (
                    <li key={flow.name} className={`mark-${flow.state}${selected ? ' selected' : ''}`}>
                      <button type="button" disabled={!failed} aria-pressed={failed ? selected : undefined} onClick={() => setPicked({ run: lane.run.id, flow: flow.name })}>
                        <span className="tests-lane-mark">{flow.state === 'running' ? <FluxSpinner size={12} /> : MarkGlyph[flow.state]}</span>
                        <span className="tests-lane-flow">
                          <span>{flow.name}</span>
                          {flow.note ? <span className="tests-lane-note">{flow.note}</span> : null}
                        </span>
                        <span className="muted small">{flow.seconds !== undefined ? `${Math.round(flow.seconds)}s` : ''}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {preparing.map((each) => (
          <section key={each.deviceId} className="tests-lane" aria-label={each.name}>
            <header>
              {each.problem ? <span className="tests-dot danger" /> : <FluxSpinner size={12} />}
              <strong>{each.name}</strong>
            </header>
            <div className="tests-lane-bar">
              <span style={{ width: '0%' }} className="live" />
            </div>
            <p className={each.problem ? 'problem small tests-lane-pad' : 'muted small tests-lane-pad'}>{each.note}</p>
          </section>
        ))}
        </div>
        {watched ? (
          <LiveScreen
            device={devices.find((each) => each.address === watched.run.serial)}
            name={watched.run.deviceName ?? watched.run.serial}
            flow={watchedFlow?.name}
            step={watchedFlow?.note}
            pinned={pinned === watched.run.id}
            canFollow={runningIds.length > 1}
            onFollow={() => setPinned(null)}
          />
        ) : null}
      </div>

      {shown && shownRun ? (
        <FailurePanel key={`${shown.run}|${shown.flow}`} run={shownRun} flow={shown.flow} suite={suite} devices={devices} lines={lines[shownRun.job] ?? []} onReport={onReport} onStarted={onStarted} />
      ) : batch && !batch.running ? (
        <p className="muted small tests-runview-note">{counts.failed === 0 ? t('runView.noFailure') : t('runView.pickFailure')}</p>
      ) : null}
    </section>
  );
}

/** One failed flow on one device: where it stopped, what it saw, and what to do next. */
function FailurePanel({
  run,
  flow,
  suite,
  devices,
  lines,
  onReport,
  onStarted,
}: {
  readonly run: TestRun;
  readonly flow: string;
  readonly suite: Suite | undefined;
  readonly devices: readonly Device[];
  readonly lines: readonly string[];
  readonly onReport: (runId: string, view?: DetailView) => void;
  readonly onStarted: (batch: string) => void;
}) {
  const [report, setReport] = useState<RunReport | null | undefined>(undefined);
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const onDisk = run.id !== run.job;

  useEffect(() => {
    if (!onDisk) {
      setReport(null);

      return;
    }

    let current = true;

    window.fluxon.tests.report(run.id).then(
      (found) => current && setReport(found),
      () => current && setReport(null),
    );

    return () => {
      current = false;
    };
  }, [run.id, onDisk]);

  const found: FlowReport | undefined = report?.flows.find((each) => each.name === flow);
  const steps = found?.steps.filter((step) => step.depth === 0) ?? [];
  const failedAt = steps.findIndex((step) => step.status === 'failed');
  const failedStep = failedAt >= 0 ? steps[failedAt] : undefined;
  const upTo = failedAt >= 0 ? steps.slice(Math.max(0, failedAt - 3), failedAt + 1) : steps.slice(-4);
  const shot = failedStep?.screenshot ?? found?.steps.find((step) => step.screenshot)?.screenshot;
  const file = suite?.flows.find((each) => each.name === flow)?.file;
  const device = devices.find((each) => each.address === run.serial);
  const logLine = errorLine(lines);
  const caseFound = run.cases.find((each) => each.name === flow);
  const took = tookSeconds(run.startedAt, run.endedAt);

  const act = async (work: () => Promise<string | void>) => {
    try {
      const said = await work();

      setNote(said ? { text: said } : null);
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    }
  };

  return (
    <section className="tests-failure" aria-label={t('runView.failure', { flow, device: run.deviceName ?? run.serial })}>
      <div className="tests-failure-shot">
        {shot && onDisk ? <Screenshot folder={run.id} path={shot} openFile={(path) => void act(() => window.fluxon.tests.openFile(run.id, path))} /> : <span className="muted small">{report === undefined ? t('runView.readingReport') : t('runView.shotMissing')}</span>}
      </div>
      <div className="tests-failure-body">
        <div className="tests-failure-head">
          <strong className="danger-text">
            {MarkGlyph.failed} {flow} · {run.deviceName ?? run.serial}
          </strong>
          {failedAt >= 0 ? (
            <span className="muted small">
              {t('runView.stepOf', { step: failedAt + 1, count: steps.length })}
              {caseFound?.seconds !== undefined ? ` · ${caseFound.seconds.toFixed(1)}s` : ''}
            </span>
          ) : null}
        </div>
        {upTo.length > 0 ? (
          <ol className="tests-failure-steps" start={failedAt >= 0 ? Math.max(0, failedAt - 3) + 1 : Math.max(1, steps.length - 3)}>
            {upTo.map((step, index) => (
              <li key={index} className={step.status === 'failed' ? 'danger-text' : undefined}>
                {step.label} {step.status === 'failed' ? `: ${step.error ?? caseFound?.message ?? ''}` : MarkGlyph.passed}
              </li>
            ))}
          </ol>
        ) : caseFound?.message ? (
          <p className="danger-text small">{caseFound.message}</p>
        ) : null}
        {logLine ? <pre className="tests-failure-log">{logLine}</pre> : null}
        <div className="tests-failure-actions">
          <IconButton
            showLabel
            tone="primary"
            label={t('runView.again')}
            path={Glyphs.run}
            disabled={!file}
            onClick={() =>
              void act(async () => {
                const batch = newBatchId();

                await window.fluxon.builds.startProject({
                  kind: 'test',
                  app: run.app,
                  device: run.serial,
                  batch,
                  ...(run.deviceName ? { name: run.deviceName } : {}),
                  ...(run.platform === 'ios' ? { platform: 'ios' as const } : {}),
                  flows: [file!],
                });
                onStarted(batch);
              })
            }
          />
          {run.recording && onDisk ? (
            <IconButton showLabel label={took !== undefined ? t('runView.play', { length: minutesSeconds(took) }) : t('runView.playShort')} path={Glyphs.run} onClick={() => onReport(run.id, 'recording')} />
          ) : null}
          <IconButton
            showLabel
            label={t('runView.deviceLog')}
            hint={t('runView.deviceLogHint')}
            path={Glyphs.lines}
            onClick={() => (device ? openModule({ id: 'devices', device: device.id, tool: 'logs' }) : setNote({ text: t('runView.deviceGone'), problem: true }))}
          />
          <IconButton showLabel label={t('runView.editor')} path={Glyphs.open} disabled={!file || !suite} onClick={() => file && suite && void act(() => window.fluxon.devices.openFlow(suite.app, file))} />
          <IconButton showLabel label={t('runView.wholeLog')} path={Glyphs.lines} onClick={() => onReport(run.id, 'log')} />
        </div>
        {note ? <p className={note.problem ? 'problem small' : 'muted small'}>{note.text}</p> : null}
      </div>
    </section>
  );
}
