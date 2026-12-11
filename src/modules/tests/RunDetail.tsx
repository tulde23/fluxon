/**
 * One device's run, as it was before the Run view (2026-12-10): its report step by step, its
 * recording beside its steps, its screenshots, and its log. Cells, lanes and the failure panel
 * open it.
 */
import { useEffect, useRef, useState } from 'react';

import type { FlowReport, RunReport, TakenShot, TestStep } from '../../project/maestro.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { RecordingPlayer } from '../../ui/RecordingPlayer.tsx';
import { reportSteps, runShots } from '../../ui/reportSteps.ts';
import type { PlayerShot } from '../../ui/RecordingPlayer.tsx';
import type { RunRecording, Suite, TestRun } from './api.ts';
import { KeepDays, t, whenWords } from './shared.ts';

const StepMarks: Record<TestStep['status'], string> = { passed: '✓', failed: '✗', skipped: '–', warned: '!', other: '·' };

const seconds = (value: number) => t('detail.seconds', { seconds: value.toFixed(1) });

export type DetailView = 'report' | 'recording' | 'shots' | 'log';

export function summary(run: TestRun): { text: string; tone: string } {
  if (run.status === 'running') {
    return { text: t('history.running'), tone: 'muted' };
  }

  if (run.cases.length === 0) {
    return { text: t(run.status === 'cancelled' ? 'history.cancelled' : 'history.noReport'), tone: 'muted' };
  }

  const passed = run.cases.filter((found) => found.ok).length;

  return { text: t('history.passed', { passed, count: run.cases.length }), tone: passed === run.cases.length ? 'ok' : 'problem' };
}

