import { useCallback, useEffect, useMemo, useState } from 'react';

import type { Device } from '../../shared/types.ts';
import { CapturesLibrary } from '../../ui/CapturesLibrary.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { onOpenModule } from '../../ui/navigate.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { Job, JobWithLines } from '../builds/api.ts';
import type { Suite, TestRun } from './api.ts';
import { FlowsPage, type Preparing } from './FlowsPage.tsx';
import { HistoryPage } from './HistoryPage.tsx';
import { batchesOf } from './model.ts';
import { type DetailView, RunDetail } from './RunDetail.tsx';
import { RunView } from './RunView.tsx';
import { MaxLogLines, runOfJob, t } from './shared.ts';
import './tests.css';

/** Maestro's own guide to writing flows; opens in the browser (windows.ts lets https through). */
const MaestroDocs = 'https://docs.maestro.dev/';

/**
 * Where the tab is: the flows, History, Captures, a run across devices, or one device's report.
 * Every page but the flows remembers the one it was opened from (2026-12-11), so Back goes there
 * and says so: Back went to the flows from everywhere, which lost the reader's place.
 */
type Page =
  | { readonly kind: 'flows' }
  | { readonly kind: 'history'; readonly back: Page }
  | { readonly kind: 'captures'; readonly back: Page }
  | { readonly kind: 'batch'; readonly id: string; readonly back: Page }
  | { readonly kind: 'report'; readonly id: string; readonly view?: DetailView; readonly back: Page };

/** A page to open, before it knows what's under it. */
type Opened =
  | { readonly kind: 'history' }
  | { readonly kind: 'captures' }
  | { readonly kind: 'batch'; readonly id: string }
  | { readonly kind: 'report'; readonly id: string; readonly view?: DetailView };

/** What Back says: the page it goes to. */
const backWords = (to: Page): string =>
  to.kind === 'flows' ? t('nav.flows') : to.kind === 'history' ? t('nav.history') : to.kind === 'captures' ? t('nav.captures') : to.kind === 'batch' ? t('nav.run') : t('nav.report');

/**
 * The Tests tab (2026-12-10, laid out as artboards 1 to 4): an app's Maestro flows by the
 * devices that can run them, with a Run panel that starts one run per ticked device side by
 * side (each a job on its own `test:<serial>` workspace, all carrying one `batch`); the Run
 * view of those lanes and the failure picked in them; History, which names flaky flows; and
 * each device's own report, recording and screenshots behind it.
 */
