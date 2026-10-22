import { useEffect, useRef } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { common } from '../../ui/text.ts';
import '../../ui/confirm.css';

const t = createT(buildsText);

/**
 * Asks for the Mac's login password when a signing recipe is run (2026-10-22).
 *
 * It was a field in the recipe's form, always there and easy to leave empty: Run then
 * refused, opened the form and pointed at the field, and the build waited on a second
 * press. Asked at Run, it cannot be forgotten, and nothing starts until it is given.
 *
 * The input is uncontrolled and read once on submit, so the password is never React
 * state; the dialog unmounts after either answer and the value goes with it. The window's
 * own `<dialog>`, for the reason `Confirm.tsx` gives.
 */
export function PasswordDialog({ title, onSubmit, onCancel }: { title: string; onSubmit: (password: string) => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();

    return () => dialog.current?.close();
  }, []);

  const submit = () => {
    const password = input.current?.value ?? '';

    if (!password) {
      input.current?.focus();

      return;
    }

    onSubmit(password);
  };

  return (
    <dialog
      ref={dialog}
      className="confirm"
      // Escape closes a modal dialog by itself; it is a cancel.
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="confirm-text">{title}</p>
        <label className="stack">
          <span className="small muted">{t('password')}</span>
          <input ref={input} className="field" type="password" autoComplete="off" />
          <span className="small muted">{t('passwordHint')}</span>
        </label>
        <div className="confirm-actions">
          <button type="button" className="secondary" onClick={onCancel}>
            {common('confirm.cancel')}
          </button>
          <button type="submit" className="primary">
            {t('passwordStart')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
