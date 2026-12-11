import { useMemo, useState } from 'react';

import { logStory, type LogProblem, type NumberedEntry } from '../logStory.ts';
import { t } from './shared.tsx';
import '../../../ui/summary.css';

/** Errors shown before "Show all". */
const FirstErrors = 6;

/**
 * The Logs tool's Summary (2026-12-11), beside its lines as a build's is beside its log: crashes,
 * restarts, errors and warnings counted once each, the busiest tags. Every item's Show in log
 * finds its line (`onShowLine` with its `seq`); a tag opens the log narrowed to it.
 */
export function LogSummary({ entries, ownApp, onShowLine, onShowTag }: { entries: readonly NumberedEntry[]; ownApp: boolean; onShowLine: (seq: number) => void; onShowTag: (tag: string) => void }) {
  const story = useMemo(() => logStory(entries, ownApp), [entries, ownApp]);
  const [allErrors, setAllErrors] = useState(false);

  if (story.lines === 0) {
    return <p className="muted small">{t('logs.summary.none')}</p>;
  }

  const calm = story.crashes.length === 0 && story.errors.length === 0;
  const errors = allErrors ? story.errors : story.errors.slice(0, FirstErrors);

  return (
    <div className="summary log-summary">
      <p className="small muted">
        {t('logs.summary.span', { count: story.lines, from: story.from, to: story.to })}
        {calm ? ` ${t('logs.summary.calm')}` : ''}
      </p>

      {story.crashes.length > 0 ? (
        <section className="summary-section">
          <h3>{t('logs.summary.crashes', { count: story.crashes.length })}</h3>
          <ul className="summary-problems">
            {story.crashes.map((crash) => (
              <li key={crash.seq} className="summary-problem error">
                <div className="summary-problem-head">
                  <span className="summary-chip error">{t(`logs.summary.kinds.${crash.kind}`)}</span>
                  <span className="summary-problem-message mono">{crash.title}</span>
                </div>
                <div className="summary-problem-where small">
                  <span className="muted mono">{crash.at}</span>
                  <span className="spacer" />
                  <button type="button" className="link small" onClick={() => onShowLine(crash.seq)}>
                    {t('logs.summary.showInLog')}
                  </button>
                </div>
                {crash.details.length > 0 ? <pre className="summary-problem-details mono">{crash.details.join('\n')}</pre> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {story.restarts.length > 0 ? (
        <section className="summary-section">
          <h3>{t('logs.summary.restarts', { count: story.restarts.length })}</h3>
          <ul className="summary-problems">
            {story.restarts.map((restart) => (
              <li key={restart.seq} className="summary-problem warning">
                <div className="summary-problem-where small">
                  <span className="mono">{restart.at}</span>
                  <span className="muted">{t('logs.summary.pid', { from: restart.from, to: restart.to })}</span>
                  <span className="spacer" />
                  <button type="button" className="link small" onClick={() => onShowLine(restart.seq)}>
                    {t('logs.summary.showInLog')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {story.errors.length > 0 ? (
        <section className="summary-section">
          <h3>{t('logs.summary.errors', { count: story.errors.length })}</h3>
          <ul className="summary-problems">
            {errors.map((problem) => (
              <Problem key={problem.seq} problem={problem} severity="error" onShowLine={onShowLine} />
            ))}
          </ul>
          {story.errors.length > FirstErrors ? (
            <button type="button" className="link small" onClick={() => setAllErrors(!allErrors)}>
              {allErrors ? t('logs.summary.fewer') : t('logs.summary.all', { count: story.errors.length })}
            </button>
          ) : null}
        </section>
      ) : null}

      {story.warnings.length > 0 ? (
        <details className="summary-section summary-warnings">
          <summary>{t('logs.summary.warnings', { count: story.warnings.length })}</summary>
          <ul className="summary-problems">
            {story.warnings.map((problem) => (
              <Problem key={problem.seq} problem={problem} severity="warning" onShowLine={onShowLine} />
            ))}
          </ul>
        </details>
      ) : null}

      {story.tags.length > 0 ? (
        <section className="summary-section">
          <h3>{t('logs.summary.tags')}</h3>
          <div className="tag-chips">
            {story.tags.map(({ tag, count }) => (
              <button key={tag} type="button" className="tag-chip" data-tip={t('logs.summary.tagHint')} onClick={() => onShowTag(tag)}>
                {tag}
                <span className="tag-count">{count}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function Problem({ problem, severity, onShowLine }: { problem: LogProblem; severity: 'error' | 'warning'; onShowLine: (seq: number) => void }) {
  return (
    <li className={`summary-problem ${severity}`}>
      <div className="summary-problem-head">
        <span className="summary-problem-message mono">{problem.message}</span>
        {problem.count > 1 ? <span className="summary-chip">{t('logs.summary.times', { count: problem.count })}</span> : null}
      </div>
      <div className="summary-problem-where small">
        <span className="summary-chip mono">{problem.tag}</span>
        <span className="muted mono">{problem.count > 1 && problem.first !== problem.last ? `${problem.first} – ${problem.last}` : problem.first}</span>
        <span className="spacer" />
        <button type="button" className="link small" onClick={() => onShowLine(problem.seq)}>
          {t('logs.summary.showInLog')}
        </button>
      </div>
    </li>
  );
}
