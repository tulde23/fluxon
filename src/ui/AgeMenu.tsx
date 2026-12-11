/**
 * A danger button that drops down the ages to clear by (2026-12-11, from Builds' History so
 * Tests' History and Captures use it too): a day, a week, two weeks, a month, everything,
 * each with how many it would take; an age that takes none is disabled.
 */
import { useEffect, useRef, useState } from 'react';

import { type ClearAge, ClearAges } from '../modules/builds/api.ts';
import { Glyphs } from './glyphs.ts';
import { IconButton } from './IconButton.tsx';

/**
 * A menu of ages for clearing (2026-12-11): Clear history and Clear outputs. Each age shows how
 * many it would take (`countOf`); one with none can't be picked. `onPick` asks and does the work.
 */
export function AgeMenu({
  label,
  hint,
  ageLabel,
  countOf,
  countWords,
  busy,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly hint: string;
  readonly ageLabel: (age: ClearAge) => string;
  readonly countOf: (age: ClearAge) => number;
  readonly countWords: (count: number) => string;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPick: (age: ClearAge) => void;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const outside = (event: PointerEvent) => host.current && !host.current.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);

    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);

    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <span ref={host} className="builds-menu-host">
      <IconButton tone="danger" label={label} hint={hint} path={Glyphs.trash} expanded={open} spinning={busy} disabled={busy || disabled} onClick={() => setOpen(!open)} />
      {open ? (
        <span className="builds-menu" role="menu">
          {ClearAges.map((age) => {
            const count = countOf(age);

            return (
              <button
                key={age}
                type="button"
                role="menuitem"
                disabled={count === 0}
                onClick={() => {
                  setOpen(false);
                  onPick(age);
                }}
              >
                <span>{ageLabel(age)}</span>
                <span className="spacer" />
                <span className="muted small">{countWords(count)}</span>
              </button>
            );
          })}
        </span>
      ) : null}
    </span>
  );
}
