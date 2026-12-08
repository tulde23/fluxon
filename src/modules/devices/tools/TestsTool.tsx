import { useEffect, useMemo, useRef, useState } from 'react';

import type { InstalledApp } from '../../../engine/parse.ts';
import type { FlowReport, FlowSummary, RunReport, TakenShot, TestStep } from '../../../project/maestro.ts';
import type { Job, JobWithLines } from '../../builds/api.ts';
import { FluxSpinner } from '../../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** The most of a run's log the tool keeps; the Builds tab keeps the same job too. */
const MaxLogLines = 5_000;

/** Maestro's own guide to writing flows; opens in the browser (windows.ts lets https through). */
const MaestroDocs = 'https://docs.maestro.dev/';

/** What the flow list shows, by the last run's result. */
const Filters = ['all', 'failed', 'passed', 'notRun'] as const;
type Filter = (typeof Filters)[number];

type View = 'report' | 'shots' | 'log';

/** Why this device can't run the project's tests yet, or null when it can. */
function unavailable(device: ToolProps['device']): string | null {
  // An Android device of this PC's, or an iOS simulator on the Mac (Maestro runs there, over ssh).
  const android = device.platform === 'android' && device.machine === 'local';
  const simulator = device.platform === 'ios' && device.machine === 'mac' && device.kind === 'simulator';

  if (!android && !simulator) {
    return t(device.platform === 'ios' ? 'tests.simulatorsOnly' : 'tests.thisPcOnly');
  }

  return device.state === 'running' && device.address ? null : t('reasons.notRunning');
}

/** A run's time of day. */
const at = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const seconds = (value: number) => t('tests.seconds', { seconds: value.toFixed(1) });

const StepMarks: Record<TestStep['status'], string> = { passed: '✓', failed: '✗', skipped: '–', warned: '!', other: '·' };

/**
 * The project's Maestro flows on this device (2026-12-03, project/maestro.ts): each app's
 * `tests:` folder in fluxon.yaml. Three parts, top to bottom: what a run does and a filter;
 * the flows, which scroll (each with its name, purpose, steps, its file to read or open, and
 * its last result); and the last run, pinned, with Maestro's report laid out step by step
 * (a failure's error, explanation and screenshot) or the run's whole log, which streams while
 * it runs. A run is a job like a build, so the Builds tab lists it too. A run whose flows took
 * screenshots (`takeScreenshot`) has a third view, Screenshots, which saves them into the
 * project (2026-12-08): the app's `screenshots:` folder, or one chosen.
 */