/** One run: its report, its recording beside its steps, its screenshots, its log. */
export function RunDetail({
  run,
  lines,
  suites,
  onBack,
  backLabel,
  onChanged,
  initial,
  onOpenCaptures,
}: {
  readonly run: TestRun;
  readonly lines: readonly string[];
  readonly suites: readonly Suite[];
  readonly onBack: () => void;
  readonly backLabel: string;
  readonly onChanged: () => void;
  readonly initial?: DetailView;
  readonly onOpenCaptures?: () => void;
}) {
  const finished = run.status !== 'running';
  const onDisk = run.id !== run.job || finished;
  const [report, setReport] = useState<RunReport | null | undefined>(undefined);
  const [recording, setRecording] = useState<RunRecording | null>(null);
  const [view, setView] = useState<DetailView>(initial ?? (finished ? 'report' : 'log'));
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const [kept, setKept] = useState(run.kept === true);
  const logEnd = useRef<HTMLPreElement>(null);

  // The run's folder name: History's id, or, for a run only a job knows yet, read once it ends.
  const [folder, setFolder] = useState<string | null>(run.id !== run.job ? run.id : null);

  useEffect(() => {
    if (folder || !finished) {
      return;
    }

    window.fluxon.tests.history().then((found) => setFolder(found.find((each) => each.job === run.job)?.id ?? null), () => undefined);
  }, [folder, finished, run.job]);

  useEffect(() => {
    if (!folder) {
      return;
    }

    let current = true;

    window.fluxon.tests.report(folder).then(
      (found) => current && setReport(found),
      () => current && setReport(null),
    );
    window.fluxon.tests.recording(folder).then(
      (found) => {
        if (current) {
          setRecording(found);

          // A run with a recording opens on it (2026-12-11; a failed one only, before): watching
          // the run says more than the report's table, which is a tab away.
          if (found && !initial) {
            setView('recording');
          }
        }
      },
      () => undefined,
    );

    return () => {
      current = false;
    };
  }, [folder]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (view === 'log' && !finished) {
      logEnd.current?.scrollTo({ top: logEnd.current.scrollHeight });
    }
  }, [lines.length, view, finished]);

  const act = async (work: () => Promise<string | void>) => {
    try {
      const said = await work();

      setNote(said ? { text: said } : null);
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    }
  };

  const shots = report ? report.flows.flatMap((flow) => flow.screenshots) : [];
  const [playerShots, setPlayerShots] = useState<readonly PlayerShot[]>([]);

  // The named screenshots as the player shows them: URLs main hands out, inside the run's folder only.
  useEffect(() => {
    if (!folder || !report) {
      return;
    }

    let current = true;

    void runShots(folder, report).then((found) => current && setPlayerShots(found));

    return () => {
      current = false;
    };
  }, [folder, report]);
  const views: DetailView[] = ['report', ...(recording ? (['recording'] as const) : []), ...(shots.length > 0 ? (['shots'] as const) : []), 'log'];
  const result = summary(run);
  const shotsFolder = suites.find((suite) => suite.app === run.app)?.screenshots;
  const openFile = (path: string) => folder && void act(() => window.fluxon.tests.openFile(folder, path));

  return (
    <section className="tests-detail">
      <div className="tests-detail-head">
        <IconButton showLabel label={backLabel} path={Glyphs.back} onClick={onBack} />
        <span className={`platform-dot ${run.platform}`} />
        <strong>{run.deviceName ?? run.serial}</strong>
        <span className="muted small">{whenWords(run.startedAt)}</span>
        <span className={`${result.tone} small`}>{result.text}</span>
        {run.commit ? <span className="mono small muted">{run.commit}</span> : null}
        <span className="spacer" />
        <div className="segmented" role="radiogroup" aria-label={t('detail.viewsLabel')}>
          {views.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={view === id} className={view === id ? 'active' : undefined} onClick={() => setView(id)}>
              {id === 'shots' ? t('detail.views.shots', { count: shots.length }) : t(`detail.views.${id}`)}
            </button>
          ))}
        </div>
        {run.status === 'running' ? (
          <IconButton showLabel label={t('runView.stop')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(run.job)} />
        ) : folder ? (
          <>
            {recording ? (
              <IconButton
                label={kept ? t('detail.kept') : t('detail.keep')}
                hint={t('detail.keepHint', { days: KeepDays })}
                path={Glyphs.pushpin}
                pressed={kept}
                onClick={() =>
                  void act(async () => {
                    await window.fluxon.tests.keep(folder, !kept);
                    setKept(!kept);
                    onChanged();
                  })
                }
              />
            ) : null}
            <IconButton label={t('detail.files')} hint={t('detail.filesHint')} path={Glyphs.folder} onClick={() => void act(() => window.fluxon.tests.reveal(folder))} />
          </>
        ) : null}
      </div>

      <div className="tests-detail-body">
        {view === 'log' ? (
          <pre className="log-lines test-log" ref={logEnd}>
            {lines.length > 0 ? lines.join('\n') : t('detail.noLog')}
          </pre>
        ) : !finished ? (
          <p className="muted small">{t('detail.reportAfter')}</p>
        ) : view === 'recording' && recording && report ? (
          <RecordingPlayer
            parts={recording.parts}
            steps={reportSteps(report, run.cases.filter((each) => each.flaky).map((each) => each.name))}
            name={run.flows?.length === 1 ? run.flows[0]!.replace(/\.ya?ml$/i, '') : `${run.app}-tests`}
            back={{ label: backLabel, onClick: onBack }}
            shots={playerShots}
            {...(shotsFolder !== undefined ? { shotsFolder } : {})}
            {...(onOpenCaptures ? { onOpenCaptures } : {})}
            onSaveShots={(choose) =>
              folder &&
              void act(async () => {
                const saved = await window.fluxon.tests.saveShots(folder, choose);

                return saved ? t('detail.savedShots', { count: saved.count, folder: saved.folder }) : undefined;
              })
            }
            kept={kept}
            onKeep={(next) =>
              folder &&
              void act(async () => {
                await window.fluxon.tests.keep(folder, next);
                setKept(next);
                onChanged();
              })
            }
            onSaveFrame={(png, name) => window.fluxon.tests.saveFrame(png, name, run.deviceName)}
            onSaveWalkthrough={(bytes, extension, name) => window.fluxon.tests.saveWalkthrough(bytes, extension, name, run.deviceName)}
            onReveal={(file) => void window.fluxon.tests.revealCapture(file)}
          />
        ) : view === 'shots' && folder ? (
          <ShotsView
            folder={folder}
            shots={shots}
            named={shotsFolder}
            save={(choose) =>
              void act(async () => {
                const saved = await window.fluxon.tests.saveShots(folder, choose);

                return saved ? t('detail.savedShots', { count: saved.count, folder: saved.folder }) : undefined;
              })
            }
            openFile={openFile}
          />
        ) : report === undefined && onDisk ? (
          <p className="muted small">{t('detail.checking')}</p>
        ) : !report ? (
          <p className="muted small">{t(run.status === 'cancelled' ? 'detail.cancelled' : 'detail.noReport')}</p>
        ) : (
          <ReportView report={report} run={run} folder={folder} openFile={openFile} />
        )}
        {note ? <p className={note.problem ? 'problem small' : 'small'}>{note.text}</p> : null}
      </div>
    </section>
  );
}

