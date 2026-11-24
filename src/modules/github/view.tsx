import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';

import githubText from '../../../locales/en-US/github.json';
import { createT } from '../../shared/i18n.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import {
  type Answer,
  type DeleteFailure,
  MaxDeleteBatch,
  type Pull,
  type Run,
  type RunStatusFilter,
  RunStatusFilters,
  type Who,
  type Workflow,
} from './api.ts';
import { createLatest, selectRange } from './model.ts';
import { durationWords, problemWords } from './words.ts';
import './github.css';

const t = createT(githubText);

type Failure = Extract<Answer<unknown>, { ok: false }>;

type Section = 'runs' | 'pulls';

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : '');

/** A run's state as a coloured word: green done, red failed, amber still going. */
const tone = (state: Run['state']): string =>
  state === 'success'
    ? 'ok'
    : state === 'failure' || state === 'timed_out' || state === 'startup_failure'
      ? 'missing'
      : state === 'queued' || state === 'in_progress' || state === 'waiting' || state === 'pending' || state === 'requested'
        ? 'warn'
        : '';

function Problem({ failure }: { readonly failure: Failure }) {
  return <p className="problem github-problem">{problemWords(t, failure)}</p>;
}

/**
 * Runs, newest first, a page at a time, with checkboxes for the completed ones and one
 * Delete for what is ticked.
 *
 * `epoch` is the account: it moves when Settings saves another, and everything loaded
 * or in flight under the old one is dropped (`createLatest`), so a slow answer for the
 * previous account cannot land on top of the new account's list.
 */
