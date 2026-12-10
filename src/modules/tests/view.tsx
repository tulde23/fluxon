import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import testsText from '../../../locales/en-US/tests.json';
import type { FlowReport, RunReport, TakenShot, TestStep } from '../../project/maestro.ts';
import { createT } from '../../shared/i18n.ts';
import type { Device } from '../../shared/types.ts';
import { CapturesLibrary } from '../../ui/CapturesLibrary.tsx';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { onOpenModule } from '../../ui/navigate.ts';
import { RecordingPlayer } from '../../ui/RecordingPlayer.tsx';
import { reportSteps } from '../../ui/reportSteps.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { Job, JobWithLines } from '../builds/api.ts';
import { flakiness, type RunRecording, type Suite, type TestRun } from './api.ts';
import './tests.css';

const t = createT(testsText);

/** Maestro's own guide to writing flows; opens in the browser (windows.ts lets https through). */
const MaestroDocs = 'https://docs.maestro.dev/';

/** The most of a run's log the tab keeps; Builds keeps the same job too. */
const MaxLogLines = 5_000;

/** A test run's recording stays this long unless kept (engine/captures.ts `KeepDays`). */
const KeepDays = 14;

type View = 'matrix' | 'history' | 'captures';
type RecordWhen = 'off' | 'failed' | 'all';

const StepMarks: Record<TestStep['status'], string> = { passed: '✓', failed: '✗', skipped: '–', warned: '!', other: '·' };

const at = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const seconds = (value: number) => t('detail.seconds', { seconds: value.toFixed(1) });

/** Whether a device can run tests: a running Android device of this PC's, or a running simulator on the Mac. */
function testable(device: Device): boolean {
  const android = device.platform === 'android' && device.machine === 'local';
  const simulator = device.platform === 'ios' && device.machine === 'mac' && device.kind === 'simulator';

  return (android || simulator) && device.state === 'running' && device.address !== undefined;
}

/** A job's run as History keeps it, while it's still only a job (running, or not yet re-read). */
function runOfJob(job: Job, devices: readonly Device[]): TestRun | undefined {
  if (job.run?.kind !== 'test') {
    return undefined;
  }

  const serial = job.run.device;

  return {
    id: job.id,
    job: job.id,
    app: job.run.app ?? '?',
    serial,
    platform: job.run.platform === 'ios' ? 'ios' : 'android',
    deviceName: job.run.name ?? devices.find((device) => device.address === serial)?.name,
    ...(job.run.flows ? { flows: job.run.flows } : job.run.flow ? { flows: [job.run.flow] } : {}),
    ...(job.run.tags ? { tags: job.run.tags } : {}),
    from: 'window',
    status: job.status === 'running' ? 'running' : job.status === 'succeeded' ? 'succeeded' : job.status === 'cancelled' ? 'cancelled' : 'failed',
    startedAt: job.startedAt,
    cases: job.tests?.cases ?? [],
    recording: job.tests?.recording === true,
  };
}

/**
 * The Tests tab (2026-12-10): an app's Maestro flows down the side and the devices that can run
 * them across, each cell the flow's last result there; tags and a search narrow the flows, a
 * tick chooses them, and the run panel starts one run per chosen device, side by side (each a
 * job on its own `test:<serial>` workspace). Running runs show as lanes; a finished run opens
 * to its report, its recording beside its steps, its screenshots and its log. History is every
 * run kept on this PC, the terminal's too, and names the flows that are flaky.
 */
