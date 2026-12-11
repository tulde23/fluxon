import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import type { Device } from '../../shared/types.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { Build } from '../devices/api.ts';
import { type BuildOutput, type ClearAge, ClearAges, type DeletedOutputs, type HistoryBuild, isOlder, type Job, LogsKept, olderThan } from './api.ts';
import { appendLines, emptyLog, type ConsoleLog } from './consoleLog.ts';
import { clock, ConsoleChunkView, jobTitle, stepOf, type ViewJob, when, whenShort } from './consoleView.tsx';

const t = createT(buildsText);

/** How far back the table looks until Show older builds: two weeks, as recordings are kept. */
const RecentDays = 14;

type Filter = 'all' | 'store' | 'failed';

/** A build that goes to a store: a Play bundle, TestFlight, or orb's. */
function isStore(job: Job): boolean {
  if (job.run?.kind === 'android') {
    return job.run.variant === 'bundle';
  }

  if (job.run?.kind === 'ios') {
    return job.run.variant === 'testflight';
  }

  return job.recipe === 'androidBundle' || job.recipe === 'androidWearBundle' || job.recipe === 'iosRelease' || job.recipe === 'androidUploadAgain' || job.recipe === 'androidWearUploadAgain';
}

/** The chip in the Result column, and its tone. */
function result(job: HistoryBuild, liveStep: string | undefined): { readonly text: string; readonly tone: 'running' | 'ok' | 'bad' | 'plain'; readonly reason?: string } {
  const summary = job.summary;
  const step = liveStep ?? summary?.steps?.at(-1);

  if (job.status === 'running') {
    return { text: step ? t('page.result.building', { step }) : t('page.result.buildingNoStep'), tone: 'running' };
  }

  if (job.status === 'succeeded') {
    if (summary?.uploaded) {
      const track = summary.uploaded === 'testflight' ? 'TestFlight' : summary.uploaded;

      return { text: t(summary.pushed ? 'page.result.uploadedPushed' : 'page.result.uploaded', { track }), tone: 'ok' };
    }

    return { text: t('page.result.built'), tone: 'ok' };
  }

  if (job.status === 'cancelled') {
    return { text: step ? t('page.result.stoppedAt', { step }) : t('page.result.stopped'), tone: 'plain' };
  }

  if (job.bundle || summary?.refused) {
    return { text: t('page.result.notUploaded'), tone: 'bad', ...(summary?.refused ? { reason: summary.refused } : {}) };
  }

  return { text: step ? t('page.result.failedAt', { step }) : t('page.result.failed'), tone: 'bad' };
}

/**
 * History and outputs (board 9, 2026-12-10): every build of this project, from this window and
 * from `fluxon build` in a terminal, kept across restarts (history.ts), with what its log said;
 * a row opens its log. Beside it, the files the builds left, and which running devices take
 * each, from Devices' own build list, so Install on… offers only what fits.
 */
