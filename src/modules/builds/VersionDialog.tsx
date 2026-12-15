import { useEffect, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { message } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { VersionChange } from './api.ts';
import { compareAppVersions, isAppVersion, nextAppVersion } from './recipes.ts';
import '../../ui/confirm.css';

const t = createT(buildsText);

/**
 * Raises the app version (2026-10-31), after build 89 was archived at 1.0.1 a week after
 * Apple approved 1.0.1 and refused twice. Offers the next patch; main does the push and
 * moves both checkouts (`setVersion`), and what it did stays on screen until closed, since
 * "the Mac has work of its own" is something to act on, not to miss.
 *
 * The window's own `<dialog>`, for the reason `Confirm.tsx` gives.
 */
export function VersionDialog({ current, onClose }: { current: string; onClose: (changed: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(nextAppVersion(current) ?? '');
  const [state, setState] = useState<'editing' | 'working' | VersionChange>('editing');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();

    return () => dialog.current?.close();
  }, []);

  const submit = async () => {
    if (!isAppVersion(value)) {
      setProblem(t('version.invalid'));

      return;
    }

    if (isAppVersion(current) && compareAppVersions(value, current) <= 0) {
      setProblem(t('version.notHigher', { current }));

      return;
    }

    setProblem(null);
    setState('working');

    try {
      setState(await window.fluxon.builds.setVersion(value));
    } catch (error) {
      setState('editing');
      setProblem(message(error));
    }
  };

  const finished = typeof state === 'object';

  return (
    <dialog
      ref={dialog}
      className="confirm"
      onCancel={(event) => {
        event.preventDefault();

        if (state !== 'working') {
          onClose(finished);
        }
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();

          if (finished) {
            onClose(true);
          } else if (state === 'editing') {
            void submit();
          }
        }}
      >
        <p className="confirm-text">{t('version.title')}</p>
        {finished ? (
          <>
            <p className={state.ok ? 'muted small' : 'problem small'}>
              {!state.ok ? t('version.failed') : state.pullRequest ? t(state.pullRequest.autoMerge ? 'version.prAuto' : 'version.pr') : t('version.done')}
            </p>
            <pre className="address block small">{state.lines.join('\n')}</pre>
          </>
        ) : (
          <label className="stack">
            <span className="small muted">{t('version.field')}</span>
            <input
              className="field mono"
              value={value}
              disabled={state === 'working'}
              autoFocus
              onChange={(event) => setValue(event.target.value.trim())}
            />
            <span className="small muted">{state === 'working' ? t('version.working') : t('version.fieldHint', { current })}</span>
            {problem && <span className="problem small">{problem}</span>}
          </label>
        )}
        <div className="confirm-actions">
          {finished ? (
            <button type="submit" className="primary">
              {t('version.close')}
            </button>
          ) : (
            <>
              <button type="button" className="secondary" disabled={state === 'working'} onClick={() => onClose(false)}>
                {common('confirm.cancel')}
              </button>
              <button type="submit" className="primary" disabled={state === 'working'}>
                {t('version.submit', { version: value || '…' })}
              </button>
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}