export function TestsTool({ device, app, config }: ToolProps) {
  const suites = config?.tests ?? [];
  const serial = device.address;
  const [runs, setRuns] = useState<readonly Job[]>([]);
  const [lines, setLines] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [chosenRun, setChosenRun] = useState<string | null>(null);
  const [view, setView] = useState<View>('report');
  const [report, setReport] = useState<RunReport | null | undefined>(undefined);
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [installed, setInstalled] = useState<InstalledApp | null | undefined>(undefined);
  const { busy, error, status, run } = useAction();
  const why = unavailable(device);
  const latest = runs.at(-1);
  const running = latest?.status === 'running';
  const shownRun = runs.find((job) => job.id === chosenRun) ?? latest;
  const logEnd = useRef<HTMLPreElement>(null);

  // This device's test runs and their logs: those kept when the tool opens, then each change and line.
  useEffect(() => {
    if (!serial) {
      return undefined;
    }

    const mine = (candidate: Job) => candidate.run?.kind === 'test' && candidate.run.device === serial;
    const sorted = (list: readonly Job[]) => [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const known = new Set<string>();

    void window.fluxon.builds.jobs().then((jobs) => {
      const found = jobs.filter(mine) as JobWithLines[];

      found.forEach((job) => known.add(job.id));
      setRuns((before) => sorted([...found.filter((job) => !before.some((other) => other.id === job.id)), ...before]));
      setLines((before) => ({ ...Object.fromEntries(found.map((job) => [job.id, job.lines])), ...before }));
    });

    const offJob = window.fluxon.events.on('job.changed', (changed) => {
      if (mine(changed)) {
        known.add(changed.id);
        setRuns((before) => sorted([...before.filter((other) => other.id !== changed.id), changed]));
      }
    });
    const offOutput = window.fluxon.builds.onOutput((batch) => {
      if (known.has(batch.jobId)) {
        setLines((before) => ({ ...before, [batch.jobId]: [...(before[batch.jobId] ?? []), ...batch.lines].slice(-MaxLogLines) }));
      }
    });

    return () => {
      offJob();
      offOutput();
    };
  }, [serial]);

  // A new run is the one shown, with its log while it runs and its report once it ends.
  useEffect(() => {
    if (latest) {
      setChosenRun(latest.id);
      setView(latest.status === 'running' ? 'log' : 'report');
    }
  }, [latest?.id, latest?.status]);

  // The shown run's report, read when it has ended.
  useEffect(() => {
    if (!shownRun || shownRun.status === 'running') {
      setReport(undefined);

      return;
    }

    let current = true;

    setReport(undefined);
    window.fluxon.builds.testReport(shownRun.id).then(
      (found) => current && setReport(found),
      () => current && setReport(null),
    );

    return () => {
      current = false;
    };
  }, [shownRun?.id, shownRun?.status]);

  // The build of the app installed here, looked at again after each run.
  useEffect(() => {
    if (why !== null) {
      return;
    }

    void window.fluxon.devices
      .appInfo(device.id)
      .then(setInstalled)
      .catch(() => setInstalled(null));
  }, [device.id, why, latest?.endedAt]);

  // The log follows its end while it streams.
  const shownLines = (shownRun && lines[shownRun.id]) ?? [];

  useEffect(() => {
    if (view === 'log' && shownRun?.status === 'running') {
      logEnd.current?.scrollTo({ top: logEnd.current.scrollHeight });
    }
  }, [shownLines.length, view, shownRun?.status]);

  // Each flow's last result, by the name Maestro reports it under: from the newest run that ran it.
  const lastResult = useMemo(() => {
    const results = new Map<string, NonNullable<Job['tests']>['cases'][number]>();

    for (const job of runs) {
      for (const found of job.tests?.cases ?? []) {
        results.set(found.name, found);
      }
    }

    return results;
  }, [runs]);

  const start = (appKey: string, flow?: string) =>
    void run('start', async () => {
      if (serial) {
        await window.fluxon.builds.startProject({ kind: 'test', app: appKey, device: serial, ...(flow ? { flow } : {}), ...(device.platform === 'ios' ? { platform: 'ios' as const } : {}) });
      }
    });

  const stop = () =>
    void run('stop', async () => {
      if (latest) {
        await window.fluxon.builds.cancel(latest.id);
      }
    });

  const files = (job: Job) =>
    void run('reveal', async () => {
      await window.fluxon.builds.revealTests(job.id);
    });

  const openFile = (job: Job, path: string) =>
    void run('openFile', async () => {
      await window.fluxon.builds.openTestFile(job.id, path);
    });

  const saveShots = (job: Job, choose: boolean) =>
    void run('saveShots', async () => {
      const saved = await window.fluxon.builds.saveTestShots(job.id, choose);

      return saved ? t('tests.savedShots', { count: saved.count, folder: saved.folder }) : undefined;
    });

  const edit = (appKey: string, file: string) =>
    void run('edit', async () => {
      await window.fluxon.devices.openFlow(appKey, file);
    });

  const intro = (
    <div className="tests-intro">
      <p>{t('tests.intro')}</p>
      <p className="muted small">
        {t('tests.learn')}{' '}
        <a href={MaestroDocs} target="_blank" rel="noreferrer">
          docs.maestro.dev
        </a>
      </p>
    </div>
  );

  if (suites.length === 0) {
    return (
      <div className="tool tests">
        {intro}
        <section>
          <h3>{t('tests.setUp')}</h3>
          <p className="small">{t('tests.none')}</p>
          <pre className="test-yaml">{t('tests.example')}</pre>
        </section>
      </div>
    );
  }

  const shots = report ? report.flows.flatMap((flow) => flow.screenshots) : [];
  const words = query.trim().toLowerCase();
  const matches = (flow: FlowSummary): boolean => {
    const result = lastResult.get(flow.name);
    const byStatus = filter === 'all' || (filter === 'notRun' ? !result : filter === 'passed' ? result?.ok === true : result?.ok === false);
    const byWords = !words || [flow.name, flow.file, flow.description ?? '', ...flow.steps].some((text) => text.toLowerCase().includes(words));

    return byStatus && byWords;
  };
  const total = suites.reduce((sum, suite) => sum + suite.flows.length, 0);
  const shown = suites.reduce((sum, suite) => sum + suite.flows.filter(matches).length, 0);

  return (
    <div className="tool tests">
      <div className="tests-top">
        {intro}
        {why ? <p className="warning small">{why}</p> : null}
        <div className="tests-filter">
          <input className="field" type="search" placeholder={t('tests.search')} aria-label={t('tests.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className="segmented" role="radiogroup" aria-label={t('tests.filterBy')}>
            {Filters.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={filter === id} className={filter === id ? 'active' : undefined} onClick={() => setFilter(id)}>
                {t(`tests.filters.${id}`)}
              </button>
            ))}
          </div>
          <span className="muted small">{t('tests.showing', { shown, total })}</span>
        </div>
      </div>

      <div className="tests-list">
        {suites.map((suite) => {
          const appIds = [...new Set(suite.flows.flatMap((flow) => (flow.appId ? [flow.appId] : [])))];
          const thisId = device.platform === 'ios' ? app?.ios?.id : app?.android?.id;
          const drivesThisApp = thisId !== undefined && appIds.includes(thisId);
          const visible = suite.flows.filter(matches);

          return (
            <section key={suite.app}>
              <div className="tests-suite-head">
                <h3>{t('tests.suite', { app: suite.app, folder: suite.folder })}</h3>
                <IconButton
                  showLabel
                  tone="primary"
                  label={t('tests.runAll', { count: suite.flows.length })}
                  hint={t('tests.runAllHint')}
                  path={Glyphs.run}
                  disabled={why !== null || running || busy !== null || suite.flows.length === 0}
                  onClick={() => start(suite.app)}
                />
              </div>

              <dl className="test-facts">
                <dt>{t('tests.drives')}</dt>
                <dd className="mono">{appIds.length > 0 ? appIds.join(', ') : t('tests.noAppId')}</dd>
                {drivesThisApp ? (
                  <>
                    <dt>{t('tests.installed')}</dt>
                    <dd>
                      {installed === undefined ? (
                        t('tests.checking')
                      ) : installed === null ? (
                        <span className="warning">{t('tests.notInstalled')}</span>
                      ) : (
                        t('tests.installedBuild', { version: installed.version ?? '?', build: installed.build ?? '?' })
                      )}
                    </dd>
                  </>
                ) : null}
              </dl>

              {suite.flows.length === 0 ? (
                <p className="muted small">{t('tests.noFlows', { folder: suite.folder })}</p>
              ) : visible.length === 0 ? (
                <p className="muted small">{t('tests.noMatch')}</p>
              ) : (
                <ul className="test-flows">
                  {visible.map((flow) => {
                    const result = lastResult.get(flow.name);
                    const key = `${suite.app}/${flow.file}`;
                    const expanded = open === key;

                    return (
                      <li key={flow.file} className={result ? (result.ok ? 'passed' : 'failed') : undefined}>
                        <div className="test-flow-head">
                          <span className="test-mark" aria-label={result ? t(result.ok ? 'tests.passed' : 'tests.failed') : t('tests.notRun')}>
                            {result ? (result.ok ? '✓' : '✗') : '·'}
                          </span>
                          <span className="test-flow-name">
                            <strong>{flow.name}</strong>
                            <span className="muted small">
                              {t('tests.flowMeta', { file: flow.file, count: flow.steps.length })}
                              {result?.seconds !== undefined ? ` · ${seconds(result.seconds)}` : ''}
                            </span>
                          </span>
                          <IconButton label={t(expanded ? 'tests.hideFlow' : 'tests.showFlow')} path={Glyphs.code} onClick={() => setOpen(expanded ? null : key)} />
                          <IconButton label={t('tests.editFlow')} hint={t('tests.editFlowHint')} path={Glyphs.open} disabled={busy !== null} onClick={() => edit(suite.app, flow.file)} />
                          <IconButton label={t('tests.runOne', { flow: flow.name })} path={Glyphs.run} disabled={why !== null || running || busy !== null} onClick={() => start(suite.app, flow.file)} />
                        </div>
                        {flow.description ? <p className="muted small test-flow-about">{flow.description}</p> : null}
                        {result?.message ? <p className="test-message small">{result.message}</p> : null}
                        {expanded ? (
                          <>
                            {flow.steps.length > 0 ? (
                              <ol className="test-steps small">
                                {flow.steps.map((step, index) => (
                                  <li key={index} className="mono">
                                    {step}
                                  </li>
                                ))}
                              </ol>
                            ) : null}
                            <pre className="test-yaml">{flow.text}</pre>
                          </>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      <div className="tests-run">
        {shownRun ? (
          <>
            <div className="tests-run-head">
              <span className="tests-run-title">
                {shownRun.status === 'running' ? (
                  <span className="test-running small">
                    <FluxSpinner size={14} />
                    {t('tests.running', { device: device.name })}
                  </span>
                ) : (
                  <RunSummary job={shownRun} />
                )}
              </span>
              {runs.length > 1 ? (
                <select className="field tests-run-pick" aria-label={t('tests.pickRun')} value={shownRun.id} onChange={(event) => setChosenRun(event.target.value)}>
                  {[...runs].reverse().map((job, index) => (
                    <option key={job.id} value={job.id}>
                      {index === 0 ? t('tests.lastRunAt', { time: at(job.startedAt) }) : t('tests.runAt', { time: at(job.startedAt), what: job.run?.kind === 'test' && job.run.flow ? job.run.flow : t('tests.allFlows') })}
                    </option>
                  ))}
                </select>
              ) : null}
              <div className="segmented" role="radiogroup" aria-label={t('tests.view')}>
                {(shots.length > 0 ? (['report', 'shots', 'log'] as const) : (['report', 'log'] as const)).map((id) => (
                  <button key={id} type="button" role="radio" aria-checked={view === id} className={view === id ? 'active' : undefined} onClick={() => setView(id)}>
                    {id === 'shots' ? t('tests.views.shots', { count: shots.length }) : t(`tests.views.${id}`)}
                  </button>
                ))}
              </div>
              {shownRun.status === 'running' ? (
                <IconButton showLabel label={t('tests.stop')} path={Glyphs.stop} disabled={busy === 'stop'} onClick={stop} />
              ) : shownRun.tests ? (
                <IconButton label={t('tests.files')} hint={t('tests.filesHint')} path={Glyphs.folder} disabled={busy !== null} onClick={() => files(shownRun)} />
              ) : null}
            </div>

            <div className="tests-run-body">
              {view === 'log' ? (
                <pre className="log-lines test-log" ref={logEnd}>
                  {shownLines.length > 0 ? shownLines.join('\n') : t('tests.noLog')}
                </pre>
              ) : shownRun.status === 'running' ? (
                <p className="muted small">{t('tests.reportAfter')}</p>
              ) : view === 'shots' && shots.length > 0 ? (
                <ShotsView
                  job={shownRun}
                  shots={shots}
                  folder={suites.find((suite) => shownRun.run?.kind === 'test' && suite.app === shownRun.run.app)?.screenshots}
                  busy={busy !== null}
                  save={saveShots}
                  openFile={openFile}
                />
              ) : report === undefined ? (
                <p className="muted small">{t('tests.checking')}</p>
              ) : report === null ? (
                <p className="muted small">{t(shownRun.status === 'cancelled' ? 'tests.cancelled' : 'tests.noReport')}</p>
              ) : (
                <ReportView job={shownRun} report={report} openFile={openFile} />
              )}
            </div>
          </>
        ) : (
          <p className="muted small">{t('tests.noRuns')}</p>
        )}
        <Outcome error={error} status={status} />
      </div>
    </div>
  );
}

/** A finished run in one line: how many flows passed, when. */
function RunSummary({ job }: { readonly job: Job }) {
  if (!job.tests) {
    return <span className="muted small">{t(job.status === 'cancelled' ? 'tests.cancelled' : 'tests.noReport')}</span>;
  }

  const passed = job.tests.cases.filter((found) => found.ok).length;
  const count = job.tests.cases.length;

  return <span className={passed === count ? 'ok small' : 'problem small'}>{t('tests.summary', { passed, count, time: at(job.startedAt) })}</span>;
}

/**
 * Maestro's report, laid out (maestro.ts `readRunReport`): the run's device and time, then
 * each flow, a failed one open, with its steps, their results and times. A failed step shows
 * Maestro's error and its longer explanation, and the screenshot taken then; each flow links
 * Maestro's log and the device's.
 */
function ReportView({ job, report, openFile }: { readonly job: Job; readonly report: RunReport; readonly openFile: (job: Job, path: string) => void }) {
  const passed = report.flows.filter((flow) => flow.ok).length;

  return (
    <div className="test-report">
      <p className="muted small">
        {t('tests.reportHead', { passed, count: report.flows.length, device: report.device ?? '?' })}
        {report.seconds !== undefined ? ` · ${seconds(report.seconds)}` : ''}
      </p>
      {report.flows.map((flow) => (
        <FlowView key={flow.name} job={job} flow={flow} openFile={openFile} />
      ))}
    </div>
  );
}

function FlowView({ job, flow, openFile }: { readonly job: Job; readonly flow: FlowReport; readonly openFile: (job: Job, path: string) => void }) {
  return (
    <details className={flow.ok ? 'test-report-flow passed' : 'test-report-flow failed'} open={!flow.ok}>
      <summary>
        <span className="test-mark">{flow.ok ? '✓' : '✗'}</span>
        <strong>{flow.name}</strong>
        {flow.seconds !== undefined ? <span className="muted small">{seconds(flow.seconds)}</span> : null}
      </summary>
      {flow.steps.length === 0 ? (
        <p className="muted small">{flow.message ?? t('tests.noSteps')}</p>
      ) : (
        <ol className="test-report-steps">
          {flow.steps.map((step, index) => (
            <li key={index} className={`step-${step.status}`} style={{ paddingLeft: step.depth * 14 }}>
              <div className="test-report-step">
                <span className="test-mark">{StepMarks[step.status]}</span>
                <span className="mono">{step.label}</span>
                {step.ms !== undefined ? <span className="muted small">{step.ms < 1000 ? t('tests.ms', { ms: step.ms }) : seconds(step.ms / 1000)}</span> : null}
              </div>
              {step.error ? <p className="test-message small">{step.error}</p> : null}
              {step.detail ? <p className="muted small test-detail">{step.detail}</p> : null}
              {step.screenshot ? <Screenshot job={job} path={step.screenshot} openFile={openFile} /> : null}
            </li>
          ))}
        </ol>
      )}
      <div className="test-report-links small">
        {flow.maestroLog ? (
          <button type="button" className="link" onClick={() => openFile(job, flow.maestroLog as string)}>
            {t('tests.maestroLog')}
          </button>
        ) : null}
        {flow.deviceLog ? (
          <button type="button" className="link" onClick={() => openFile(job, flow.deviceLog as string)}>
            {t('tests.deviceLog')}
          </button>
        ) : null}
      </div>
    </details>
  );
}

/**
 * The screenshots a run's flows took, each under the name its flow gave it, and saving them
 * into the project: to the app's `screenshots:` folder when fluxon.yaml names one, or to a
 * folder chosen. Either way they go in a folder for this device, so each device's stay apart.
 */
function ShotsView({
  job,
  shots,
  folder,
  busy,
  save,
  openFile,
}: {
  readonly job: Job;
  readonly shots: readonly TakenShot[];
  readonly folder: string | undefined;
  readonly busy: boolean;
  readonly save: (job: Job, choose: boolean) => void;
  readonly openFile: (job: Job, path: string) => void;
}) {
  return (
    <div className="test-shots">
      <div className="test-shots-head">
        {folder !== undefined ? (
          <IconButton showLabel tone="primary" label={t('tests.saveShots', { folder })} hint={t('tests.saveShotsHint')} path={Glyphs.save} disabled={busy} onClick={() => save(job, false)} />
        ) : null}
        <IconButton showLabel label={t('tests.saveShotsTo')} hint={t('tests.saveShotsToHint')} path={Glyphs.folder} disabled={busy} onClick={() => save(job, true)} />
        {folder === undefined ? <span className="muted small">{t('tests.shotsNoFolder')}</span> : null}
      </div>
      <ul className="test-shot-grid">
        {shots.map((shot) => (
          <li key={shot.path}>
            <Screenshot job={job} path={shot.path} openFile={openFile} alt={shot.name} />
            <span className="mono small">{shot.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The screen as Maestro saw it at a step; a click opens it full size. */
function Screenshot({ job, path, openFile, alt }: { readonly job: Job; readonly path: string; readonly openFile: (job: Job, path: string) => void; readonly alt?: string }) {
  const [png, setPng] = useState<string | null>(null);

  useEffect(() => {
    let current = true;

    window.fluxon.builds.testImage(job.id, path).then(
      (found) => current && setPng(found),
      () => undefined,
    );

    return () => {
      current = false;
    };
  }, [job.id, path]);

  return png ? (
    <button type="button" className="test-shot" title={t('tests.openShot')} onClick={() => openFile(job, path)}>
      <img src={`data:image/png;base64,${png}`} alt={alt ?? t('tests.shotAlt')} />
    </button>
  ) : null;
}
