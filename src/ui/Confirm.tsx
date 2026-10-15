import { useEffect, useRef, useState } from 'react';

import { common } from './text.ts';
import './confirm.css';

/**
 * The window's own confirm, in place of `window.confirm` (2026-10-15).
 *
 * WHY NOT THE BROWSER'S
 *   On Windows, Electron's native confirm leaves the page unable to take focus once it
 *   closes: after deleting runs on the GitHub tab, its workflow and status selects would
 *   not open and Refresh did nothing, while the tabs, which take a plain click, still
 *   switched. Only blurring and refocusing the window brought it back. A dialog drawn
 *   by the page never takes focus away from it, so there is nothing to lose.
 *
 * One layer, mounted once in `App` like the popover, answers `askConfirm` from anywhere;
 * a second ask while one is open is refused (false) rather than queued behind it.
 */
type Ask = (text: string, danger: boolean) => Promise<boolean>;

let ask: Ask | null = null;

/** Asks the person to confirm `text`; true only when they press the action. */
export function askConfirm(text: string, options: { danger?: boolean } = {}): Promise<boolean> {
  return ask ? ask(text, options.danger ?? true) : Promise.resolve(false);
}

export function ConfirmLayer() {
  const [open, setOpen] = useState<{ text: string; danger: boolean; resolve: (yes: boolean) => void } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    ask = (text, danger) =>
      new Promise((resolve) => {
        setOpen((current) => {
          if (current) {
            resolve(false);

            return current;
          }

          return { text, danger, resolve };
        });
      });

    return () => {
      ask = null;
    };
  }, []);

  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      action.current?.focus();
    }
  }, [open]);

  const answer = (yes: boolean) => {
    dialog.current?.close();
    open?.resolve(yes);
    setOpen(null);
  };

  return (
    <dialog
      ref={dialog}
      className="confirm"
      // Escape closes a modal dialog by itself; it is a no.
      onCancel={(event) => {
        event.preventDefault();
        answer(false);
      }}
    >
      {open && (
        <>
          <p className="confirm-text">{open.text}</p>
          <div className="confirm-actions">
            <button type="button" className="secondary" onClick={() => answer(false)}>
              {common('confirm.cancel')}
            </button>
            <button ref={action} type="button" className={open.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>
              {common('confirm.ok')}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
