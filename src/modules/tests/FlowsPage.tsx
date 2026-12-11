/**
 * The Tests tab's first page (artboard 1, 2026-12-10): suites, tags and filters down the left;
 * the chosen suite's flows by the devices across, each cell the flow's newest result there with
 * its time, and its last ten; the Run panel on the right, where devices are ticked (an off one
 * boots first), a build installed, and the run's options set.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Device } from '../../shared/types.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import type { Build } from '../devices/api.ts';
import type { Job } from '../builds/api.ts';
import type { Suite, TestRun } from './api.ts';
import { FlowDetails } from './FlowDetails.tsx';
import { batchesOf, caseMark, latestOn, type Mark, trail } from './model.ts';
import { FlowViewer } from './FlowViewer.tsx';
import { clock, deviceKind, KeepDays, MarkGlyph, newBatchId, t } from './shared.ts';

type ShowFilter = 'all' | 'failed' | 'flaky' | 'notRun';
type RecordWhen = 'off' | 'failed' | 'all';

/** Whether, and how, a device can run a suite's flows: running now, off but able to boot, or not, and why. */
export type Fit = { readonly ok: true; readonly state: 'running' | 'off' } | { readonly ok: false; readonly why: string };

/** The devices the Run panel lists: this PC's Android devices and the Mac's iOS ones. */
export function listedFor(device: Device): boolean {
  return (device.platform === 'android' && device.machine === 'local') || (device.platform === 'ios' && device.machine === 'mac');
}

export function fitFor(device: Device, suite: Suite): Fit {
  const platform = device.platform === 'ios' ? 'iOS' : 'Android';

  if (device.platform === 'ios' && device.kind === 'physical') {
    return { ok: false, why: t('run.why.physicalIos') };
  }

  if (device.platform === 'ios' ? !suite.ios : !suite.android) {
    return { ok: false, why: t('run.why.noSide', { app: suite.app, platform }) };
  }

  if (device.formFactor === 'watch' && !suite.watch) {
    return { ok: false, why: t('run.why.phoneApp', { app: suite.app }) };
  }

  if (device.formFactor !== 'watch' && suite.watch) {
    return { ok: false, why: t('run.why.watchApp', { app: suite.app }) };
  }

  if (device.state === 'running' && device.address !== undefined) {
    return { ok: true, state: 'running' };
  }

  // Only what Boot could start: an emulator by its AVD, or a simulator.
  if (device.state === 'shutdown' && (device.kind === 'simulator' || (device.kind === 'emulator' && device.avd !== undefined) || device.id.startsWith('local:avd:'))) {
    return { ok: true, state: 'off' };
  }

  return { ok: false, why: device.state === 'shutdown' ? t('run.why.cantBoot') : t('run.why.notReady', { state: device.state }) };
}

/** A device being got ready for a run (booted, a build installed) before its job exists. */
export interface Preparing {
  readonly batch: string;
  readonly deviceId: string;
  readonly name: string;
  readonly note: string;
  readonly problem?: boolean;
}

const toggled = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
  const next = new Set(set);

  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }

  return next;
};

