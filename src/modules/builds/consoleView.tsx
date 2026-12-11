import { memo } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { isOrbRecipe, type Job, stepName } from './api.ts';
import type { ConsoleChunk, ConsoleLog } from './consoleLog.ts';
import { projectJobTitle } from './ProjectRecipes.tsx';

const t = createT(buildsText);

/** A job as the window holds it: its lines are a chunked log (consoleLog.ts), not an array. */
export type ViewJob = Job & { readonly log: ConsoleLog };

/**
 * One chunk of a console. Memoised on the chunk, which never changes once full, so a
 * batch re-renders only the last one; `content-visibility` in builds.css lets the
 * browser skip laying out and painting the chunks scrolled out of view.
 */
export const ConsoleChunkView = memo(function ConsoleChunkView({ chunk }: { chunk: ConsoleChunk }) {
  return (
    <div className="console-chunk" data-seq={chunk.seq}>
      {chunk.lines.map((line, index) => (
        <div key={index} className={`console-line tone-${line.tone}`}>
          {line.head ? (
            <>
              <span className="step-head">{line.text.slice(0, line.head)}</span>
              <span className="step-rest">{line.text.slice(line.head)}</span>
            </>
          ) : (
            line.text
          )}
        </div>
      ))}
    </div>
  );
});

/** A lane's newest line, so each build says where it is without opening its console. */
export function lastLine(log: ConsoleLog): string {
  for (let chunk = log.chunks.length - 1; chunk >= 0; chunk -= 1) {
    const lines = log.chunks[chunk]!.lines;

    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const text = lines[index]!.text.trim();

      if (text) {
        return text.length > 140 ? `${text.slice(0, 140)}…` : text;
      }
    }
  }

  return '';
}

/** Each chunk's steps, worked out once: a full chunk never changes, so its answer never does. */
const chunkSteps = new WeakMap<ConsoleChunk, { readonly count: number; readonly last?: string; readonly size: number }>();

/** How many steps a job's log has announced, and the newest (api.ts `stepName`). */
export function stepOf(log: ConsoleLog): { readonly count: number; readonly last?: string } {
  let count = 0;
  let last: string | undefined;

  for (const chunk of log.chunks) {
    let found = chunkSteps.get(chunk);

    if (!found || found.size !== chunk.lines.length) {
      let here = 0;
      let newest: string | undefined;

      for (const line of chunk.lines) {
        const step = stepName(line.text);

        if (step) {
          here += 1;
          newest = step;
        }
      }

      found = { count: here, ...(newest ? { last: newest } : {}), size: chunk.lines.length };
      chunkSteps.set(chunk, found);
    }

    count += found.count;
    last = found.last ?? last;
  }

  return { count, ...(last ? { last } : {}) };
}

/** A length of time as a clock reads it: `0:42`, `6:12`, `1:02:05`. */
export function clock(from: string, to?: string): string {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, '0');

  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** A time of day, `10:21`. */
export const hhmm = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** When, as the History table says it: `Today 10:21`, `Yesterday 17:52`, `Dec 8 16:40`. */
export function when(iso: string): string {
  const date = new Date(iso);
  const day = (offset: number) => {
    const other = new Date();

    other.setDate(other.getDate() - offset);

    return other.toDateString() === date.toDateString();
  };

  if (day(0)) {
    return t('page.today', { time: hhmm(iso) });
  }

  if (day(1)) {
    return t('page.yesterday', { time: hhmm(iso) });
  }

  return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${hhmm(iso)}`;
}

/** When, shorter, for an output: `10:21`, `yesterday`, `Dec 8`. */
export function whenShort(iso: string): string {
  const date = new Date(iso);
  const yesterday = new Date();

  yesterday.setDate(yesterday.getDate() - 1);

  return date.toDateString() === new Date().toDateString()
    ? hhmm(iso)
    : date.toDateString() === yesterday.toDateString()
      ? t('page.yesterdayShort')
      : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** A job's name: an `orb` recipe's, or `app · variant` for one from fluxon.yaml. */
export const jobTitle = (job: Job): string => (isOrbRecipe(job.recipe) ? t(`recipes.${job.recipe}.label`) : projectJobTitle(job.run));
