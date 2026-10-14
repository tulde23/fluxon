import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import './popover.css';

/**
 * Every tooltip in the window, drawn by the window rather than the browser (2026-10-14).
 *
 * An element asks for one with `data-tip` (what it is) and, for the text that used to
 * sit in a line under it, `data-tip-hint` (why, or what it will do). One layer, mounted
 * once in `App`, watches the whole document, so nothing needs wrapping and a component
 * only sets two attributes. The native `title` showed a single unstyled line after a
 * second, could not set the hint apart from the name, and clipped long text.
 *
 * Reading stays with the element: the name is its `aria-label` or its own words, and a
 * hint is given to assistive technology as `aria-description` by whoever sets it
 * (`IconButton` does). This layer is for eyes only, so it is `aria-hidden`.
 */
export function PopoverLayer() {
  const [tip, setTip] = useState<{ text: string; hint?: string; anchor: DOMRect } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: number | undefined;
    let current: Element | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      current = null;
      setTip(null);
      setPlace(null);
    };

    const show = (element: Element) => {
      const text = element.getAttribute('data-tip');

      if (!text || !element.isConnected) {
        return;
      }

      setPlace(null);
      setTip({ text, hint: element.getAttribute('data-tip-hint') ?? undefined, anchor: element.getBoundingClientRect() });
    };

    const tipped = (event: Event) => (event.target instanceof Element ? event.target.closest('[data-tip]') : null);

    const enter = (element: Element | null, delay: number) => {
      if (element === current) {
        return;
      }

      hide();

      if (element) {
        current = element;
        timer = window.setTimeout(() => show(element), delay);
      }
    };

    const over = (event: PointerEvent) => enter(tipped(event), ShowAfterMs);

    const out = (event: PointerEvent) => {
      if (current && !(event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) {
        hide();
      }
    };

    // From the keyboard at once, as a focus ring is; a click's focus is not a request.
    const focus = (event: FocusEvent) => {
      const element = tipped(event);

      if (element?.matches(':focus-visible')) {
        enter(element, 0);
      }
    };

    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hide();
      }
    };

    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', hide);
    document.addEventListener('keydown', key);
    // Capture, so a scroll inside any panel moves the anchor out from under it.
    document.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);

    return () => {
      hide();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  /*
   * Above its element when there is room, below when there is not (the top bar), and
   * kept inside the window sideways. Measured before it is shown, so it never flashes
   * at the wrong place.
   */
  useLayoutEffect(() => {
    if (!tip || !box.current) {
      return;
    }

    const { offsetWidth: width, offsetHeight: height } = box.current;
    const { anchor } = tip;
    const below = anchor.top - height - Gap < Margin;
    const top = below ? anchor.bottom + Gap : anchor.top - height - Gap;
    const centre = anchor.left + anchor.width / 2 - width / 2;
    const left = Math.min(Math.max(centre, Margin), window.innerWidth - width - Margin);

    setPlace({ left, top, below });
  }, [tip]);

  if (!tip) {
    return null;
  }

  return createPortal(
    <div
      ref={box}
      className={place?.below ? 'popover below' : 'popover'}
      aria-hidden="true"
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: 'hidden' }}
    >
      <div className="popover-text">{tip.text}</div>
      {tip.hint && <div className="popover-hint">{tip.hint}</div>}
    </div>,
    document.body,
  );
}

/** Long enough that passing over a row of buttons does not flicker through them. */
const ShowAfterMs = 350;

/** Between the popover and its element, and between the popover and the window's edge. */
const Gap = 8;
const Margin = 6;