export function FlowsPage({
  suites,
  devices,
  runs,
  running,
  app,
  onApp,
  preselect,
  onReport,
  onHistory,
  onCaptures,
  onRefresh,
  onStarted,
  onPreparing,
}: {
  readonly suites: readonly Suite[];
  readonly devices: readonly Device[];
  readonly runs: readonly TestRun[];
  readonly running: readonly Job[];
  readonly app: string;
  readonly onApp: (app: string) => void;
  readonly preselect: string | null;
  readonly onReport: (runId: string) => void;
  readonly onHistory: () => void;
  readonly onCaptures: () => void;
  readonly onRefresh: () => void;
  readonly onStarted: (batch: string) => void;
  readonly onPreparing: (change: (before: readonly Preparing[]) => readonly Preparing[]) => void;
}) {
  const suite = suites.find((each) => each.app === app) ?? suites[0];
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<ReadonlySet<string>>(new Set());
  const [show, setShow] = useState<ShowFilter>('all');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  // Devices taken out of the matrix (2026-12-11): a running emulator that isn't under test.
  // Per viewer and kept, as a convenience in browser storage.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(HiddenColumnsKey) ?? '[]');

      return new Set(Array.isArray(saved) ? saved.filter((each): each is string => typeof each === 'string') : []);
    } catch {
      return new Set();
    }
  });
  const keepHidden = (next: ReadonlySet<string>) => {
    setHidden(next);

    try {
      localStorage.setItem(HiddenColumnsKey, JSON.stringify([...next]));
    } catch {
      // Only a convenience.
    }
  };
  const hideColumn = (id: string) => {
    keepHidden(new Set([...hidden, id]));

    // A column taken away is not run either.
    if (chosen.has(id)) {
      setChosen(toggled(chosen, id));
    }
  };
  const [open, setOpen] = useState<string | null>(null);
  // The flow whose YAML is open in the viewer (2026-12-11).
  const [viewing, setViewing] = useState<{ file: string; name: string } | null>(null);
  const [openAt, setOpenAt] = useState<HTMLElement | null>(null);
  const closeDetails = useCallback(() => {
    setOpen(null);
    setOpenAt(null);
  }, []);
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const [naming, setNaming] = useState(false);

  // Devices' "Run this device's tests": that device ticked.
  useEffect(() => {
    if (preselect && devices.some((device) => device.id === preselect)) {
      setChosen(new Set([preselect]));
    }
  }, [preselect, devices]);

  // A different suite starts with nothing ticked: its flows and devices differ.
  useEffect(() => {
    setPicked(new Set());
    setTags(new Set());
    setOpen(null);
  }, [suite?.app]);

  const appRuns = useMemo(() => runs.filter((run) => run.app === suite?.app), [runs, suite?.app]);

  if (!suite) {
    return null;
  }

  const listed = devices.filter(listedFor).map((device) => ({ device, fit: fitFor(device, suite) }));
  const tickable = listed.filter((each) => each.fit.ok);
  const ticked = tickable.filter((each) => chosen.has(each.device.id)).map((each) => each.device);

  // The columns: every usable device that's running, and any ticked to boot.
  // A hidden one comes back when it is ticked in the Run panel.
  const columns = tickable
    .filter((each) => (each.fit.ok && each.fit.state === 'running' && !hidden.has(each.device.id)) || chosen.has(each.device.id))
    .map((each) => each.device);
  const hiddenHere = tickable.filter((each) => each.fit.ok && each.fit.state === 'running' && hidden.has(each.device.id) && !chosen.has(each.device.id)).map((each) => each.device);

  const liveOn = (serial: string | undefined) => running.find((job) => job.run?.kind === 'test' && job.run.device === serial && job.run.app === suite.app);

  const markOn = (flowName: string, flowFile: string, device: Device): { mark: Mark; seconds?: number; runId?: string } => {
    const live = liveOn(device.address);

    if (live && live.run?.kind === 'test' && (!live.run.flows || live.run.flows.includes(flowFile))) {
      return { mark: 'running' };
    }

    const latest = device.address ? latestOn(appRuns, flowName, device.address) : undefined;

    return latest ? { mark: caseMark(latest.found), ...(latest.found.seconds !== undefined ? { seconds: latest.found.seconds } : {}), runId: latest.run.id } : { mark: 'notRun' };
  };

  const allTags = [...new Set(suite.flows.flatMap((flow) => flow.tags))].sort();
  const words = query.trim().toLowerCase();
  const shown = suite.flows.filter((flow) => {
    if (tags.size > 0 && !flow.tags.some((tag) => tags.has(tag))) {
      return false;
    }

    if (words && ![flow.name, flow.file, flow.description ?? '', ...flow.tags, ...flow.steps].some((text) => text.toLowerCase().includes(words))) {
      return false;
    }

    if (show === 'all') {
      return true;
    }

    const marks = columns.map((device) => markOn(flow.name, flow.file, device).mark);

    return show === 'notRun' ? marks.every((mark) => mark === 'notRun') : marks.includes(show);
  });

  // What a run runs: the ticked flows; else, when a search or Show narrows the list, the shown ones; else by tag; else all.
  const pickedFlows = suite.flows.filter((flow) => picked.has(flow.file));
  const narrowed = words !== '' || show !== 'all';
  const target =
    pickedFlows.length > 0
      ? { flows: pickedFlows.map((flow) => flow.file), count: pickedFlows.length, what: t('run.flows', { count: pickedFlows.length }) }
      : narrowed
        ? { flows: shown.map((flow) => flow.file), count: shown.length, what: t('run.flowsShown', { count: shown.length }) }
        : tags.size > 0
          ? { tags: [...tags], count: shown.length, what: t('run.tagged', { tags: [...tags].map((tag) => `#${tag}`).join(' ') }) }
          : { count: suite.flows.length, what: t('run.flowsAll', { count: suite.flows.length }) };

  const lastBatch = batchesOf(appRuns)[0];
  const summary = [
    ...(tags.size > 0 ? [t('head.tagged', { tags: [...tags].join(', ') })] : []),
    t('head.shown', { count: shown.length }),
    lastBatch ? t('head.lastRun', { when: clock(lastBatch.startedAt), count: lastBatch.runs.length }) : t('head.neverRun'),
  ].join(' · ');



  return (
    <div className="tests-page">
      {viewing && suite ? <FlowViewer app={suite.app} file={viewing.file} name={viewing.name} onClose={() => setViewing(null)} /> : null}
      <aside className="tests-side" aria-label={t('side.label')}>
        <label className="tests-side-field">
          <span className="tests-label">{t('side.find')}</span>
          <input className="field" type="search" placeholder={t('side.findPlaceholder')} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>

        <div className="tests-side-group">
          <span className="tests-label">{t('side.suites')}</span>
          {suites.map((each) => (
            <button key={each.app} type="button" className={each.app === suite.app ? 'tests-suite active' : 'tests-suite'} aria-current={each.app === suite.app ? 'true' : undefined} onClick={() => onApp(each.app)}>
              <span>
                {each.app} <span className="muted">{each.folder}</span>
              </span>
              <span className="muted">{each.flows.length}</span>
            </button>
          ))}
        </div>

        {allTags.length > 0 ? (
          <div className="tests-side-group">
            <span className="tests-label">{t('side.tags')}</span>
            <div className="tests-chips">
              {allTags.map((tag) => (
                <button key={tag} type="button" className={tags.has(tag) ? 'tests-chip active' : 'tests-chip'} aria-pressed={tags.has(tag)} data-tip={`#${tag}`} data-tip-hint={t('side.tagHint')} onClick={() => setTags(toggled(tags, tag))}>
                  {tag}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="tests-side-group">
          <span className="tests-label" data-tip={t('side.show')} data-tip-hint={t('side.showHint')}>
            {t('side.show')}
          </span>
          <div className="tests-segmented" role="radiogroup" aria-label={t('side.show')}>
            {(['all', 'failed', 'flaky', 'notRun'] as const).map((each) => (
              <button key={each} type="button" role="radio" aria-checked={show === each} className={show === each ? 'active' : undefined} onClick={() => setShow(each)}>
                {t(`side.shows.${each}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="tests-side-foot">
          <button type="button" className="tests-new-flow" data-tip={t('side.newFlow')} data-tip-hint={t('side.newFlowHint')} onClick={() => setNaming(true)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d={Glyphs.plus} />
            </svg>
            {t('side.newFlow')}
          </button>
          {note ? <p className={note.problem ? 'problem small' : 'muted small'}>{note.text}</p> : null}
        </div>
      </aside>

      <main className="tests-main">
        <div className="tests-main-head">
          <h1>{t('head.title', { app: suite.app, count: suite.flows.length })}</h1>
          <span className="muted small">{summary}</span>
          <span className="spacer" />
          <IconButton showLabel label={t('head.history')} hint={t('head.historyHint')} path={Glyphs.lines} onClick={onHistory} />
          <IconButton showLabel label={t('head.captures')} hint={t('head.capturesHint')} path={Glyphs.camera} onClick={onCaptures} />
          <IconButton label={t('head.refresh')} hint={t('head.refreshHint')} path={Glyphs.refresh} onClick={onRefresh} />
        </div>

        {suite.flows.length === 0 ? (
          <p className="muted small">{t('table.noFlows', { folder: suite.folder })}</p>
        ) : (
          <div className="tests-table-wrap">
            <table className="tests-table">
              <thead>
                <tr>
                  <th scope="col" className="tests-check-col">
                    <input
                      type="checkbox"
                      aria-label={t('table.pickAll')}
                      checked={shown.length > 0 && shown.every((flow) => picked.has(flow.file))}
                      onChange={(event) =>
                        setPicked(event.target.checked ? new Set([...picked, ...shown.map((flow) => flow.file)]) : new Set([...picked].filter((file) => !shown.some((flow) => flow.file === file))))
                      }
                    />
                  </th>
                  <th scope="col">{t('table.flow')}</th>
                  {columns.map((device) => {
                    const kind = deviceKind(device);

                    return (
                      <th key={device.id} scope="col" className="tests-device-col">
                        <div className="tests-device-head">
                          <span className="tests-device-name">{device.name}</span>
                          <button
                            type="button"
                            className="tests-device-hide"
                            aria-label={t('table.hideDevice', { device: device.name })}
                            data-tip={t('table.hideDevice', { device: device.name })}
                            data-tip-hint={t('table.hideDeviceHint')}
                            onClick={() => hideColumn(device.id)}
                          >
                            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                              <path d={Glyphs.close} />
                            </svg>
                          </button>
                        </div>
                        <span className={`tests-kind ${kind.tone}`}>{kind.word}</span>
                      </th>
                    );
                  })}
                  <th scope="col">{t('table.last10')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((flow) => {
                  const expanded = open === flow.file;
                  const bars = trail(appRuns, flow.name);

                  return (
                    <tr key={flow.file} className={picked.has(flow.file) ? 'picked' : undefined}>
                      <td className="tests-check-col">
                        <input type="checkbox" aria-label={t('table.pickFlow', { flow: flow.name })} checked={picked.has(flow.file)} onChange={() => setPicked(toggled(picked, flow.file))} />
                      </td>
                      <td className="tests-flow-cell">
                        <div className="tests-flow-line">
                          <button
                            type="button"
                            className="tests-flow-name"
                            aria-haspopup="dialog"
                            aria-expanded={expanded}
                            data-tip={t(expanded ? 'table.hideFlow' : 'table.showFlow')}
                            onClick={(event) => {
                              setOpen(expanded ? null : flow.file);
                              setOpenAt(expanded ? null : event.currentTarget);
                            }}
                          >
                            {flow.name}
                          </button>
                          <IconButton label={t('viewer.view')} hint={t('viewer.viewHint')} path={Glyphs.lines} onClick={() => setViewing({ file: flow.file, name: flow.name })} />
                        </div>
                        {flow.tags.length > 0 ? (
                          <div className="tests-flow-tags">
                            {flow.tags.map((tag) => (
                              <span key={tag} className="tests-tag">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="muted small tests-flow-what">{flow.description ?? flow.file}</div>
                        {expanded && openAt ? (
                          <FlowDetails
                            flow={flow}
                            anchor={openAt}
                            onEdit={() => void window.fluxon.devices.openFlow(suite.app, flow.file)}
                            onView={() => {
                              closeDetails();
                              setViewing({ file: flow.file, name: flow.name });
                            }}
                            onClose={closeDetails}
                          />
                        ) : null}
                      </td>
                      {columns.map((device) => {
                        const cell = markOn(flow.name, flow.file, device);

                        return (
                          <td key={device.id}>
                            <button
                              type="button"
                              className={`tests-cell mark-${cell.mark}`}
                              disabled={!cell.runId}
                              aria-label={t('table.cell', { flow: flow.name, device: device.name, result: t(`results.${cell.mark}`) })}
                              data-tip={t(`results.${cell.mark}`)}
                              onClick={() => cell.runId && onReport(cell.runId)}
                            >
                              {cell.mark === 'running' ? <FluxSpinner size={12} /> : <span className="tests-cell-mark">{MarkGlyph[cell.mark]}</span>}
                              {cell.seconds !== undefined ? <span className="muted">{Math.round(cell.seconds)}s</span> : null}
                            </button>
                          </td>
                        );
                      })}
                      <td>
                        <Trail marks={bars} label={trailLabel(flow.name, bars)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shown.length === 0 ? <p className="muted small tests-table-note">{t('table.noMatch')}</p> : null}
            {columns.length === 0 ? <p className="muted small tests-table-note">{t('table.noDevices')}</p> : null}
            {hiddenHere.length > 0 ? (
              <div className="tests-hidden-columns">
                <span className="muted small">{t('table.hiddenDevices', { count: hiddenHere.length })}</span>
                {hiddenHere.map((device) => (
                  <button key={device.id} type="button" className="tests-chip" data-tip={t('table.showDevice', { device: device.name })} onClick={() => keepHidden(toggled(hidden, device.id))}>
                    + {device.name}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
        <p className="muted small">{t('table.legend')}</p>
      </main>

      <RunPanel
        suite={suite}
        listed={listed}
        chosen={chosen}
        onChoose={(id) => setChosen(toggled(chosen, id))}
        ticked={ticked}
        target={target}
        running={running}
        onStarted={onStarted}
        onPreparing={onPreparing}
      />

      {naming ? (
        <NewFlowDialog
          suite={suite}
          onClose={(made) => {
            setNaming(false);

            if (made) {
              setNote({ text: t('newFlow.made', { file: made }) });
              onRefresh();
            }
          }}
        />
      ) : null}
    </div>
  );
}

export function trailLabel(flow: string, marks: readonly Mark[]): string {
  return t('table.last10Label', {
    count: marks.length,
    flow,
    passed: marks.filter((mark) => mark === 'passed').length,
    failed: marks.filter((mark) => mark === 'failed').length,
    flaky: marks.filter((mark) => mark === 'flaky').length,
  });
}

/** A flow's last runs as bars, oldest first. */
export function Trail({ marks, label, large }: { readonly marks: readonly Mark[]; readonly label: string; readonly large?: boolean }) {
  return marks.length === 0 ? (
    <span className="muted">–</span>
  ) : (
    <span className={large ? 'tests-trail large' : 'tests-trail'} role="img" aria-label={label} data-tip={label}>
      {marks.map((mark, index) => (
        <span key={index} className={`mark-${mark}`} />
      ))}
    </span>
  );
}

/** The Run panel: which devices, what happens before, what's captured, and Run. */
function RunPanel({
  suite,
  listed,
  chosen,
  onChoose,
  ticked,
  target,
  running,
  onStarted,
  onPreparing,
}: {
  readonly suite: Suite;
  readonly listed: readonly { readonly device: Device; readonly fit: Fit }[];
  readonly chosen: ReadonlySet<string>;
  readonly onChoose: (id: string) => void;
  readonly ticked: readonly Device[];
  readonly target: { readonly flows?: readonly string[]; readonly tags?: readonly string[]; readonly count: number; readonly what: string };
  readonly running: readonly Job[];
  readonly onStarted: (batch: string) => void;
  readonly onPreparing: (change: (before: readonly Preparing[]) => readonly Preparing[]) => void;
}) {
  const [build, setBuild] = useState('');
  const [builds, setBuilds] = useState<Readonly<Record<string, readonly Build[]>>>({});
  const [clear, setClear] = useState(false);
  const [biometrics, setBiometrics] = useState(suite.biometrics);
  const [retry, setRetry] = useState(false);
  const [record, setRecord] = useState<RecordWhen>('failed');
  const [stepShots, setStepShots] = useState(false);
  const [busy, setBusy] = useState(false);

  // Folded until asked for (2026-12-11, the panel was overwhelming): devices that are off,
  // devices that can't run these flows, and the options, which say what's set when closed.
  const [showOff, setShowOff] = useState(false);
  const [showUnusable, setShowUnusable] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(() => {
    try {
      return localStorage.getItem(OptionsOpenKey) === 'true';
    } catch {
      return false;
    }
  });
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const asked = useRef(new Set<string>());

  useEffect(() => setBiometrics(suite.biometrics), [suite.app, suite.biometrics]);

  // Each ticked device's builds, once: what Build to install offers.
  useEffect(() => {
    for (const device of ticked) {
      if (asked.current.has(device.id)) {
        continue;
      }

      asked.current.add(device.id);
      window.fluxon.devices.builds(device.id).then(
        (found) => setBuilds((before) => ({ ...before, [device.id]: found })),
        () => setBuilds((before) => ({ ...before, [device.id]: [] })),
      );
    }
  }, [ticked]);

  // The builds that fit at least one ticked device, newest first, each with the devices it fits.
  const offered = useMemo(() => {
    const byId = new Map<string, { build: Build; fits: string[] }>();

    for (const device of ticked) {
      for (const each of builds[device.id] ?? []) {
        const entry = byId.get(each.id) ?? { build: each, fits: [] };

        entry.fits.push(device.name);
        byId.set(each.id, entry);
      }
    }

    return [...byId.values()].sort((a, b) => b.build.modified.localeCompare(a.build.modified));
  }, [ticked, builds]);

  useEffect(() => {
    if (build && !offered.some((each) => each.build.id === build)) {
      setBuild('');
    }
  }, [offered, build]);

  const anyIos = ticked.some((device) => device.platform === 'ios');
  const anyAndroid = ticked.some((device) => device.platform === 'android');
  const runs = target.count * ticked.length;
  const looking = ticked.some((device) => builds[device.id] === undefined);

  const start = async () => {
    const batch = newBatchId();
    const prepare = (device: Device, text: string, problem?: boolean) =>
      onPreparing((before) => [...before.filter((each) => !(each.batch === batch && each.deviceId === device.id)), { batch, deviceId: device.id, name: device.name, note: text, ...(problem ? { problem } : {}) }]);
    const done = (device: Device) => onPreparing((before) => before.filter((each) => !(each.batch === batch && each.deviceId === device.id)));

    setBusy(true);
    setNote(null);

    for (const device of ticked) {
      prepare(device, t('runView.preparing'));
    }

    onStarted(batch);

    const one = async (device: Device) => {
      try {
        let id = device.id;
        let address = device.address;

        if (device.state !== 'running' || !address) {
          prepare(device, t('run.booting2', { device: device.name }));

          const booted = await window.fluxon.devices.boot(device.id);

          address = booted.address;
          id = device.platform === 'android' ? `local:serial:${address}` : device.id;
        }

        if (build) {
          if ((builds[device.id] ?? []).some((each) => each.id === build)) {
            prepare(device, t('run.installing', { device: device.name }));
            await window.fluxon.devices.install(id, build);
          } else {
            setNote({ text: t('run.noBuildFor', { device: device.name }) });
          }
        }

        prepare(device, t('run.starting'));
        await window.fluxon.builds.startProject({
          kind: 'test',
          app: suite.app,
          device: address,
          name: device.name,
          batch,
          ...(device.platform === 'ios' ? { platform: 'ios' as const, biometrics } : {}),
          ...(target.flows ? { flows: [...target.flows] } : target.tags ? { tags: [...target.tags] } : {}),
          ...(retry ? { retry: true } : {}),
          ...(clear && device.platform === 'android' ? { clearState: true } : {}),
          ...(record !== 'off' ? { record } : {}),
          ...(stepShots && record === 'all' ? { stepShots: true } : {}),
        });
        done(device);
      } catch (failed) {
        prepare(device, t('run.failedOn', { device: device.name, message: message(failed) }), true);
      }
    };

    await Promise.all(ticked.map(one));
    setBusy(false);
  };

  const stopAll = async () => {
    for (const job of running) {
      await window.fluxon.builds.cancel(job.id).catch(() => undefined);
    }
  };

  const sorted = [...listed].sort((a, b) => rank(a.fit) - rank(b.fit));
  const runningOnes = sorted.filter(({ fit }) => fit.ok && fit.state === 'running');
  const offOnes = sorted.filter(({ fit }) => fit.ok && fit.state !== 'running');
  const unusable = sorted.filter(({ fit }) => !fit.ok);

  // A ticked device that is off stays in view with the fold closed.
  const offShown = showOff ? offOnes : offOnes.filter(({ device }) => chosen.has(device.id));
  const offHidden = offOnes.length - offShown.length;

  const chosenBuild = offered.find((each) => each.build.id === build)?.build;
  const optionsSaid = [
    chosenBuild ? t('run.said.build', { file: shortPath(chosenBuild.file) }) : '',
    clear ? t('run.said.clear') : '',
    suite.ios && biometrics ? t('run.said.biometrics') : '',
    retry ? t('run.said.retry') : '',
    t(`run.said.video.${record}`),
    stepShots ? t('run.said.stepShots') : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const deviceRow = ({ device, fit }: { readonly device: Device; readonly fit: Fit }) => (
    <label key={device.id} className={fit.ok ? 'tests-run-device' : 'tests-run-device unusable'}>
      <input type="checkbox" checked={fit.ok && chosen.has(device.id)} disabled={!fit.ok} onChange={() => onChoose(device.id)} />
      <span className="tests-run-device-name">{device.name}</span>
      <span className={fit.ok ? (fit.state === 'running' ? 'tests-run-state ok' : 'tests-run-state') : 'tests-run-state'}>
        {fit.ok ? (fit.state === 'running' ? t('run.running') : t('run.off')) : fit.why}
      </span>
    </label>
  );

  const fold = (open: boolean, onToggle: () => void, words: string) => (
    <button type="button" className={open ? 'tests-run-fold open' : 'tests-run-fold'} aria-expanded={open} onClick={onToggle}>
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 6l6 6-6 6" />
      </svg>
      {words}
    </button>
  );

  return (
    <aside className="tests-run" aria-label={t('run.title')}>
      <h2>{t('run.title')}</h2>
      <p className="tests-run-what">{target.what}</p>

      <fieldset>
        <legend className="tests-label">{t('run.on')}</legend>
        {sorted.length === 0 || runningOnes.length + offOnes.length === 0 ? <p className="muted small">{t('run.noneListed', { app: suite.app })}</p> : null}
        {runningOnes.map(deviceRow)}
        {offShown.map(deviceRow)}
        {offOnes.length > 0 && (showOff || offHidden > 0) ? fold(showOff, () => setShowOff(!showOff), showOff ? t('run.lessOff') : t('run.moreOff', { count: offHidden })) : null}
        {unusable.length > 0 ? fold(showUnusable, () => setShowUnusable(!showUnusable), t('run.unusable', { count: unusable.length })) : null}
        {showUnusable ? unusable.map(deviceRow) : null}
      </fieldset>

      <div className={optionsOpen ? 'tests-run-options open' : 'tests-run-options'}>
        <button
          type="button"
          className="tests-run-options-head"
          aria-expanded={optionsOpen}
          onClick={() => {
            setOptionsOpen(!optionsOpen);

            try {
              localStorage.setItem(OptionsOpenKey, String(!optionsOpen));
            } catch {
              // Only a convenience.
            }
          }}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span className="tests-label">{t('run.options')}</span>
          {optionsOpen ? null : <span className="tests-run-options-said">{optionsSaid}</span>}
        </button>
        {optionsOpen ? (
          <>
      <fieldset>
        <legend className="tests-label">{t('run.before')}</legend>
        <label className="tests-run-field" data-tip={t('run.build')} data-tip-hint={t('run.buildHint')}>
          <span>{t('run.build')}</span>
          <select className="field" value={build} onChange={(event) => setBuild(event.target.value)}>
            <option value="">{looking ? t('run.buildLooking') : t('run.buildLeave')}</option>
            {offered.map(({ build: each, fits }) => (
              <option key={each.id} value={each.id}>
                {[...(each.needsMetro ? [t('run.buildMetro')] : []), clock(each.modified), shortPath(each.file), t('run.buildFits', { devices: fits.join(', ') })].join(' · ')}
              </option>
            ))}
          </select>
        </label>
        <label className="tests-run-check" data-tip={t('run.clear')} data-tip-hint={t('run.clearHint')}>
          <input type="checkbox" checked={clear} disabled={ticked.length > 0 && !anyAndroid} onChange={(event) => setClear(event.target.checked)} />
          {t('run.clear')}
        </label>
        {suite.ios ? (
          <label className="tests-run-check" data-tip={t('run.biometrics')} data-tip-hint={t('run.biometricsHint')}>
            <input type="checkbox" checked={biometrics} disabled={ticked.length > 0 && !anyIos} onChange={(event) => setBiometrics(event.target.checked)} />
            {t('run.biometrics')}
          </label>
        ) : null}
        <label className="tests-run-check" data-tip={t('run.retry')} data-tip-hint={t('run.retryHint')}>
          <input type="checkbox" checked={retry} onChange={(event) => setRetry(event.target.checked)} />
          {t('run.retry')}
        </label>
      </fieldset>

      <fieldset>
        <legend className="tests-label">{t('run.capture')}</legend>
        <div className="tests-run-field">
          <span data-tip={t('run.video')} data-tip-hint={t('run.videoHint', { days: KeepDays })}>
            {t('run.video')}
          </span>
          <div className="tests-segmented" role="radiogroup" aria-label={t('run.video')}>
            {(['off', 'failed', 'all'] as const).map((each) => (
              <button
                key={each}
                type="button"
                role="radio"
                aria-checked={record === each}
                className={record === each ? 'active' : undefined}
                onClick={() => {
                  setRecord(each);

                  if (each !== 'all') {
                    setStepShots(false);
                  }
                }}
              >
                {t(`run.videos.${each}`)}
              </button>
            ))}
          </div>
        </div>
        <label className="tests-run-check" data-tip={t('run.stepShots')} data-tip-hint={t('run.stepShotsHint')}>
          <input
            type="checkbox"
            checked={stepShots}
            onChange={(event) => {
              setStepShots(event.target.checked);

              if (event.target.checked) {
                setRecord('all');
              }
            }}
          />
          {t('run.stepShots')}
        </label>
      </fieldset>
          </>
        ) : null}
      </div>

      <div className="tests-run-foot">
        {ticked.length === 0 ? (
          <p className="muted small">{t('run.noDevice')}</p>
        ) : (
          <p className="muted small">{t('run.count', { flows: target.count, devices: ticked.length, count: ticked.length })}</p>
        )}
        <IconButton
          showLabel
          tone="primary"
          label={busy ? t('run.starting') : t('run.start', { count: runs })}
          hint={t('run.where')}
          path={Glyphs.run}
          spinning={busy}
          disabled={busy || ticked.length === 0 || target.count === 0}
          onClick={() => void start()}
        />
        {running.length > 0 ? <IconButton showLabel label={t('run.stopAll')} path={Glyphs.stopAll} onClick={() => void stopAll()} /> : null}
        {note ? <p className={note.problem ? 'problem small' : 'muted small'}>{note.text}</p> : null}
      </div>
    </aside>
  );
}

const rank = (fit: Fit) => (fit.ok ? (fit.state === 'running' ? 0 : 1) : 2);

/** The devices taken out of the matrix, per viewer. */
const HiddenColumnsKey = 'fluxon.tests.hiddenColumns';

/** Whether the Run panel's options are open, per viewer: a convenience, so browser storage. */
const OptionsOpenKey = 'fluxon.tests.runOptionsOpen';

/** A build's file cut to its last two folders, as Devices' picker shows it. */
const shortPath = (file: string) => {
  const parts = file.split(/[\\/]/);

  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : file;
};

/** New flow: asks the name in the window's own dialog, then main writes it and opens it. */
function NewFlowDialog({ suite, onClose }: { readonly suite: Suite; readonly onClose: (made?: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const file = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  const create = async () => {
    setBusy(true);

    try {
      const made = await window.fluxon.tests.newFlow(suite.app, name.trim());

      dialog.current?.close();
      onClose(made);
    } catch (failed) {
      setProblem(message(failed));
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="confirm tests-dialog"
      onCancel={(event) => {
        event.preventDefault();
        dialog.current?.close();
        onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();

          if (file) {
            void create();
          }
        }}
      >
        <h3>{t('newFlow.title', { folder: suite.folder })}</h3>
        <label className="tests-run-field">
          <span>{t('newFlow.name')}</span>
          <input className="field" autoFocus maxLength={80} placeholder={t('newFlow.placeholder')} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {file ? <p className="muted small mono">{t('newFlow.file', { file: `${suite.folder}/${file}.yaml` })}</p> : null}
        {problem ? <p className="problem small">{problem}</p> : null}
        <div className="confirm-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              dialog.current?.close();
              onClose();
            }}
          >
            {t('newFlow.cancel')}
          </button>
          <button type="submit" className="primary" disabled={!file || busy}>
            {t('newFlow.create')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