function TestsTab() {
  const [suites, setSuites] = useState<readonly Suite[] | null>(null);
  const [devices, setDevices] = useState<readonly Device[]>([]);
  const [history, setHistory] = useState<readonly TestRun[]>([]);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [lines, setLines] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [page, setPage] = useState<Page>({ kind: 'flows' });
  const [app, setApp] = useState('');
  const [preparing, setPreparing] = useState<readonly Preparing[]>([]);
  const [preselect, setPreselect] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    window.fluxon.tests.suites().then(
      (found) => {
        setSuites(found);
        setError(null);
      },
      (failed: unknown) => {
        setSuites([]);
        setError(message(failed));
      },
    );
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

    void window.fluxon.builds.jobs().then((found) => {
      const tests = found.filter((job) => job.run?.kind === 'test') as JobWithLines[];

      setJobs(tests);
      setLines(Object.fromEntries(tests.map((job) => [job.id, job.lines.slice(-MaxLogLines)])));
    });

    return window.fluxon.builds.onOutput((batch) =>
      setLines((before) => (before[batch.jobId] !== undefined || batch.lines.length > 0 ? { ...before, [batch.jobId]: [...(before[batch.jobId] ?? []), ...batch.lines].slice(-MaxLogLines) } : before)),
    );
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
  // A flow saved from the viewer, or a new one: its name, tags and description are read again.
  useAppEvent('flows.changed', load);

  // The device list as Devices keeps it: every 10 s, so a booted emulator becomes a column.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) {
        loadDevices();
      }
    }, 10_000);

    return () => clearInterval(timer);
  }, [loadDevices]);

  // A focus back on the window re-reads the flows: one may have been edited in the meantime.
  useEffect(() => {
    window.addEventListener('focus', load);

    return () => window.removeEventListener('focus', load);
  }, [load]);

  // Devices' "Run this device's tests": that device ticked, the flows shown. Or the library.
  useEffect(
    () =>
      onOpenModule((request) => {
        if (request.id === 'tests') {
          // Arriving from another tab, Back goes to the flows.
          const flows: Page = { kind: 'flows' };

          setPage(request.view === 'captures' ? { kind: 'captures', back: flows } : request.view === 'history' ? { kind: 'history', back: flows } : flows);

          if (request.device) {
            setPreselect(request.device);
          }
        }
      }),
    [],
  );

  useEffect(() => {
    if (suites && suites.length > 0 && !suites.some((suite) => suite.app === app)) {
      setApp(suites[0]!.app);
    }
  }, [suites, app]);

  // Every run: those History read from disk, and the jobs not yet there (running, or just ended).
  const runs = useMemo(() => {
    const known = new Set(history.map((run) => run.job));
    const live = jobs.filter((job) => !known.has(job.id)).flatMap((job) => runOfJob(job, devices) ?? []);

    return [...live, ...history].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }, [history, jobs, devices]);

  const batches = useMemo(() => batchesOf(runs), [runs]);
  const running = jobs.filter((job) => job.status === 'running');
  const suite = suites?.find((each) => each.app === app);

  // A job that started for a device ends its preparing lane; Run view then shows the job.
  useEffect(() => {
    setPreparing((before) => {
      const next = before.filter((each) => each.problem || !runs.some((run) => run.batch === each.batch && devices.find((device) => device.id === each.deviceId)?.name === run.deviceName));

      return next.length === before.length ? before : next;
    });
  }, [runs, devices]);

  // Opening a page puts the current one under it; the same page again replaces it rather than
  // stacking a copy (a report's other view, the same run's batch).
  const open = (next: Opened) => setPage({ ...next, back: page.kind === next.kind ? (page as Exclude<Page, { kind: 'flows' }>).back : page } as Page);
  const goBack = () => setPage(page.kind === 'flows' ? page : page.back);
  const backLabel = page.kind === 'flows' ? '' : backWords(page.back);
  const openBatch = (id: string) => open({ kind: 'batch', id });
  const openReport = (id: string, view?: DetailView) => open({ kind: 'report', id, ...(view ? { view } : {}) });

  const body = (() => {
    switch (page.kind) {
      case 'report': {
        const run = runs.find((each) => each.id === page.id || each.job === page.id);

        return run ? (
          <RunDetail
            key={`${run.id}|${page.view ?? ''}`}
            run={run}
            lines={lines[run.job] ?? []}
            suites={suites ?? []}
            initial={page.view}
            backLabel={backLabel}
            onBack={goBack}
            onChanged={load}
            onOpenCaptures={() => open({ kind: 'captures' })}
          />
        ) : (
          <p className="muted small">{t('detail.checking')}</p>
        );
      }

      case 'batch':
        return (
          <RunView
            batch={batches.find((each) => each.id === page.id || each.runs.some((run) => run.id === page.id))}
            preparing={preparing.filter((each) => each.batch === page.id)}
            suites={suites ?? []}
            devices={devices}
            lines={lines}
            backLabel={backLabel}
            onBack={goBack}
            onReport={openReport}
            onStarted={openBatch}
          />
        );

      case 'history':
        return <HistoryPage suite={suite} runs={runs} devices={devices} backLabel={backLabel} onBack={goBack} onReport={openReport} onStarted={openBatch} onChanged={load} />;

      case 'captures':
        return <CapturesLibrary onBack={goBack} backLabel={backLabel} />;

      default:
        return suites === null ? null : suites.length === 0 ? (
          <section className="tests-setup">
            <p>{t('intro')}</p>
            <h3>{t('setUp')}</h3>
            <p className="small">{t('none')}</p>
            <pre className="test-yaml">{t('example')}</pre>
            <p className="muted small">
              {t('learn')}{' '}
              <a href={MaestroDocs} target="_blank" rel="noreferrer">
                docs.maestro.dev
              </a>
            </p>
          </section>
        ) : (
          <FlowsPage
            suites={suites}
            devices={devices}
            runs={runs}
            running={running}
            app={app}
            onApp={setApp}
            preselect={preselect}
            onReport={(id) => openReport(id)}
            onHistory={() => open({ kind: 'history' })}
            onCaptures={() => open({ kind: 'captures' })}
            onRefresh={() => {
              load();
              loadDevices();
            }}
            onStarted={openBatch}
            onPreparing={setPreparing}
          />
        );
    }
  })();

  return (
    <div className={page.kind === 'flows' ? 'tests-tab flush' : 'tests-tab'}>
      {error ? <p className="problem small">{error}</p> : null}
      {body}
    </div>
  );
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