function TestsTab() {
  const [suites, setSuites] = useState<readonly Suite[] | null>(null);
  const [devices, setDevices] = useState<readonly Device[]>([]);
  const [history, setHistory] = useState<readonly TestRun[]>([]);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [lines, setLines] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [view, setView] = useState<View>('matrix');
  const [detail, setDetail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    window.fluxon.tests.suites().then(setSuites, (failed: unknown) => {
      setSuites([]);
      setError(message(failed));
    });
    window.fluxon.tests.history().then(setHistory, () => undefined);
  }, []);

  const loadDevices = useCallback(() => {
    window.fluxon.devices.list().then(
      (list) => setDevices(list.devices),
      () => undefined,
    );
  }, []);

  useEffect(() => {
    load();
    loadDevices();

    const mine = (job: Job) => job.run?.kind === 'test';

    void window.fluxon.builds.jobs().then((found) => {
      const tests = found.filter(mine) as JobWithLines[];

      setJobs(tests);
      setLines(Object.fromEntries(tests.map((job) => [job.id, job.lines])));
    });

    const offOutput = window.fluxon.builds.onOutput((batch) =>
      setLines((before) => (before[batch.jobId] !== undefined || batch.lines.length > 0 ? { ...before, [batch.jobId]: [...(before[batch.jobId] ?? []), ...batch.lines].slice(-MaxLogLines) } : before)),
    );

    return offOutput;
  }, [load, loadDevices]);

  useAppEvent('job.changed', (job) => {
    if (job.run?.kind !== 'test') {
      return;
    }

    setJobs((before) => [...before.filter((other) => other.id !== job.id), job]);

    if (job.status !== 'running') {
      window.fluxon.tests.history().then(setHistory, () => undefined);
    }
  });
  useAppEvent('devices.changed', loadDevices);

  // A focus back on the window re-reads the flows: one may have been edited in the meantime.
  useEffect(() => {
    window.addEventListener('focus', load);

    return () => window.removeEventListener('focus', load);
  }, [load]);

  // Devices' "Run this device's tests": that device chosen, the flows shown.
  const [preselect, setPreselect] = useState<string | null>(null);

  useEffect(
    () =>
      onOpenModule((request) => {
        if (request.id === 'tests') {
          setView(request.view === 'captures' ? 'captures' : 'matrix');
          setDetail(null);

          if (request.device) {
            setPreselect(request.device);
          }
        }
      }),
    [],
  );

  // Every run: those History read from disk, and the jobs not yet there (running, or just ended).
  const runs = useMemo(() => {
    const known = new Set(history.map((run) => run.job));
    const live = jobs.filter((job) => !known.has(job.id)).flatMap((job) => runOfJob(job, devices) ?? []);

    return [...live, ...history].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }, [history, jobs, devices]);

  const running = jobs.filter((job) => job.status === 'running');
  const chosenRun = runs.find((run) => run.id === detail || run.job === detail);

  const tabs = (
    <div className="segmented" role="radiogroup" aria-label={t('viewsLabel')}>
      {(['matrix', 'history', 'captures'] as const).map((id) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={view === id && !detail}
          className={view === id && !detail ? 'active' : undefined}
          onClick={() => {
            setView(id);
            setDetail(null);
          }}
        >
          {t(`views.${id}`)}
        </button>
      ))}
    </div>
  );

  return (
    <div className="tests-tab">
      <header className="tests-head">
        {tabs}
        <span className="muted small">
          {t('learn')}{' '}
          <a href={MaestroDocs} target="_blank" rel="noreferrer">
            docs.maestro.dev
          </a>
        </span>
      </header>
      {error ? <p className="problem small">{error}</p> : null}

      {running.length > 0 ? <Lanes jobs={running} lines={lines} devices={devices} onOpen={setDetail} /> : null}

      {chosenRun ? (
        <RunDetail key={chosenRun.id} run={chosenRun} lines={lines[chosenRun.job] ?? []} suites={suites ?? []} onBack={() => setDetail(null)} onChanged={load} />
      ) : view === 'history' ? (
        <HistoryView runs={runs} onOpen={setDetail} />
      ) : view === 'captures' ? (
        <CapturesLibrary />
      ) : suites === null ? null : suites.length === 0 ? (
        <section className="tests-setup">
          <p>{t('intro')}</p>
          <h3>{t('setUp')}</h3>
          <p className="small">{t('none')}</p>
          <pre className="test-yaml">{t('example')}</pre>
        </section>
      ) : (
        <Matrix suites={suites} devices={devices} runs={runs} running={running} preselect={preselect} onOpen={setDetail} />
      )}
    </div>
  );
}

