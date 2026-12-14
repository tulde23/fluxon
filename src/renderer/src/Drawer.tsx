import { type ReactNode, useEffect } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import { createT } from '../../shared/i18n.ts';

const t = createT(shellText);

/**
 * A panel that slides in from the right, over the module, for a closer look at
 * something the status bar summarises (2026-10-08). One component for every such
 * panel, so they open, close and look the same.
 *
 * Closes on its button, on Escape, and on a click outside it. Always mounted and
 * moved off screen when closed, so the slide runs both ways.
 */
export function Drawer({
  open,
  title,
  onClose,
  wide = false,
  children,
}: {
  readonly open: boolean;

  /** Twice the width, for a panel that holds a table (the Gradle daemons). */
  readonly wide?: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <>
      <div className={open ? 'drawer-scrim open' : 'drawer-scrim'} onClick={onClose} aria-hidden="true" />
      <aside className={['drawer', open ? 'open' : '', wide ? 'wide' : ''].filter(Boolean).join(' ')} aria-label={title} aria-hidden={!open} inert={!open}>
        <header className="drawer-head">
          <h2>{title}</h2>
          <button className="drawer-close" onClick={onClose} aria-label={t('drawer.close')} data-tip={t('drawer.close')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}
