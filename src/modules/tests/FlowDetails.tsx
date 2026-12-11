import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { FlowSummary } from '../../project/maestro.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { t } from './shared.ts';

/**
 * A flow's details as a card beside its name (2026-12-11), so the matrix keeps its rows short
 * and its devices their width: what it's for, its file, tags, steps and YAML. Fixed to the
 * window, since the table scrolls sideways and would clip it; closes on Escape, a press
 * outside, a scroll of the page or a resize.
 */
export function FlowDetails({
  flow,
  anchor,
  onEdit,
  onView,
  onClose,
}: {
  readonly flow: FlowSummary;
  readonly anchor: HTMLElement;
  readonly onEdit: () => void;
  readonly onView: () => void;
  readonly onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const at = anchor.getBoundingClientRect();
    const box = card.current?.getBoundingClientRect();
    const width = box?.width ?? 420;
    const height = box?.height ?? 300;
    const margin = 8;

    // To the right of the name, else under it; always inside the window.
    const left = Math.min(Math.max(margin, at.left), window.innerWidth - width - margin);
    const below = at.bottom + 6;
    const top = below + height > window.innerHeight - margin ? Math.max(margin, at.top - height - 6) : below;

    setPlace({ left, top });
  }, [anchor, flow.file]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    const press = (event: PointerEvent) => {
      const target = event.target as Node;

      if (!card.current?.contains(target) && !anchor.contains(target)) {
        onClose();
      }
    };
    const scroll = (event: Event) => {
      if (!card.current?.contains(event.target as Node)) {
        onClose();
      }
    };

    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);

    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  return (
    <div
      ref={card}
      className="flow-details"
      role="dialog"
      aria-label={flow.name}
      style={place ? { left: place.left, top: place.top } : { visibility: 'hidden', left: 0, top: 0 }}
    >
      <div className="flow-details-head">
        <strong>{flow.name}</strong>
        <span className="spacer" />
        <IconButton showLabel label={t('viewer.view')} hint={t('viewer.viewHint')} path={Glyphs.lines} onClick={onView} />
        <IconButton label={t('table.editFlow')} hint={t('table.editFlowHint')} path={Glyphs.open} onClick={onEdit} />
        <IconButton label={t('table.hideFlow')} path={Glyphs.close} onClick={onClose} />
      </div>
      {flow.description ? <p className="flow-details-what">{flow.description}</p> : null}
      <div className="flow-details-meta">
        <span className="mono">{flow.file}</span>
        {flow.tags.map((tag) => (
          <span key={tag} className="tests-tag">
            #{tag}
          </span>
        ))}
      </div>
      {flow.steps.length > 0 ? (
        <>
          <span className="tests-label">{t('table.steps', { count: flow.steps.length })}</span>
          <ol className="flow-details-steps">
            {flow.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </>
      ) : null}
      <details className="flow-details-yaml">
        <summary className="tests-label">{t('table.yaml')}</summary>
        <pre className="test-yaml">{flow.text}</pre>
      </details>
    </div>
  );
}