function ReportView({ report, run, folder, openFile }: { readonly report: RunReport; readonly run: TestRun; readonly folder: string | null; readonly openFile: (path: string) => void }) {
  const passed = report.flows.filter((flow) => flow.ok).length;

  return (
    <div className="test-report">
      <p className="muted small">
        {t('detail.head', { passed, count: report.flows.length, device: report.device ?? run.deviceName ?? '?' })}
        {report.seconds !== undefined ? ` · ${seconds(report.seconds)}` : ''}
      </p>
      {report.flows.map((flow) => (
        <FlowView key={flow.name} flow={flow} flaky={run.cases.some((found) => found.name === flow.name && found.flaky)} folder={folder} openFile={openFile} />
      ))}
    </div>
  );
}

function FlowView({ flow, flaky, folder, openFile }: { readonly flow: FlowReport; readonly flaky: boolean; readonly folder: string | null; readonly openFile: (path: string) => void }) {
  return (
    <details className={flow.ok ? 'test-report-flow passed' : 'test-report-flow failed'} open={!flow.ok}>
      <summary>
        <span className="test-mark">{flow.ok ? '✓' : '✗'}</span>
        <strong>{flow.name}</strong>
        {flaky ? <span className="chip warn">{t('detail.flakyMark')}</span> : null}
        {flow.seconds !== undefined ? <span className="muted small">{seconds(flow.seconds)}</span> : null}
      </summary>
      {flow.steps.length === 0 ? (
        <p className="muted small">{flow.message ?? t('detail.noSteps')}</p>
      ) : (
        <ol className="test-report-steps">
          {flow.steps.map((step, index) => (
            <li key={index} className={`step-${step.status}`} style={{ paddingLeft: step.depth * 14 }}>
              <div className="test-report-step">
                <span className="test-mark">{StepMarks[step.status]}</span>
                <span className="mono">{step.label}</span>
                {step.ms !== undefined ? <span className="muted small">{step.ms < 1000 ? t('detail.ms', { ms: step.ms }) : seconds(step.ms / 1000)}</span> : null}
              </div>
              {step.error ? <p className="test-message small">{step.error}</p> : null}
              {step.detail ? <p className="muted small test-detail">{step.detail}</p> : null}
              {step.screenshot && folder ? <Screenshot folder={folder} path={step.screenshot} openFile={openFile} /> : null}
            </li>
          ))}
        </ol>
      )}
      <div className="test-report-links small">
        {flow.maestroLog ? (
          <button type="button" className="link" onClick={() => openFile(flow.maestroLog as string)}>
            {t('detail.maestroLog')}
          </button>
        ) : null}
        {flow.deviceLog ? (
          <button type="button" className="link" onClick={() => openFile(flow.deviceLog as string)}>
            {t('detail.deviceLog')}
          </button>
        ) : null}
      </div>
    </details>
  );
}

function ShotsView({
  folder,
  shots,
  named,
  save,
  openFile,
}: {
  readonly folder: string;
  readonly shots: readonly TakenShot[];
  readonly named: string | undefined;
  readonly save: (choose: boolean) => void;
  readonly openFile: (path: string) => void;
}) {
  return (
    <div className="test-shots">
      <div className="test-shots-head">
        {named !== undefined ? <IconButton showLabel tone="primary" label={t('detail.saveShots', { folder: named })} hint={t('detail.saveShotsHint')} path={Glyphs.save} onClick={() => save(false)} /> : null}
        <IconButton showLabel label={t('detail.saveShotsTo')} hint={t('detail.saveShotsToHint')} path={Glyphs.folder} onClick={() => save(true)} />
        {named === undefined ? <span className="muted small">{t('detail.shotsNoFolder')}</span> : null}
      </div>
      <ul className="test-shot-grid">
        {shots.map((shot) => (
          <li key={shot.path}>
            <Screenshot folder={folder} path={shot.path} openFile={openFile} alt={shot.name} />
            <span className="mono small">{shot.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A screenshot of a run's, through the media scheme: only inside that run's folder. */
export function Screenshot({ folder, path, openFile, alt }: { readonly folder: string; readonly path: string; readonly openFile: (path: string) => void; readonly alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let current = true;

    window.fluxon.tests.shotUrl(folder, path).then(
      (found) => current && setUrl(found),
      () => undefined,
    );

    return () => {
      current = false;
    };
  }, [folder, path]);

  return url ? (
    <button type="button" className="test-shot" data-tip={t('detail.openShot')} onClick={() => openFile(path)}>
      <img src={url} alt={alt ?? t('detail.shotAlt')} />
    </button>
  ) : null;
}