function Runs({ epoch, onWho }: { readonly epoch: number; readonly onWho: (who: Who) => void }) {
  const [runs, setRuns] = useState<readonly Run[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [workflows, setWorkflows] = useState<readonly Workflow[]>([]);
  const [workflowId, setWorkflowId] = useState<number | undefined>(undefined);
  const [status, setStatus] = useState<RunStatusFilter | undefined>(undefined);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ deleted: number; failed: readonly DeleteFailure[] } | null>(null);
  const [repo, setRepo] = useState('');

  const latest = useRef(createLatest());
  const workflowsLatest = useRef(createLatest());
  const epochRef = useRef(epoch);

  epochRef.current = epoch;

  const load = useCallback(
    async (nextPage: number) => {
      const ticket = latest.current.begin();

      setLoading(true);
      setError(null);

      try {
        const answer = await window.fluxon.github.runs({ page: nextPage, workflowId, status });

        if (!latest.current.isCurrent(ticket)) {
          return;
        }

        if (!answer.ok) {
          setFailure(answer);
          setRepo(answer.repo);
          setRuns([]);

          return;
        }

        setFailure(null);
        setRepo(answer.who.repo);
        onWho(answer.who);
        setRuns((before) => (nextPage === 1 ? answer.value.runs : [...before, ...answer.value.runs.filter((run) => !before.some((had) => had.id === run.id))]));
        setTotal(answer.value.total);
        setPage(nextPage);
        setHasMore(answer.value.hasMore);
      } catch (caught) {
        if (latest.current.isCurrent(ticket)) {
          setError(message(caught));
        }
      } finally {
        if (latest.current.isCurrent(ticket)) {
          setLoading(false);
        }
      }
    },
    [workflowId, status, onWho],
  );

  // A new account or filter starts again from page one, with nothing ticked.
  useEffect(() => {
    latest.current.invalidate();
    setRuns([]);
    setSelected(new Set());
    setAnchor(null);
    setOutcome(null);
    void load(1);
  }, [load, epoch]);

  useEffect(() => {
    const ticket = workflowsLatest.current.begin();

    window.fluxon.github.workflows().then(
      (answer) => {
        if (workflowsLatest.current.isCurrent(ticket)) {
          setWorkflows(answer.ok ? answer.value : []);
        }
      },
      () => undefined,
    );
  }, [epoch]);

  const deletable = useMemo(() => new Set(runs.filter((run) => run.deletable).map((run) => run.id)), [runs]);
  const order = useMemo(() => runs.map((run) => run.id), [runs]);
  const chosen = [...selected].filter((id) => deletable.has(id));
  const allChosen = deletable.size > 0 && chosen.length === deletable.size;

  const toggle = (run: Run, event: MouseEvent<HTMLInputElement>) => {
    const on = !selected.has(run.id);

    setSelected(selectRange(order, deletable, selected, event.shiftKey ? anchor : null, run.id, on));
    setAnchor(run.id);
  };

  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(deletable));

  const remove = async () => {
    const ids = chosen;
    const confirmText = ids.length === 1 ? t('runs.confirmOne', { repo }) : t('runs.confirmOther', { count: ids.length, repo });

    if (ids.length === 0 || !(await askConfirm(confirmText))) {
      return;
    }

    const started = epochRef.current;
    const deleted: number[] = [];
    const failed: DeleteFailure[] = [];

    setDeleting(ids.length);
    setOutcome(null);
    setError(null);

    try {
      // Main takes at most a batch per call; a bigger selection goes in turns.
      for (let index = 0; index < ids.length; index += MaxDeleteBatch) {
        const answer = await window.fluxon.github.deleteRuns(ids.slice(index, index + MaxDeleteBatch));

        if (!answer.ok) {
          setFailure(answer);
          break;
        }

        deleted.push(...answer.value.deleted);
        failed.push(...answer.value.failed);
      }
    } catch (caught) {
      setError(message(caught));
    } finally {
      setDeleting(0);
    }

    // Made as the account that was current when it started; a switch since then has
    // already replaced this list, so only the outcome would be misleading to draw.
    if (epochRef.current !== started) {
      return;
    }

    const gone = new Set(deleted);

    setRuns((before) => before.filter((run) => !gone.has(run.id)));
    setTotal((before) => Math.max(0, before - gone.size));
    setSelected((before) => new Set([...before].filter((id) => !gone.has(id))));
    setOutcome({ deleted: deleted.length, failed });
  };

  return (
    <div className="github-section">
      <div className="github-toolbar">
        <label className="row">
          <span className="muted small">{t('runs.workflow')}</span>
          <select value={workflowId ?? ''} onChange={(event) => setWorkflowId(event.target.value ? Number(event.target.value) : undefined)}>
            <option value="">{t('runs.allWorkflows')}</option>
            {workflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.name}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <span className="muted small">{t('runs.status')}</span>
          <select value={status ?? ''} onChange={(event) => setStatus((event.target.value || undefined) as RunStatusFilter | undefined)}>
            <option value="">{t('runs.allStatuses')}</option>
            {RunStatusFilters.map((filter) => (
              <option key={filter} value={filter}>
                {t(`runs.filters.${filter}`)}
              </option>
            ))}
          </select>
        </label>
        <span className="grow muted small">{!failure && runs.length > 0 && t('runs.count', { shown: runs.length, total })}</span>
        {chosen.length > 0 && <span className="small">{t('runs.selected', { count: chosen.length })}</span>}
        <IconButton
          tone="danger"
          showLabel
          label={deleting > 0 ? t('runs.deleting', { count: deleting }) : t('runs.delete')}
          hint={t('runs.deleteHint')}
          path={Glyphs.trash}
          disabled={chosen.length === 0 || deleting > 0}
          onClick={() => void remove()}
        />
      </div>

      {failure && <Problem failure={failure} />}
      {error && <p className="problem">{common('error', { error })}</p>}
      {outcome && (
        <div className={`github-outcome ${outcome.failed.length > 0 ? 'bad' : 'good'}`}>
          {outcome.deleted > 0 && <p>{outcome.deleted === 1 ? t('runs.deletedOne') : t('runs.deletedOther', { count: outcome.deleted })}</p>}
          {outcome.failed.length > 0 && (
            <>
              <p>{t('runs.failedHeading', { count: outcome.failed.length })}</p>
              <ul>
                {outcome.failed.map((failed) => (
                  <li key={failed.id}>{t('runs.failedLine', { id: failed.id, detail: failed.detail })}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {!failure && (
        <div className="github-table-wrap">
          <table className="github-table">
            <thead>
              <tr>
                <th className="check">
                  <input
                    type="checkbox"
                    aria-label={t('runs.selectAll')}
                    data-tip={t('runs.selectAll')}
                    checked={allChosen}
                    disabled={deletable.size === 0 || deleting > 0}
                    onChange={toggleAll}
                  />
                </th>
                <th>{t('runs.columns.workflow')}</th>
                <th>{t('runs.columns.title')}</th>
                <th>{t('runs.columns.branch')}</th>
                <th>{t('runs.columns.event')}</th>
                <th>{t('runs.columns.state')}</th>
                <th>{t('runs.columns.started')}</th>
                <th>{t('runs.columns.duration')}</th>
                <th aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className={selected.has(run.id) ? 'selected' : undefined}>
                  <td className="check">
                    <input
                      type="checkbox"
                      aria-label={t('runs.select', { number: run.runNumber })}
                      data-tip={run.deletable ? undefined : t('runs.notDeletable')}
                      checked={selected.has(run.id)}
                      disabled={!run.deletable || deleting > 0}
                      onChange={() => undefined}
                      onClick={(event) => toggle(run, event)}
                    />
                  </td>
                  <td className="nowrap">{run.workflow}</td>
                  <td className="title">
                    <span className="clip" data-tip={run.title}>
                      {run.title}
                    </span>
                    <span className="muted small">
                      {t('runs.number', { number: run.runNumber })}
                      {run.attempt > 1 && ` · ${t('runs.attempt', { attempt: run.attempt })}`}
                    </span>
                  </td>
                  <td>
                    <code className="clip" data-tip={run.branch ?? undefined}>
                      {run.branch}
                    </code>
                  </td>
                  <td>
                    <code>{run.event}</code>
                  </td>
                  <td>
                    <span className={`badge ${tone(run.state)}`}>{t(`runs.states.${run.state}`)}</span>
                  </td>
                  <td className="nowrap small">{when(run.startedAt)}</td>
                  <td className="nowrap small">{run.durationS === null ? '' : durationWords(t, run.durationS)}</td>
                  <td>
                    {run.url && (
                      <a className="github-open" href={run.url} target="_blank" rel="noreferrer" aria-label={t('open')} data-tip={t('open')}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={Glyphs.open} />
                        </svg>
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && runs.length === 0 && <p className="muted github-empty">{t('runs.none')}</p>}
          {loading && (
            <p className="muted github-empty github-loading">
              <FluxSpinner size={18} />
              {t('loading')}
            </p>
          )}
          {!loading && hasMore && (
            <div className="github-more">
              <IconButton showLabel label={t('runs.loadMore')} path={Glyphs.follow} onClick={() => void load(page + 1)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Open pull requests with Merge on each, offered only when GitHub says it merges
 * (`mergeVerdict`); main judges again before merging, and pins the merge to the head
 * shown here.
 */
function Pulls({ epoch, onWho }: { readonly epoch: number; readonly onWho: (who: Who) => void }) {
  const [pulls, setPulls] = useState<readonly Pull[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState<number | null>(null);
  const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);
  const latest = useRef(createLatest());
  const epochRef = useRef(epoch);

  epochRef.current = epoch;

  const load = useCallback(async () => {
    const ticket = latest.current.begin();

    setLoading(true);
    setError(null);

    try {
      const answer = await window.fluxon.github.pulls();

      if (!latest.current.isCurrent(ticket)) {
        return;
      }

      if (answer.ok) {
        setFailure(null);
        setPulls(answer.value);
        onWho(answer.who);
      } else {
        setFailure(answer);
        setPulls(null);
      }
    } catch (caught) {
      if (latest.current.isCurrent(ticket)) {
        setError(message(caught));
      }
    } finally {
      if (latest.current.isCurrent(ticket)) {
        setLoading(false);
      }
    }
  }, [onWho]);

  useEffect(() => {
    latest.current.invalidate();
    setPulls(null);
    setNote(null);
    void load();
  }, [load, epoch]);

  const merge = async (pull: Pull) => {
    if (!(await askConfirm(t('pulls.confirm', { number: pull.number, title: pull.title, base: pull.base })))) {
      return;
    }

    const started = epochRef.current;

    setMerging(pull.number);
    setNote(null);
    setError(null);

    try {
      const answer = await window.fluxon.github.merge(pull.number, pull.sha);

      if (epochRef.current !== started) {
        return;
      }

      if (!answer.ok) {
        setFailure(answer);

        return;
      }

      const { merged, verdict, detail } = answer.value;
      const reason = detail || (verdict ? t(`pulls.verdicts.${verdict}`, { base: pull.base }) : '');

      setNote(merged ? { good: true, text: t('pulls.merged', { number: pull.number }) } : { good: false, text: t('pulls.refused', { number: pull.number, reason }) });
    } catch (caught) {
      setError(message(caught));
    } finally {
      setMerging(null);
    }

    if (epochRef.current === started) {
      void load();
    }
  };

  return (
    <div className="github-section">
      <div className="github-toolbar">
        <span className="grow muted small">{pulls && t('pulls.count', { count: pulls.length })}</span>
      </div>

      {failure && <Problem failure={failure} />}
      {error && <p className="problem">{common('error', { error })}</p>}
      {note && <div className={`github-outcome ${note.good ? 'good' : 'bad'}`}><p>{note.text}</p></div>}

      {!failure && (
        <div className="github-table-wrap">
          <table className="github-table">
            <thead>
              <tr>
                <th>{t('pulls.columns.number')}</th>
                <th>{t('pulls.columns.title')}</th>
                <th>{t('pulls.columns.branches')}</th>
                <th>{t('pulls.columns.author')}</th>
                <th>{t('pulls.columns.checks')}</th>
                <th>{t('pulls.columns.mergeable')}</th>
                <th>{t('pulls.columns.updated')}</th>
                <th aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {(pulls ?? []).map((pull) => (
                <tr key={pull.number}>
                  <td className="nowrap">{pull.number}</td>
                  <td className="title">
                    <span className="clip" data-tip={pull.title}>
                      {pull.title}
                    </span>
                    <span className="muted small">
                      {pull.draft && <span className="badge">{t('pulls.draft')}</span>} {t('pulls.created', { when: when(pull.createdAt) })}
                    </span>
                  </td>
                  <td>
                    <code className="clip" data-tip={t('pulls.branches', { head: pull.head, base: pull.base })}>
                      {t('pulls.branches', { head: pull.head, base: pull.base })}
                    </code>
                  </td>
                  <td className="nowrap">{pull.author}</td>
                  <td>
                    <span className={`badge ${pull.checks === 'passing' ? 'ok' : pull.checks === 'failing' ? 'missing' : pull.checks === 'pending' ? 'warn' : ''}`}>
                      {t(`pulls.checks.${pull.checks}`)}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`badge ${pull.verdict === 'ready' ? 'ok' : pull.verdict === 'checking' || pull.verdict === 'draft' ? '' : 'missing'}`}
                      data-tip={t(`pulls.verdicts.${pull.verdict}`, { base: pull.base })}
                    >
                      {t(`pulls.verdictShort.${pull.verdict}`)}
                    </span>
                  </td>
                  <td className="nowrap small">{when(pull.updatedAt)}</td>
                  <td className="nowrap github-actions">
                    <IconButton
                      tone="primary"
                      label={merging === pull.number ? t('pulls.merging', { number: pull.number }) : t('pulls.merge')}
                      hint={pull.verdict === 'ready' ? t('pulls.mergeHint', { base: pull.base }) : t(`pulls.verdicts.${pull.verdict}`, { base: pull.base })}
                      path={Glyphs.merge}
                      spinning={merging === pull.number}
                      disabled={pull.verdict !== 'ready' || merging !== null}
                      onClick={() => void merge(pull)}
                    />
                    {pull.url && (
                      <a className="github-open" href={pull.url} target="_blank" rel="noreferrer" aria-label={t('open')} data-tip={t('open')}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={Glyphs.open} />
                        </svg>
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && pulls?.length === 0 && <p className="muted github-empty">{t('pulls.none')}</p>}
          {loading && (
            <p className="muted github-empty github-loading">
              <FluxSpinner size={18} />
              {t('loading')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The GitHub tab (2026-10-15): the repository's Actions runs, to clear out in bulk, and
 * its open pull requests, to merge. Everything goes through gh in the main process as
 * the account chosen in Settings, which the header names, so a switch is visible.
 * Saving another account in Settings reloads both lists at once (`settings:changed`).
 */
function GitHub() {
  const [section, setSection] = useState<Section>('runs');
  const [epoch, setEpoch] = useState(0);
  const [who, setWho] = useState<Who | null>(null);

  useEffect(
    () =>
      window.fluxon.events.on('settings.changed', ({ keys }) => {
        if (keys.includes('githubAccount') || keys.includes('repo')) {
          setWho(null);
          setEpoch((before) => before + 1);
        }
      }),
    [],
  );

  // Only a successful answer names the account; a switch clears it until one arrives.
  const onWho = useCallback((next: Who) => setWho(next), []);

  return (
    <div className="github">
      <header className="github-header">
        <div className="github-switch" role="tablist">
          {(['runs', 'pulls'] as const).map((id) => (
            <button key={id} role="tab" aria-selected={section === id} className={section === id ? 'active' : undefined} onClick={() => setSection(id)}>
              {t(`views.${id}`)}
            </button>
          ))}
        </div>
        <span className="grow" />
        {who && (
          <span className="github-who small" data-tip={t(`source.${who.source}`, { repo: who.repo })}>
            {t('as', { repo: who.repo, account: who.account })}
          </span>
        )}
        <IconButton label={t('refresh')} path={Glyphs.refresh} onClick={() => setEpoch((before) => before + 1)} />
      </header>
      <div hidden={section !== 'runs'} className="github-pane">
        <Runs epoch={epoch} onWho={onWho} />
      </div>
      <div hidden={section !== 'pulls'} className="github-pane">
        <Pulls epoch={epoch} onWho={onWho} />
      </div>
    </div>
  );
}

/** The Octocat's silhouette is a brand; a branch merging back is what the tab does. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6" cy="5" r="2.5" />
    <circle cx="6" cy="19" r="2.5" />
    <circle cx="18" cy="12" r="2.5" />
    <path d="M6 7.5v9M6 7.5c0 3 3 4.5 9.5 4.5" />
  </svg>
);

export const githubView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: GitHub,
};