export function HistoryPage({
  jobs,
  onBack,
  onStarted,
}: {
  readonly jobs: readonly ViewJob[];
  readonly onBack: () => void;
  readonly onStarted: (job: Job) => void;
}) {
  const [list, setList] = useState<readonly HistoryBuild[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [cleared, setCleared] = useState<number | null>(null);
  const [, setTick] = useState(0);

  const load = useCallback(() => {
    window.fluxon.builds.history().then(setList, (failed: unknown) => setError(message(failed)));
  }, []);

  useEffect(load, [load]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && load());

  const anyRunning = jobs.some((job) => job.status === 'running');

  useEffect(() => {
    if (!anyRunning) {
      return;
    }

    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);

    return () => clearInterval(timer);
  }, [anyRunning]);

  // The kept builds, and those still running here (the history keeps only finished ones).
  const all = useMemo(() => {
    const kept = list ?? [];
    const known = new Set(kept.map((job) => job.id));
    const live = jobs.filter((job) => job.status === 'running' && !known.has(job.id));

    return [...live, ...kept].sort((a, b) => b.startedAt.localeCompare(a.startedAt)) as readonly HistoryBuild[];
  }, [list, jobs]);

  const since = Date.now() - RecentDays * 24 * 3600 * 1000;
  const recent = older ? all : all.filter((job) => Date.parse(job.startedAt) >= since);
  const shown = recent.filter((job) => (filter === 'store' ? isStore(job) : filter === 'failed' ? job.status === 'failed' : true));
  const held = (id: string) => jobs.find((job) => job.id === id);

  const uploadAgain = async (job: Job) => {
    try {
      onStarted(await window.fluxon.builds.uploadAgain(job.id));
      setError(null);
    } catch (failed) {
      setError(message(failed));
    }
  };

  const opened = all.find((job) => job.id === open);

  return (
    <div className="builds-page">
      <header className="builds-page-head">
        <button type="button" className="link" onClick={onBack}>
          {t('strip.back')}
        </button>
        <h1>{t('page.title')}</h1>
        <span className="muted small">{older ? t('page.subAll', { count: all.length }) : t('page.sub', { days: RecentDays, count: recent.length })}</span>
        <span className="spacer" />
        <div className="builds-seg" role="radiogroup" aria-label={t('page.filters.label')}>
          {(['all', 'store', 'failed'] as const).map((id) => (
            <button key={id} type="button" role="radio" aria-checked={filter === id} className={filter === id ? 'active' : undefined} onClick={() => setFilter(id)}>
              {t(`page.filters.${id}`)}
            </button>
          ))}
        </div>
        <ClearHistory kept={list ?? []} onCleared={(count) => {
          setCleared(count);
          load();
        }} onError={setError} />
      </header>
      {cleared !== null ? (
        <p className="builds-pad small" role="status">
          {t('page.clear.done', { count: cleared })}
        </p>
      ) : null}

      <div className="builds-page-body">
        <section className="builds-table-wrap" aria-label={t('page.title')}>
          {error ? <p className="problem small builds-pad">{error}</p> : null}
          {list !== null && shown.length === 0 ? <p className="muted small builds-pad">{all.length === 0 ? t('page.empty') : t('page.emptyFilter')}</p> : null}
          {shown.length > 0 ? (
            <table className="builds-table">
              <thead>
                <tr>
                  <th scope="col">{t('page.cols.when')}</th>
                  <th scope="col">{t('page.cols.what')}</th>
                  <th scope="col">{t('page.cols.where')}</th>
                  <th scope="col">{t('page.cols.version')}</th>
                  <th scope="col">{t('page.cols.result')}</th>
                  <th scope="col">{t('page.cols.took')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((job) => {
                  const live = held(job.id);
                  const chip = result(job, live ? stepOf(live.log).last : undefined);
                  const ios = job.run?.kind === 'ios' || job.recipe === 'iosRelease';
                  const number = job.summary?.number;

                  return (
                    <tr
                      key={job.id}
                      className={open === job.id ? 'selected' : job.status === 'running' ? 'running' : undefined}
                      tabIndex={0}
                      aria-selected={open === job.id}
                      onClick={() => setOpen(open === job.id ? null : job.id)}
                      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && setOpen(open === job.id ? null : job.id)}
                    >
                      <td>
                        <div className="strong">{when(job.startedAt)}</div>
                        <div className="muted small">{job.summary?.from === 'cli' ? t('page.terminal') : t('page.thisWindow')}</div>
                      </td>
                      <td>{jobTitle(job)}</td>
                      <td>
                        {common(`machines.${job.machine}`)}
                        {job.summary?.auto || (job.run?.kind === 'android' && job.run.on === 'auto') ? <span className="muted"> {t('page.auto')}</span> : null}
                      </td>
                      <td>
                        {job.summary?.version ? <div>{job.summary.version}</div> : null}
                        {number ? <div className="mono small muted">{ios ? t('page.build', { number }) : number}</div> : null}
                      </td>
                      <td>
                        <div className="builds-result">
                          <span className={`builds-chip ${chip.tone}`}>{chip.text}</span>
                          {chip.reason ? <span className="muted small">{chip.reason}</span> : null}
                          {job.status === 'failed' && job.bundle ? (
                            live ? (
                              <span onClick={(event) => event.stopPropagation()}>
                                <IconButton showLabel tone="primary" label={t('again.button')} hint={t(job.bundle.pushBuildNumber ? 'again.hintPush' : 'again.hint', { file: job.bundle.file })} path={Glyphs.upload} onClick={() => void uploadAgain(job)} />
                              </span>
                            ) : (
                              <span className="muted small">{t('page.uploadHeld')}</span>
                            )
                          ) : null}
                        </div>
                      </td>
                      <td className="muted">{job.status === 'running' ? t('page.soFar', { time: clock(job.startedAt) }) : job.endedAt ? clock(job.startedAt, job.endedAt) : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
          <div className="builds-table-foot small muted">
            <span>{t('page.rowNote')}</span>
            <span className="spacer" />
            <button type="button" className="link" onClick={() => setOlder(!older)}>
              {older ? t('page.newer', { days: RecentDays }) : t('page.older')}
            </button>
          </div>
          {opened ? <HistoryLog key={opened.id} job={opened} held={held(opened.id)} onClose={() => setOpen(null)} /> : null}
        </section>

        <Outputs jobs={jobs} onStarted={onStarted} />
      </div>
    </div>
  );
}

/**
 * A menu of ages for clearing (2026-12-11): Clear history and Clear outputs. Each age shows how
 * many it would take (`countOf`); one with none can't be picked. `onPick` asks and does the work.
 */
function AgeMenu({
  label,
  hint,
  countOf,
  countWords,
  busy,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly hint: string;
  readonly countOf: (age: ClearAge) => number;
  readonly countWords: (count: number) => string;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPick: (age: ClearAge) => void;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const outside = (event: PointerEvent) => host.current && !host.current.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);

    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);

    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <span ref={host} className="builds-menu-host">
      <IconButton tone="danger" label={label} hint={hint} path={Glyphs.trash} expanded={open} spinning={busy} disabled={busy || disabled} onClick={() => setOpen(!open)} />
      {open ? (
        <span className="builds-menu" role="menu">
          {ClearAges.map((age) => {
            const count = countOf(age);

            return (
              <button
                key={age}
                type="button"
                role="menuitem"
                disabled={count === 0}
                onClick={() => {
                  setOpen(false);
                  onPick(age);
                }}
              >
                <span>{t(`page.clear.ages.${age}`)}</span>
                <span className="spacer" />
                <span className="muted small">{countWords(count)}</span>
              </button>
            );
          })}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Clear history (2026-12-11): this project's kept builds by age (`buildsToClear`, the rule main
 * deletes with), after the window's own confirm naming the count. Only the history and its logs
 * go: the files builds made stay.
 */
function ClearHistory({ kept, onCleared, onError }: { readonly kept: readonly HistoryBuild[]; readonly onCleared: (count: number) => void; readonly onError: (text: string) => void }) {
  const [busy, setBusy] = useState(false);

  // The history main sends is already this project's (and those naming none): only age is left.
  const countOf = (age: ClearAge) => olderThan(kept, age, Date.now()).length;

  const clear = async (age: ClearAge) => {
    const count = countOf(age);

    if (count === 0 || !(await askConfirm(t('page.clear.ask', { count, age: t(`page.clear.ages.${age}`).toLowerCase() })))) {
      return;
    }

    setBusy(true);

    try {
      onCleared(await window.fluxon.builds.clearHistory(age));
    } catch (failed) {
      onError(message(failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AgeMenu
      label={t('page.clear.button')}
      hint={t('page.clear.hint')}
      countOf={countOf}
      countWords={(count) => t('page.clear.count', { count })}
      busy={busy}
      disabled={kept.length === 0}
      onPick={(age) => void clear(age)}
    />
  );
}

/** A build's log under the table: the console's own while Fluxon holds the job, else the one kept on disk. */
function HistoryLog({ job, held, onClose }: { readonly job: HistoryBuild; readonly held?: ViewJob; readonly onClose: () => void }) {
  const [kept, setKept] = useState<ConsoleLog | null | undefined>(held ? held.log : undefined);

  useEffect(() => {
    if (held) {
      return;
    }

    let current = true;

    window.fluxon.builds.historyLog(job.id).then(
      (lines) => current && setKept(lines ? appendLines(emptyLog, lines) : null),
      () => current && setKept(null),
    );

    return () => {
      current = false;
    };
  }, [job.id, held]);

  const log = held ? held.log : kept;

  return (
    <section className="builds-history-log" aria-label={t('page.logOf', { build: jobTitle(job), when: when(job.startedAt) })}>
      <div className="builds-console-head">
        <strong>{t('page.logOf', { build: jobTitle(job), when: when(job.startedAt) })}</strong>
        <span className="spacer" />
        <IconButton label={t('page.closeLog')} path={Glyphs.close} onClick={onClose} />
      </div>
      <div className="console-lines">
        {log === null ? <p className="muted">{t('page.noLog', { count: LogsKept })}</p> : null}
        {log ? log.chunks.map((chunk) => <ConsoleChunkView key={chunk.seq} chunk={chunk} />) : null}
      </div>
    </section>
  );
}

/** An output with the running devices it fits, from Devices' own list for each. */
type Shown = BuildOutput & { readonly fits: readonly Device[] };

/**
 * What the builds left (board 9's Outputs): every APK on this PC and every simulator build on
 * the Mac, each with the running devices Devices would offer it for, and the Play bundles in
 * `dist/`. Install on… goes through Devices' own install; Show in folder only opens a file
 * main lists as an output.
 */
function Outputs({ jobs, onStarted }: { readonly jobs: readonly ViewJob[]; readonly onStarted: (job: Job) => void }) {
  const [shown, setShown] = useState<readonly Shown[] | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [note, setNote] = useState<{ readonly text: string; readonly problem?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [outputs, list] = await Promise.all([window.fluxon.builds.outputs(), window.fluxon.devices.list()]);
      const running = list.devices.filter((device) => device.state === 'running');
      const offered = await Promise.all(running.map(async (device) => ({ device, builds: await window.fluxon.devices.builds(device.id).catch((): readonly Build[] => []) })));
      const fitsOf = (id: string) => offered.filter((each) => each.builds.some((build) => build.id === id)).map((each) => each.device);

      // The Mac's simulator builds are only in Devices' list: there's no file of them here.
      const simulator = new Map<string, BuildOutput>();

      for (const { builds } of offered) {
        for (const build of builds) {
          if (build.machine === 'mac' && !simulator.has(build.id)) {
            simulator.set(build.id, { id: build.id, file: build.file, machine: 'mac', platform: build.platform, kind: 'app', formFactor: build.formFactor, modified: build.modified, needsMetro: build.needsMetro });
          }
        }
      }

      setShown([...outputs, ...simulator.values()].sort((a, b) => b.modified.localeCompare(a.modified)).map((output) => ({ ...output, fits: fitsOf(output.id) })));
    } catch (failed) {
      setShown([]);
      setNote({ text: message(failed), problem: true });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && void load());
  useAppEvent('devices.changed', () => void load());

  const install = async (output: Shown, device: Device) => {
    setMenu(null);
    setBusy(output.id);
    setNote({ text: t('outputs.installing', { device: device.name }) });

    try {
      await window.fluxon.devices.install(device.id, output.id);
      setNote({ text: t('outputs.installed', { device: device.name }) });
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    } finally {
      setBusy(null);
    }
  };

  const reveal = async (output: Shown) => {
    try {
      await window.fluxon.builds.revealOutput(output.id);
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    }
  };

  // Only this PC's files can be deleted; the Mac's simulator builds come from Devices' list.
  const local = (shown ?? []).filter((output) => output.machine === 'local');
  const building = jobs.find((job) => job.status === 'running');

  /** Asks, sends `files` to the Recycle Bin, says what came of it and reads the list again. */
  const remove = async (files: readonly Shown[], question: string) => {
    if (files.length === 0 || !(await askConfirm(question))) {
      return;
    }

    setBusy('delete');

    try {
      const result: DeletedOutputs = await window.fluxon.builds.deleteOutputs(files.map((file) => file.id));

      setNote(
        result.failed.length > 0
          ? { text: `${t('outputs.clear.done', { count: result.deleted })} ${t('outputs.clear.failed', { files: result.failed.join(', ') })}`, problem: true }
          : { text: t('outputs.clear.done', { count: result.deleted }) },
      );
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    } finally {
      setBusy(null);
      void load();
    }
  };

  const olderOf = (age: ClearAge) => local.filter((output) => isOlder(output.modified, age, Date.now()));

  // A bundle a failed job still held here built, which Upload again can send.
  const failedWith = (output: Shown) => jobs.find((job) => job.status === 'failed' && job.bundle && output.file.endsWith(job.bundle.file));

  return (
    <aside className="builds-outputs" aria-label={t('outputs.title')}>
      <div className="builds-outputs-head">
        <div>
          <h2>{t('outputs.title')}</h2>
          <p className="muted small">{t('outputs.intro')}</p>
        </div>
        <AgeMenu
          label={t('outputs.clear.button')}
          hint={building ? t('outputs.clear.busy', { command: building.command }) : t('outputs.clear.hint')}
          countOf={(age) => olderOf(age).length}
          countWords={(count) => t('outputs.clear.count', { count })}
          busy={busy === 'delete'}
          disabled={local.length === 0 || building !== undefined || busy !== null}
          onPick={(age) => {
            const files = olderOf(age);

            void remove(files, t('outputs.clear.ask', { count: files.length, age: t(`page.clear.ages.${age}`).toLowerCase() }));
          }}
        />
      </div>
      {note ? <p className={note.problem ? 'problem small' : 'small'}>{note.text}</p> : null}
      {shown !== null && shown.length === 0 ? <p className="muted small">{t('outputs.empty')}</p> : null}
      {(shown ?? []).map((output) => {
        const again = output.kind === 'aab' ? failedWith(output) : undefined;
        const name = output.file.split(/[\\/]/).at(-1) ?? output.file;
        const form = output.formFactor === 'phone' || output.formFactor === 'watch' ? t(`outputs.forms.${output.formFactor}`) : '';
        const kind = [form, t(`outputs.kinds.${output.kind}`)].filter(Boolean).join(' ');

        return (
          <div key={output.id} className="builds-output">
            <div className="builds-output-head">
              <span className={`platform-square ${output.platform}`} aria-hidden="true" />
              <span className="strong builds-output-name">{name}</span>
              <span className="muted small">{whenShort(output.modified)}</span>
            </div>
            <div className="mono small muted builds-output-path" data-tip={output.file}>
              {output.machine === 'mac' ? `${common('machines.mac')}: ` : ''}
              {output.file}
            </div>
            <div className="builds-output-foot">
              <span className="muted small">
                {[kind, output.needsMetro ? t('outputs.needsMetro') : '', output.kind === 'aab' ? t('outputs.forPlay') : output.fits.length > 0 ? output.fits.map((device) => device.name).join(', ') : t('outputs.fitsNone')]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span className="spacer" />
              {again ? (
                <IconButton showLabel label={t('outputs.upload')} hint={t('outputs.uploadHint')} path={Glyphs.upload} onClick={() => void window.fluxon.builds.uploadAgain(again.id).then(onStarted, (failed: unknown) => setNote({ text: message(failed), problem: true }))} />
              ) : output.fits.length > 0 ? (
                <span className="builds-menu-host">
                  <IconButton showLabel label={t('outputs.install')} path={Glyphs.install} expanded={menu === output.id} spinning={busy === output.id} disabled={busy !== null} onClick={() => setMenu(menu === output.id ? null : output.id)} />
                  {menu === output.id ? (
                    <span className="builds-menu" role="menu">
                      {output.fits.map((device) => (
                        <button key={device.id} type="button" role="menuitem" onClick={() => void install(output, device)}>
                          <span className={`platform-square ${device.platform}`} aria-hidden="true" />
                          {t('outputs.installOn', { device: device.name })}
                        </button>
                      ))}
                    </span>
                  ) : null}
                </span>
              ) : output.machine === 'local' ? (
                <IconButton showLabel label={t('outputs.reveal')} path={Glyphs.folder} onClick={() => void reveal(output)} />
              ) : null}
              {output.machine === 'local' ? (
                <IconButton
                  tone="danger"
                  label={t('outputs.delete')}
                  hint={building ? t('outputs.clear.busy', { command: building.command }) : t('outputs.deleteHint')}
                  path={Glyphs.trash}
                  disabled={building !== undefined || busy !== null}
                  onClick={() => void remove([output], t('outputs.deleteAsk', { file: name }))}
                />
              ) : null}
            </div>
          </div>
        );
      })}
      <p className="muted small">{t('outputs.note')}</p>
    </aside>
  );
}
