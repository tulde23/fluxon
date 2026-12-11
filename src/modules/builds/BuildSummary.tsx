/**
 * The console's Summary (2026-12-11): a build's story (buildStory.ts) instead of its lines. Why
 * it failed first, then its errors, each with its file and line and Show in log; its steps down
 * a timeline with their time and the milestones each reached; what it made; and its warnings,
 * folded. Log is the raw lines, one switch away in the console's head.
 */
import { type ReactNode, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import type { BuildStory, StoryProblem, StoryStep } from './buildStory.ts';
import '../../ui/summary.css';

const t = createT(buildsText);

/** Errors shown before "Show all". */
const FirstErrors = 5;

/** A length of time: `42s`, `6:12`, `1:02:05`. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }

  return minutes > 0 ? `${minutes}:${String(rest).padStart(2, '0')}` : `${rest}s`;
}

/** The file's last two parts: enough to know it, short enough for a chip. */
const shortFile = (file: string): string => file.replace(/\\/g, '/').split('/').slice(-2).join('/');

function StepMark({ status }: { readonly status: StoryStep['status'] }) {
  if (status === 'running') {
    return <FluxSpinner size={14} className="summary-mark" />;
  }

  return (
    <span className={`summary-mark ${status}`} aria-hidden="true">
      {status === 'done' ? '✓' : status === 'failed' ? '✕' : '■'}
    </span>
  );
}

function Problem({ problem, onShowLine }: { readonly problem: StoryProblem; readonly onShowLine: (index: number) => void }) {
  return (
    <li className={`summary-problem ${problem.severity}`}>
      <div className="summary-problem-head">
        <span className="summary-problem-message mono">{problem.message}</span>
        {problem.count > 1 ? <span className="summary-chip">{t('console.summary.times', { count: problem.count })}</span> : null}
      </div>
      <div className="summary-problem-where small">
        {problem.file ? (
          <span className="summary-chip mono" data-tip={problem.file}>
            {shortFile(problem.file)}
            {problem.line ? `:${problem.line}` : ''}
          </span>
        ) : null}
        {problem.step ? <span className="muted">{t('console.summary.inStep', { step: problem.step })}</span> : null}
        <span className="spacer" />
        <button type="button" className="link small" onClick={() => onShowLine(problem.index)}>
          {t('console.summary.showInLog')}
        </button>
      </div>
      {problem.details.length > 0 ? <pre className="summary-problem-details mono">{problem.details.join('\n')}</pre> : null}
    </li>
  );
}

export function BuildSummary({
  story,
  now,
  lead,
  onShowLine,
}: {
  readonly story: BuildStory;
  readonly now: number;

  /** What goes first: why it failed, when it did. */
  readonly lead?: ReactNode;
  readonly onShowLine: (index: number) => void;
}) {
  const [allErrors, setAllErrors] = useState(false);
  const errors = allErrors ? story.errors : story.errors.slice(0, FirstErrors);

  return (
    <div className="summary">
      {lead}

      {story.errors.length > 0 ? (
        <section className="summary-section" aria-label={t('console.summary.errors', { count: story.errors.length })}>
          <h3>{t('console.summary.errors', { count: story.errors.length })}</h3>
          <ul className="summary-problems">
            {errors.map((problem) => (
              <Problem key={problem.index} problem={problem} onShowLine={onShowLine} />
            ))}
          </ul>
          {story.errors.length > FirstErrors ? (
            <button type="button" className="link small" onClick={() => setAllErrors(!allErrors)}>
              {allErrors ? t('console.summary.fewer') : t('console.summary.all', { count: story.errors.length })}
            </button>
          ) : null}
        </section>
      ) : null}

      <section className="summary-section" aria-label={t('console.summary.steps')}>
        <h3>{t('console.summary.steps')}</h3>
        {story.steps.length === 0 ? <p className="muted small">{t('console.summary.noSteps')}</p> : null}
        <ol className="summary-steps">
          {story.steps.map((step) => {
            const end = step.endAt ?? (step.status === 'running' ? now : undefined);

            return (
              <li key={step.index} className={`summary-step ${step.status}`}>
                <div className="summary-step-head">
                  <StepMark status={step.status} />
                  <button type="button" className="summary-step-name" onClick={() => onShowLine(step.index)} data-tip={t('console.summary.showInLog')}>
                    {step.name || t('console.summary.before')}
                  </button>
                  {step.errors > 0 ? <span className="summary-chip error">{t('console.summary.errorCount', { count: step.errors })}</span> : null}
                  {step.warnings > 0 ? <span className="summary-chip warning">{t('console.summary.warningCount', { count: step.warnings })}</span> : null}
                  <span className="spacer" />
                  <span className="muted small summary-step-time">{step.at !== undefined && end !== undefined ? span(end - step.at) : ''}</span>
                </div>
                {step.milestones.length > 0 ? (
                  <ul className="summary-milestones">
                    {step.milestones.map((milestone) => (
                      <li key={milestone.index}>
                        <button type="button" className={`summary-milestone ${milestone.tone}`} onClick={() => onShowLine(milestone.index)}>
                          {milestone.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>

      {story.outputs.length > 0 ? (
        <section className="summary-section" aria-label={t('console.summary.outputs')}>
          <h3>{t('console.summary.outputs')}</h3>
          <ul className="summary-outputs">
            {story.outputs.map((output) => (
              <li key={output.index} className="mono small">
                {output.path}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {story.warnings.length > 0 ? (
        <details className="summary-section summary-warnings">
          <summary>
            <h3>{t('console.summary.warnings', { count: story.warnings.length })}</h3>
          </summary>
          <ul className="summary-problems">
            {story.warnings.map((problem) => (
              <Problem key={problem.index} problem={problem} onShowLine={onShowLine} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
