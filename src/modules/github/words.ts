/**
 * The GitHub tab's sentences that the window and the CLI share. Each passes its own `t`
 * over github.json, so this imports the text's type and nothing else, and stays
 * loadable under Node's type stripping (see settings/words.ts).
 */
import type GitHub from '../../../locales/en-US/github.json';
import type { Translate } from '../../shared/i18n.ts';
import type { Answer } from './api.ts';

type T = Translate<typeof GitHub>;

type Failure = Extract<Answer<unknown>, { ok: false }>;

/** Why the tab has nothing to show, and what to run about it. */
export function problemWords(t: T, failure: Failure): string {
  const values = {
    account: failure.account ?? '',
    repo: failure.repo,
    accounts: (failure.accounts ?? []).join(', '),
    detail: failure.detail ?? '',
  };

  return t(`problems.${failure.problem}`, values);
}

/** "42s", "1m 57s", "2h 5m". */
export function durationWords(t: T, seconds: number): string {
  if (seconds < 60) {
    return t('duration.seconds', { s: seconds });
  }

  if (seconds < 3600) {
    return t('duration.minutes', { m: Math.floor(seconds / 60), s: seconds % 60 });
  }

  return t('duration.hours', { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60) });
}
