import { type KeyboardEvent as KeyPress, type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import './contextMenu.css';

/** One line of a right-click menu. `danger` is what can't be undone, drawn in red. */
export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

interface Shown {
  readonly x: number;
  readonly y: number;
  readonly items: readonly MenuItem[];
}

/**
 * A right-click menu drawn by the page (2026-12-11), as its confirms and tooltips are
 * (Confirm.tsx, Popover.tsx): nothing native takes focus away. `open` from an element's
 * onContextMenu; the menu closes on a choice, a click elsewhere, Escape, a scroll or the
 * window losing focus. Arrow keys move through it; it is placed inside the window.
 */
export function useContextMenu(): { open: (event: MouseEvent, items: readonly MenuItem[]) => void; menu: ReactNode } {
  const [shown, setShown] = useState<Shown | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setShown(null), []);

  const open = useCallback((event: MouseEvent, items: readonly MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setShown({ x: event.clientX, y: event.clientY, items });
  }, []);

  useEffect(() => {
    if (!shown) {
      return undefined;
    }

    // Kept inside the window, then the first item focused for the keyboard.
    const element = box.current;

    if (element) {
      const { width, height } = element.getBoundingClientRect();

      element.style.left = `${Math.max(4, Math.min(shown.x, window.innerWidth - width - 4))}px`;
      element.style.top = `${Math.max(4, Math.min(shown.y, window.innerHeight - height - 4))}px`;
      element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }

    const away = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) {
        close();
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
      }
    };

    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);

    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [shown, close]);

  const move = (event: KeyPress) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }

    event.preventDefault();

    const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];

    next?.focus();
  };

  const menu = shown ? (
    <div ref={box} className="context-menu" role="menu" style={{ left: shown.x, top: shown.y }} onKeyDown={move} onContextMenu={(event) => event.preventDefault()}>
      {shown.items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? 'context-item danger' : 'context-item'}
          disabled={item.disabled}
          onClick={() => {
            close();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  ) : null;

  return { open, menu };
}
