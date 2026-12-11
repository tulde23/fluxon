/**
 * History and flaky flows (artboard 3, 2026-12-10): every run of the suite kept on this PC,
 * a row per run across devices, and beside it the flows that are flaky or failing, with what
 * the runs say about why, a way to run the flaky ones again and again, and the commits since
 * a failing flow last passed.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { Device } from '../../shared/types.ts';
import { isOlder } from '../builds/api.ts';
import { AgeMenu } from '../../ui/AgeMenu.tsx';
import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import type { CommitLine, Suite, TestRun } from './api.ts';
import { trailLabel, Trail } from './FlowsPage.tsx';
import { type Batch, batchCounts, batchesOf, duration, type FlakyFlow, flakyFlows, tookSeconds } from './model.ts';
import { flowNamesOf, KeepDays, newBatchId, shortDate, t, whenWords } from './shared.ts';

type Filter = 'all' | 'failed' | 'cli';

/** How many times "Run the flaky ones" runs them. */
const FlakyRepeats = 5;

export function HistoryPage({
  suite,
  runs,
  devices,
  backLabel,
  onBack,
  onReport,
  onStarted,
  onChanged,
}: {
  readonly suite: Suite | undefined;
  readonly runs: readonly TestRun[];
  readonly devices: readonly Device[];
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly onReport: (runId: string) => void;
  readonly onStarted: (batch: string) => void;
  readonly onChanged: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [older, setOlder] = useState(false);
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const [comparing, setComparing] = useState<FlakyFlow | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  const appRuns = useMemo(() => (suite ? runs.filter((run) => run.app === suite.app) : runs), [runs, suite]);
  const since = Date.now() - KeepDays * 24 * 3600 * 1000;
  const inWindow = useMemo(() => (older ? appRuns : appRuns.filter((run) => Date.parse(run.startedAt) >= since)), [appRuns, older, since]);
  const batches = useMemo(() => batchesOf(inWindow), [inWindow]);
  const flaky = useMemo(() => flakyFlows(inWindow), [inWindow]);
  const hasOlder = appRuns.length > inWindow.length;

  const shown = batches.filter((batch) => (filter === 'failed' ? batch.runs.some((run) => run.cases.some((found) => !found.ok)) : filter === 'cli' ? batch.from === 'cli' : true));

  const runFlaky = async () => {
    const names = flaky.filter((each) => each.kind === 'flaky').map((each) => each.flow);
    const files = suite ? suite.flows.filter((flow) => names.includes(flow.name)).map((flow) => flow.file) : [];
    const serials = new Set(inWindow.filter((run) => run.cases.some((found) => names.includes(found.name))).map((run) => run.serial));
    const targets = devices.filter((device) => device.state === 'running' && device.address !== undefined && serials.has(device.address));

    if (!suite || files.length === 0) {
      return;
    }

    if (targets.length === 0) {
      setNote({ text: t('history.runFlakyNone'), problem: true });

      return;
    }

    const count = FlakyRepeats * targets.length;
    const yes = await askConfirm(t('history.runFlakyAsk', { flows: names.join(', '), devices: targets.map((device) => device.name).join(', '), count }), { danger: false });

    if (!yes) {
      return;
    }

    try {
      let first: string | undefined;

      // Each round a batch of its own, so History shows five runs; a device takes one at a time, so they queue.
      for (let round = 0; round < FlakyRepeats; round += 1) {
        const batch = newBatchId();

        first ??= batch;

        for (const device of targets) {
          await window.fluxon.builds.startProject({
            kind: 'test',
            app: suite.app,
            device: device.address!,
            name: device.name,
            batch,
            flows: files,
            ...(device.platform === 'ios' ? { platform: 'ios' as const } : {}),
          });
        }
      }

      setNote({ text: t('history.runFlakyStarted', { count }) });

      if (first) {
        onStarted(first);
      }
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    }
  };

  // Deleting (2026-12-11): ticked runs, or every run older than an age; each its whole folder
  // (report, screenshots, recording). A batch still running can't be ticked, and main refuses it too.
  const finished = (batch: Batch) => !batch.running;
  const shownTicked = shown.filter((batch) => ticked.has(batch.id) && finished(batch));
  const tickedRuns = shownTicked.flatMap((batch) => batch.runs.map((run) => run.id));
  const olderOf = (age: Parameters<typeof isOlder>[1]) => batches.filter((batch) => finished(batch) && isOlder(batch.startedAt, age, Date.now()));

  const remove = async (chosen: readonly Batch[], question: string) => {
    const names = chosen.flatMap((batch) => batch.runs.map((run) => run.id));

    if (names.length === 0 || !(await askConfirm(question, { danger: true }))) {
      return;
    }

    setDeleting(true);

    try {
      const done = await window.fluxon.tests.deleteRuns(names);

      setTicked(new Set());
      setNote(done.failed.length > 0 ? { text: t('history.delete.partly', { count: done.deleted, failed: done.failed.length }), problem: true } : { text: t('history.delete.done', { count: chosen.length }) });
      onChanged();
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    } finally {
      setDeleting(false);
    }
  };

  const comparable = flaky.find((each) => each.lastPass && each.failingCommit && each.lastPass !== each.failingCommit);

  return (
    <section className="tests-history">
      <div className="tests-page-head">
        <IconButton showLabel label={backLabel} path={Glyphs.back} onClick={onBack} />
        <h1>{suite ? t('history.title', { app: suite.app }) : t('history.titleAll')}</h1>
        <span className="muted small">{older ? t('history.summaryAll', { count: inWindow.length }) : t('history.summary', { days: KeepDays, count: inWindow.length })}</span>
        <span className="spacer" />
        {shownTicked.length > 0 ? (
          <IconButton
            showLabel
            tone="danger"
            label={t('history.delete.button', { count: shownTicked.length })}
            hint={t('history.delete.hint')}
            path={Glyphs.trash}
            spinning={deleting}
            disabled={deleting}
            onClick={() => void remove(shownTicked, t('history.delete.ask', { count: shownTicked.length, runs: tickedRuns.length }))}
          />
        ) : null}
        <AgeMenu
          label={t('history.clear.button')}
          hint={t('history.clear.hint')}
          ageLabel={(age) => t(`history.clear.ages.${age}`)}
          countOf={(age) => olderOf(age).length}
          countWords={(count) => t('history.clear.count', { count })}
          busy={deleting}
          disabled={batches.length === 0}
          onPick={(age) => void remove(olderOf(age), t('history.clear.ask', { count: olderOf(age).length, age: t(`history.clear.ages.${age}`).toLowerCase() }))}
        />
        <div className="tests-segmented" role="radiogroup" aria-label={t('history.titleAll')}>
          {(['all', 'failed', 'cli'] as const).map((each) => (
            <button key={each} type="button" role="radio" aria-checked={filter === each} className={filter === each ? 'active' : undefined} onClick={() => setFilter(each)}>
              {t(`history.filters.${each}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="tests-history-body">
        <section className="tests-history-runs" aria-label={t('history.titleAll')}>
          {shown.length === 0 ? (
            <p className="muted small tests-table-note">{batches.length === 0 ? t('history.empty') : t('history.emptyFilter')}</p>
          ) : (
            <table className="tests-history-table">
              <thead>
                <tr>
                  <th scope="col" className="tests-check-col">
                    <input
                      type="checkbox"
                      aria-label={t('history.delete.all')}
                      checked={shown.some(finished) && shown.filter(finished).every((batch) => ticked.has(batch.id))}
                      onChange={(event) => setTicked(event.target.checked ? new Set(shown.filter(finished).map((batch) => batch.id)) : new Set())}
                    />
                  </th>
                  <th scope="col">{t('history.when')}</th>
                  <th scope="col">{t('history.what')}</th>
                  <th scope="col">{t('history.devices')}</th>
                  <th scope="col">{t('history.result')}</th>
                  <th scope="col">{t('history.commit')}</th>
                  <th scope="col">{t('history.took')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((batch) => (
                  <BatchRow
                    key={batch.id}
                    batch={batch}
                    suite={suite}
                    ticked={ticked.has(batch.id)}
                    onTick={() =>
                      setTicked((before) => {
                        const next = new Set(before);

                        if (next.has(batch.id)) {
                          next.delete(batch.id);
                        } else {
                          next.add(batch.id);
                        }

                        return next;
                      })
                    }
                    onReport={onReport}
                  />
                ))}
              </tbody>
            </table>
          )}
          <div className="tests-history-foot muted small">
            <span>{t('history.rowHint')}</span>
            <span className="spacer" />
            {hasOlder && !older ? (
              <button type="button" className="link" onClick={() => setOlder(true)}>
                {t('history.older')}
              </button>
            ) : null}
          </div>
        </section>

        <aside className="tests-flaky" aria-label={t('history.flakyTitle')}>
          <section className="tests-card">
            <div className="tests-card-head">
              <h2>{t('history.flakyTitle')}</h2>
              <span className="muted small">{t('history.flakySub')}</span>
            </div>
            {flaky.length === 0 ? <p className="muted small">{t('history.flakyNone')}</p> : null}
            {flaky.map((each) => (
              <FlakyEntry key={each.flow} entry={each} />
            ))}
            {flaky.length > 0 ? (
              <div className="tests-card-actions">
                <IconButton showLabel tone="primary" label={t('history.runFlaky')} hint={t('history.runFlakyHint')} path={Glyphs.run} disabled={!flaky.some((each) => each.kind === 'flaky')} onClick={() => void runFlaky()} />
                <IconButton
                  showLabel
                  label={t('history.compare')}
                  hint={comparable ? t('history.compareHint') : t('history.compareNone')}
                  path={Glyphs.branch}
                  disabled={!comparable}
                  onClick={() => comparable && setComparing(comparable)}
                />
              </div>
            ) : null}
            {note ? <p className={note.problem ? 'problem small' : 'muted small'}>{note.text}</p> : null}
          </section>
          <section className="tests-card quiet">
            <span className="tests-label">{t('history.judged')}</span>
            <p className="muted small">{t('history.judgedText')}</p>
          </section>
        </aside>
      </div>

      {comparing ? <CompareDialog entry={comparing} onClose={() => setComparing(null)} /> : null}
    </section>
  );
}

/** The run a row opens: its first failure's, else its first; a row is a report, not the Run view. */
export function reportOf(batch: Batch): string {
  return (batch.runs.find((run) => run.cases.some((found) => !found.ok)) ?? batch.runs[0]!).id;
}

function BatchRow({
  batch,
  suite,
  ticked,
  onTick,
  onReport,
}: {
  readonly batch: Batch;
  readonly suite: Suite | undefined;
  readonly ticked: boolean;
  readonly onTick: () => void;
  readonly onReport: (runId: string) => void;
}) {
  const onOpen = () => onReport(reportOf(batch));
  const counts = batchCounts(batch);
  const names = flowNamesOf(batch.runs[0]!, suite);
  const cancelled = batch.runs.find((run) => run.status === 'cancelled');
  const took = tookSeconds(batch.startedAt, batch.endedAt ?? (batch.running ? new Date().toISOString() : undefined));
  const what =
    batch.tags && batch.tags.length > 0
      ? t('history.whatTag', { tags: batch.tags.join(', '), count: names.length })
      : batch.flows && batch.flows.length === 1
        ? (suite?.flows.find((flow) => flow.file === batch.flows![0])?.name ?? batch.flows[0]!.replace(/\.ya?ml$/i, ''))
        : batch.flows
          ? t('history.whatSome', { count: batch.flows.length })
          : t('history.whatAll', { count: names.length });

  return (
    <tr className={ticked ? 'clickable picked' : 'clickable'} onClick={onOpen}>
      <td className="tests-check-col" onClick={(event) => event.stopPropagation()}>
        <input type="checkbox" aria-label={t('history.delete.one', { when: whenWords(batch.startedAt) })} checked={ticked} disabled={batch.running} onChange={onTick} />
      </td>
      <td>
        <button
          type="button"
          className="tests-history-when"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          {whenWords(batch.startedAt)}
        </button>
        <div className="muted small">{batch.from === 'cli' ? t('history.fromCli') : t('history.fromWindow')}</div>
      </td>
      <td>{what}</td>
      <td>
        {/* Each device is its own report. */}
        {batch.runs.map((run, index) => (
          <span key={run.id}>
            {index > 0 ? ', ' : ''}
            <button
              type="button"
              className="link"
              onClick={(event) => {
                event.stopPropagation();
                onReport(run.id);
              }}
            >
              {run.deviceName ?? run.serial}
            </button>
          </span>
        ))}
      </td>
      <td>
        {batch.running ? (
          <span className="tests-pill">{t('history.running')}</span>
        ) : cancelled ? (
          <span className="tests-pill">{t('history.cancelledAt', { done: cancelled.cases.length, count: names.length })}</span>
        ) : counts.passed + counts.failed + counts.flaky === 0 ? (
          <span className="tests-pill">{t('history.noReport')}</span>
        ) : (
          <span className="tests-pills">
            {counts.passed > 0 ? <span className="tests-pill ok">{counts.passed} ✓</span> : null}
            {counts.failed > 0 ? <span className="tests-pill danger">{counts.failed} ✗</span> : null}
            {counts.flaky > 0 ? <span className="tests-pill warn">{counts.flaky} ~</span> : null}
          </span>
        )}
      </td>
      <td className="mono muted">{batch.commit ?? ''}</td>
      <td className="muted">{took === undefined ? '' : batch.running ? t('history.soFar', { took: duration(took) }) : duration(took)}</td>
    </tr>
  );
}

function FlakyEntry({ entry }: { readonly entry: FlakyFlow }) {
  const chip =
    entry.kind === 'flaky'
      ? { tone: 'warn', text: t('history.chipFlaky', { count: entry.unsteady, of: entry.of }) }
      : entry.kind === 'newFailure'
        ? { tone: 'danger', text: t('history.chipNew') }
        : { tone: 'danger', text: t('history.chipFailing', { date: entry.since ? shortDate(entry.since) : '?' }) };
  const where = entry.onlyDevice ? t('history.only', { device: entry.onlyDevice }) : entry.mostlyKind ? t('history.mostly', { kind: t(`kinds.${entry.mostlyKind === 'simulator' ? 'simulatorShort' : entry.mostlyKind}`) }) : '';
  const why = entry.sameStep
    ? t('history.sameStep', { step: entry.sameStep })
    : entry.kind !== 'flaky' && entry.onlyDevice
      ? t('history.oneDevice')
      : entry.passesBefore && entry.failingCommit
        ? t('history.passedBefore', { count: entry.passesBefore, commit: entry.failingCommit })
        : entry.kind === 'flaky'
          ? t('history.flakyHelp')
          : '';

  return (
    <div className="tests-flaky-entry">
      <div className="tests-flaky-head">
        <strong>{entry.flow}</strong>
        <span className={`tests-pill ${chip.tone}`}>{chip.text}</span>
        <span className="spacer" />
        <span className="muted small">{where}</span>
      </div>
      {entry.trail.length > 1 ? <Trail large marks={entry.trail} label={trailLabel(entry.flow, entry.trail)} /> : null}
      {why ? <p className="muted small">{why}</p> : null}
    </div>
  );
}

/** The commits between a flow's last pass and the run where it began to fail, in the window's own dialog. */
function CompareDialog({ entry, onClose }: { readonly entry: FlakyFlow; readonly onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [commits, setCommits] = useState<readonly CommitLine[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    window.fluxon.tests.compare(entry.lastPass!, entry.failingCommit!).then(setCommits, (failed: unknown) => setProblem(message(failed)));
  }, [entry]);

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      className="confirm tests-dialog wide"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h3>{t('compare.title', { flow: entry.flow, from: entry.lastPass ?? '', to: entry.failingCommit ?? '' })}</h3>
      {problem ? (
        <p className="problem small">{problem}</p>
      ) : commits === null ? (
        <p className="muted small">{t('compare.reading')}</p>
      ) : commits.length === 0 ? (
        <p className="muted small">{t('compare.none')}</p>
      ) : (
        <ul className="tests-commits">
          {commits.map((commit) => (
            <li key={commit.hash}>
              <span className="mono muted">{commit.hash}</span> {commit.subject}
            </li>
          ))}
        </ul>
      )}
      <div className="confirm-actions">
        <button type="button" className="secondary" onClick={close}>
          {t('compare.close')}
        </button>
      </div>
    </dialog>
  );
}