/** Flows × devices, and the run panel beside them. */
function Matrix({
  suites,
  devices,
  runs,
  running,
  preselect,
  onOpen,
}: {
  readonly suites: readonly Suite[];
  readonly devices: readonly Device[];
  readonly runs: readonly TestRun[];
  readonly running: readonly Job[];
  readonly preselect: string | null;
  readonly onOpen: (id: string) => void;
}) {
  const [app, setApp] = useState(suites[0]?.app ?? '');
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [chosenDevices, setChosenDevices] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const suite = suites.find((each) => each.app === app) ?? suites[0];

  useEffect(() => {
    if (!suites.some((each) => each.app === app) && suites[0]) {
      setApp(suites[0].app);
    }
  }, [suites, app]);

  // The devices that can run this app's flows: running, of a kind Maestro reaches, with the app's platform.
  const usable = devices.filter((device) => testable(device) && suite !== undefined && (device.platform === 'ios' ? suite.ios : suite.android));

  useEffect(() => {
    if (preselect) {
      const device = devices.find((each) => each.id === preselect);

      if (device?.address) {
        setChosenDevices(new Set([device.address]));
      }
    }
  }, [preselect, devices]);

  if (!suite) {
    return null;
  }

  const allTags = [...new Set(suite.flows.flatMap((flow) => flow.tags))].sort();
  const words = query.trim().toLowerCase();
  const shown = suite.flows.filter(
    (flow) =>
      (tags.size === 0 || flow.tags.some((tag) => tags.has(tag))) &&
      (!words || [flow.name, flow.file, flow.description ?? '', ...flow.steps].some((text) => text.toLowerCase().includes(words))),
  );
  const appRuns = runs.filter((run) => run.app === suite.app);

  // A flow's newest result on a device, and whether it's flaky there over the history.
  const cell = (flowName: string, serial: string): 'passed' | 'failed' | 'flaky' | 'running' | 'notRun' => {
    if (running.some((job) => job.run?.kind === 'test' && job.run.device === serial && job.run.app === suite.app)) {
      const live = runs.find((run) => run.serial === serial && run.status === 'running');

      if (!live?.flows || live.flows.some((file) => suite.flows.find((flow) => flow.file === file)?.name === flowName)) {
        return 'running';
      }
    }

    const here = appRuns.filter((run) => run.serial === serial && run.cases.some((found) => found.name === flowName));
    const latest = here[0]?.cases.find((found) => found.name === flowName);

    if (!latest) {
      return 'notRun';
    }

    return latest.flaky || flakiness(here, flowName) === 'flaky' ? 'flaky' : latest.ok ? 'passed' : 'failed';
  };

  const toggle = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
    const next = new Set(set);

    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }

    return next;
  };

  const pickedFlows = suite.flows.filter((flow) => picked.has(flow.file));

  return (
    <div className="tests-matrix-page">
      <div className="tests-matrix-side">
        <div className="tests-filter">
          {suites.length > 1 ? (
            <select className="field" value={suite.app} aria-label={t('suite', { app: suite.app, folder: suite.folder })} onChange={(event) => setApp(event.target.value)}>
              {suites.map((each) => (
                <option key={each.app} value={each.app}>
                  {t('suite', { app: each.app, folder: each.folder })}
                </option>
              ))}
            </select>
          ) : (
            <h3>{t('suite', { app: suite.app, folder: suite.folder })}</h3>
          )}
          <input className="field" type="search" placeholder={t('search')} aria-label={t('search')} value={query} onChange={(event) => setQuery(event.target.value)} />
          {allTags.length > 0 ? (
            <div className="tests-tags" role="group" aria-label={t('tags')}>
              <span className="player-label">{t('tags')}</span>
              <button type="button" className={tags.size === 0 ? 'chip active' : 'chip'} aria-pressed={tags.size === 0} onClick={() => setTags(new Set())}>
                {t('allTags')}
              </button>
              {allTags.map((tag) => (
                <button key={tag} type="button" className={tags.has(tag) ? 'chip active' : 'chip'} aria-pressed={tags.has(tag)} data-tip={`#${tag}`} data-tip-hint={t('tagHint')} onClick={() => setTags(toggle(tags, tag))}>
                  #{tag}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {suite.flows.length === 0 ? (
          <p className="muted small">{t('noFlows', { folder: suite.folder })}</p>
        ) : shown.length === 0 ? (
          <p className="muted small">{t('noMatch')}</p>
        ) : (
          <div className="tests-matrix-scroll">
            <table className="tests-matrix">
              <thead>
                <tr>
                  <th scope="col" className="tests-flow-col">
                    <label className="player-check">
                      <input
                        type="checkbox"
                        aria-label={t('pickAll')}
                        checked={shown.every((flow) => picked.has(flow.file))}
                        onChange={(event) => setPicked(event.target.checked ? new Set([...picked, ...shown.map((flow) => flow.file)]) : new Set([...picked].filter((file) => !shown.some((flow) => flow.file === file))))}
                      />
                      {t('flowColumn')} <span className="muted small">{t('flowCount', { count: shown.length })}</span>
                    </label>
                  </th>
                  {usable.map((device) => (
                    <th key={device.id} scope="col" className="tests-device-col">
                      <label className="tests-device-head">
                        <input type="checkbox" checked={chosenDevices.has(device.address ?? '')} onChange={() => setChosenDevices(toggle(chosenDevices, device.address ?? ''))} />
                        <span className={`platform-dot ${device.platform}`} />
                        <span className="tests-device-name">{device.name}</span>
                        {device.os ? <span className="muted small">{device.os}</span> : null}
                      </label>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((flow) => {
                  const expanded = open === flow.file;

                  return (
                    <tr key={flow.file} className={picked.has(flow.file) ? 'picked' : undefined}>
                      <th scope="row" className="tests-flow-col">
                        <div className="tests-flow-head">
                          <input type="checkbox" aria-label={t('pickFlow', { flow: flow.name })} checked={picked.has(flow.file)} onChange={() => setPicked(toggle(picked, flow.file))} />
                          <span className="tests-flow-name">
                            <strong>{flow.name}</strong>
                            <span className="muted small">
                              {flow.file}
                              {flow.tags.map((tag) => (
                                <span key={tag} className="tests-tag">
                                  #{tag}
                                </span>
                              ))}
                            </span>
                          </span>
                          <IconButton label={t(expanded ? 'hideFlow' : 'showFlow')} path={Glyphs.code} onClick={() => setOpen(expanded ? null : flow.file)} />
                          <IconButton label={t('editFlow')} hint={t('editFlowHint')} path={Glyphs.open} onClick={() => void window.fluxon.devices.openFlow(suite.app, flow.file)} />
                        </div>
                        {flow.description ? <p className="muted small tests-flow-about">{flow.description}</p> : null}
                        {expanded ? <pre className="test-yaml">{flow.text}</pre> : null}
                      </th>
                      {usable.map((device) => {
                        const result = cell(flow.name, device.address ?? '');
                        const last = appRuns.find((run) => run.serial === device.address && run.cases.some((found) => found.name === flow.name));

                        return (
                          <td key={device.id} className="tests-cell">
                            <button
                              type="button"
                              className={`tests-result result-${result}`}
                              disabled={!last}
                              aria-label={t('lastOn', { flow: flow.name, device: device.name, result: t(`results.${result}`) })}
                              data-tip={t(`results.${result}`)}
                              onClick={() => last && onOpen(last.id)}
                            >
                              {result === 'running' ? <FluxSpinner size={12} /> : result === 'passed' ? '✓' : result === 'failed' ? '✗' : result === 'flaky' ? '≈' : '·'}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {usable.length === 0 ? <p className="muted small">{t('noDevices')}</p> : null}
          </div>
        )}
      </div>

      <RunPanel suite={suite} flows={pickedFlows} tags={[...tags]} shownCount={shown.length} devices={usable.filter((device) => chosenDevices.has(device.address ?? ''))} running={running} />
    </div>
  );
}

/** What a run does and on which devices, and the one button that starts them all. */
function RunPanel({
  suite,
  flows,
  tags,
  shownCount,
  devices,
  running,
}: {
  readonly suite: Suite;
  readonly flows: readonly { readonly file: string; readonly name: string }[];
  readonly tags: readonly string[];
  readonly shownCount: number;
  readonly devices: readonly Device[];
  readonly running: readonly Job[];
}) {
  const [install, setInstall] = useState(false);
  const [clear, setClear] = useState(false);
  const [retry, setRetry] = useState(true);
  const [record, setRecord] = useState<RecordWhen>('failed');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const anyAndroid = devices.some((device) => device.platform === 'android');

  const what =
    flows.length > 0 ? t('run.flows', { count: flows.length }) : tags.length > 0 ? t('run.tagged', { tags: tags.map((tag) => `#${tag}`).join(' ') }) : t('run.flowsAll', { count: suite.flows.length });

  const start = async () => {
    setNote(null);
    const notes: string[] = [];

    try {
      for (const device of devices) {
        if (!device.address) {
          continue;
        }

        if (install) {
          setBusy(t('run.installing', { device: device.name }));

          const builds = await window.fluxon.devices.builds(device.id);
          const newest = [...builds].sort((a, b) => b.modified.localeCompare(a.modified))[0];

          if (newest) {
            await window.fluxon.devices.install(device.id, newest.id);
          } else {
            notes.push(t('run.noBuild', { device: device.name }));
          }
        }

        setBusy(t('run.starting'));
        await window.fluxon.builds.startProject({
          kind: 'test',
          app: suite.app,
          device: device.address,
          name: device.name,
          ...(device.platform === 'ios' ? { platform: 'ios' as const } : {}),
          ...(flows.length > 0 ? { flows: flows.map((flow) => flow.file) } : tags.length > 0 ? { tags } : {}),
          ...(retry ? { retry: true } : {}),
          ...(clear && device.platform === 'android' ? { clearState: true } : {}),
          ...(record !== 'off' ? { record } : {}),
        });
      }

      setNote({ text: [t('run.started', { count: devices.length }), ...notes].join(' ') });
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    } finally {
      setBusy(null);
    }
  };

  const stopAll = async () => {
    for (const job of running) {
      await window.fluxon.builds.cancel(job.id).catch(() => undefined);
    }
  };

  return (
    <aside className="tests-run-panel" aria-label={t('run.title')}>
      <h3>{t('run.title')}</h3>
      <p className="tests-run-what">{what}</p>
      <div>
        <span className="player-label">{t('run.devices')}</span>
        {devices.length === 0 ? (
          <p className="muted small">{t('run.noDevice')}</p>
        ) : (
          <ul className="tests-run-devices">
            {devices.map((device) => (
              <li key={device.id}>
                <span className={`platform-dot ${device.platform}`} />
                {device.name}
              </li>
            ))}
          </ul>
        )}
      </div>
      <label className="player-check" data-tip={t('run.install')} data-tip-hint={t('run.installHint')}>
        <input type="checkbox" checked={install} onChange={(event) => setInstall(event.target.checked)} />
        {t('run.install')}
      </label>
      <label className="player-check" data-tip={t('run.clear')} data-tip-hint={t('run.clearHint')}>
        <input type="checkbox" checked={clear} disabled={!anyAndroid && devices.length > 0} onChange={(event) => setClear(event.target.checked)} />
        {t('run.clear')}
      </label>
      <label className="player-check" data-tip={t('run.retry')} data-tip-hint={t('run.retryHint')}>
        <input type="checkbox" checked={retry} onChange={(event) => setRetry(event.target.checked)} />
        {t('run.retry')}
      </label>
      <div>
        <span className="player-label" data-tip={t('run.video')} data-tip-hint={t('run.videoHint', { days: KeepDays })}>
          {t('run.video')}
        </span>
        <div className="segmented" role="radiogroup" aria-label={t('run.video')}>
          {(['off', 'failed', 'all'] as const).map((each) => (
            <button key={each} type="button" role="radio" aria-checked={record === each} className={record === each ? 'active' : undefined} onClick={() => setRecord(each)}>
              {t(`run.videos.${each}`)}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">{t('run.biometricsHint')}</p>
      <IconButton
        showLabel
        tone="primary"
        label={busy ?? t('run.start', { count: devices.length })}
        path={Glyphs.run}
        spinning={busy !== null}
        disabled={busy !== null || devices.length === 0 || (shownCount === 0 && flows.length === 0)}
        onClick={() => void start()}
      />
      {running.length > 0 ? <IconButton showLabel label={t('run.stopAll')} path={Glyphs.stopAll} onClick={() => void stopAll()} /> : null}
      {note ? <p className={note.problem ? 'problem small' : 'small'}>{note.text}</p> : null}
      <p className="muted small">{t('run.where')}</p>
    </aside>
  );
}

/** The runs going now, a lane per device, each with its newest line. */
function Lanes({ jobs, lines, devices, onOpen }: { readonly jobs: readonly Job[]; readonly lines: Readonly<Record<string, readonly string[]>>; readonly devices: readonly Device[]; readonly onOpen: (id: string) => void }) {
  return (
    <section className="tests-lanes" aria-label={t('running.title')}>
      {jobs.map((job) => {
        const serial = job.run?.kind === 'test' ? job.run.device : '';
        const name = (job.run?.kind === 'test' ? job.run.name : undefined) ?? devices.find((device) => device.address === serial)?.name ?? serial;
        const last = (lines[job.id] ?? []).filter((line) => line.trim()).at(-1);

        return (
          <div key={job.id} className="tests-lane">
            <FluxSpinner size={14} />
            <strong>{t('running.on', { device: name })}</strong>
            <span className="mono small tests-lane-line">{last ?? ''}</span>
            <IconButton label={t('running.log')} path={Glyphs.lines} onClick={() => onOpen(job.id)} />
            <IconButton label={t('running.stop')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(job.id)} />
          </div>
        );
      })}
    </section>
  );
}

function summary(run: TestRun): { text: string; tone: string } {
  if (run.status === 'running') {
    return { text: t('history.running'), tone: 'muted' };
  }

  if (run.cases.length === 0) {
    return { text: t(run.status === 'cancelled' ? 'history.cancelled' : 'history.noReport'), tone: 'muted' };
  }

  const passed = run.cases.filter((found) => found.ok).length;

  return { text: t('history.passed', { passed, count: run.cases.length }), tone: passed === run.cases.length ? 'ok' : 'problem' };
}

/** Every run, newest first, and the flows that have been flaky over them. */
function HistoryView({ runs, onOpen }: { readonly runs: readonly TestRun[]; readonly onOpen: (id: string) => void }) {
  const flaky = useMemo(() => {
    const names = [...new Set(runs.flatMap((run) => run.cases.map((found) => found.name)))];

    return names
      .filter((name) => flakiness(runs, name) === 'flaky')
      .map((name) => {
        const results = runs.flatMap((run) => run.cases.filter((found) => found.name === name));

        return { name, passed: results.filter((found) => found.ok).length, count: results.length };
      });
  }, [runs]);

  return (
    <div className="tests-history">
      <div>
        <p className="muted small">{t('history.intro')}</p>
        {runs.length === 0 ? (
          <p className="muted small">{t('history.empty')}</p>
        ) : (
          <table className="tests-history-table">
            <thead>
              <tr>
                <th scope="col">{t('history.when')}</th>
                <th scope="col">{t('history.device')}</th>
                <th scope="col">{t('history.what')}</th>
                <th scope="col">{t('history.result')}</th>
                <th scope="col">{t('history.commit')}</th>
                <th scope="col">{t('history.from')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const result = summary(run);

                return (
                  <tr key={run.id} className="clickable" onClick={() => onOpen(run.id)}>
                    <td>
                      <button type="button" className="link" onClick={() => onOpen(run.id)}>
                        {at(run.startedAt)}
                      </button>
                    </td>
                    <td>
                      <span className={`platform-dot ${run.platform}`} /> {run.deviceName ?? run.serial}
                    </td>
                    <td className="small">{run.flows?.join(', ') ?? (run.tags ? run.tags.map((tag) => `#${tag}`).join(' ') : t('history.allFlows', { app: run.app }))}</td>
                    <td className={`${result.tone} small`}>
                      {result.text}
                      {run.recording ? <span className="chip">{t('history.video')}</span> : null}
                    </td>
                    <td className="mono small">{run.commit ?? ''}</td>
                    <td className="muted small">{run.from === 'cli' ? t('history.fromCli') : t('history.fromWindow')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <aside className="tests-flaky">
        <h3 data-tip={t('flaky')} data-tip-hint={t('flakyHint')}>
          {t('history.flakyTitle')}
        </h3>
        {flaky.length === 0 ? (
          <p className="muted small">{t('history.flakyNone')}</p>
        ) : (
          <ul>
            {flaky.map((each) => (
              <li key={each.name} className="small">
                <span className="tests-result result-flaky">≈</span> {t('history.flakyRow', { flow: each.name, passed: each.passed, count: each.count })}
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

type DetailView = 'report' | 'recording' | 'shots' | 'log';

/** One run: its report, its recording beside its steps, its screenshots, its log. */
function RunDetail({
  run,
  lines,
  suites,
  onBack,
  onChanged,
}: {
  readonly run: TestRun;
  readonly lines: readonly string[];
  readonly suites: readonly Suite[];
  readonly onBack: () => void;
  readonly onChanged: () => void;
}) {
  const finished = run.status !== 'running';
  const onDisk = run.id !== run.job || finished;
  const [report, setReport] = useState<RunReport | null | undefined>(undefined);
  const [recording, setRecording] = useState<RunRecording | null>(null);
  const [view, setView] = useState<DetailView>(finished ? 'report' : 'log');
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

          // A failed run with a recording opens on it: that's what it was kept for.
          if (found && run.cases.some((each) => !each.ok)) {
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
  const views: DetailView[] = ['report', ...(recording ? (['recording'] as const) : []), ...(shots.length > 0 ? (['shots'] as const) : []), 'log'];
  const result = summary(run);
  const shotsFolder = suites.find((suite) => suite.app === run.app)?.screenshots;
  const openFile = (path: string) => folder && void act(() => window.fluxon.tests.openFile(folder, path));

  return (
    <section className="tests-detail">
      <div className="tests-detail-head">
        <IconButton label={t('detail.back')} path={Glyphs.back} onClick={onBack} />
        <span className={`platform-dot ${run.platform}`} />
        <strong>{run.deviceName ?? run.serial}</strong>
        <span className="muted small">{at(run.startedAt)}</span>
        <span className={`${result.tone} small`}>{result.text}</span>
        {run.commit ? <span className="mono small muted">{run.commit}</span> : null}
        <span className="spacer" />
        <div className="segmented" role="radiogroup" aria-label={t('viewsLabel')}>
          {views.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={view === id} className={view === id ? 'active' : undefined} onClick={() => setView(id)}>
              {id === 'shots' ? t('detail.views.shots', { count: shots.length }) : t(`detail.views.${id}`)}
            </button>
          ))}
        </div>
        {run.status === 'running' ? (
          <IconButton showLabel label={t('running.stop')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(run.job)} />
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
            steps={reportSteps(report)}
            name={run.flows?.length === 1 ? run.flows[0]!.replace(/\.ya?ml$/i, '') : `${run.app}-tests`}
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
function Screenshot({ folder, path, openFile, alt }: { readonly folder: string; readonly path: string; readonly openFile: (path: string) => void; readonly alt?: string }) {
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

const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3" />
    <path d="M7.5 14h9" />
  </svg>
);

export const testsView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: TestsTab,
};
