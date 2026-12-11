import { type ReactNode, useEffect, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { BranchPicker, switchBranchSaying } from '../../ui/BranchPicker.tsx';
import { askConfirm } from '../../ui/Confirm.tsx';
import { windowProject } from '../../ui/project.ts';

const t = createT(buildsText);

/**
 * This PC's code chip as a dropdown (2026-12-11): the chip shows the branch being built, and
 * opens the branch list under it, fetched each time it opens. Picking a branch asks in the
 * window's own confirm, then switches as the checkout panel does (ui/BranchPicker.tsx); what
 * came of it goes to `onSaid`. Escape or a click outside closes it.
 */
export function BranchMenu({ branch, disabled, children, onSaid }: { readonly branch: string; readonly disabled: boolean; readonly children: ReactNode; readonly onSaid: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [root, setRoot] = useState<{ readonly root: string; readonly name: string } | null>(null);
  const host = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void windowProject().then((project) => setRoot(project ? { root: project.root, name: project.name } : null));
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    const outside = (event: PointerEvent) => {
      if (host.current && !host.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        chip.current?.focus();
      }
    };

    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);

    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const pick = async (to: string, list: { readonly current: string | null; readonly defaultBranch: string }) => {
    setOpen(false);

    if (!root) {
      return;
    }

    try {
      const said = await switchBranchSaying(root, list.current, to, list.defaultBranch, (question) => askConfirm(question, { danger: false }));

      if (said) {
        onSaid(said);
      }
    } catch (failed) {
      onSaid(failed instanceof Error ? failed.message : String(failed));
    }
  };

  return (
    <span ref={host} className="builds-menu-host">
      <button
        ref={chip}
        type="button"
        className={open ? 'builds-code-chip switchable open' : 'builds-code-chip switchable'}
        aria-label={t('code.switchBranchOn', { branch })}
        aria-haspopup="true"
        aria-expanded={open}
        data-tip={open ? undefined : t('code.switchBranch')}
        data-tip-hint={open ? undefined : t('code.switchBranchHint')}
        disabled={disabled || !root}
        onClick={() => setOpen(!open)}
      >
        {children}
        <svg className="builds-chip-caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && root ? (
        <div className="builds-branch-menu" role="dialog" aria-label={t('code.switchBranch')}>
          <BranchPicker root={root.root} onPick={(to, list) => void pick(to, list)} />
        </div>
      ) : null}
    </span>
  );
}
