/**
 * A running card's log (2026-12-11): the run's own lines, read rather than dumped. Fluxon's
 * `fluxon: …` lines are the run's phases, Maestro's `Tap on … COMPLETED` lines carry their
 * status as a chip, the rest keep the console's colours. It follows the newest line unless
 * scrolled up, and folds to one line (the newest) so the screen gets the height back; folded
 * or open is remembered, per viewer, for every card.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { lineTone } from '../builds/lineTone.ts';
import { t } from './shared.ts';

/** How many of a run's newest lines a card holds. */
const KeptLines = 300;
const FoldedKey = 'fluxon.tests.laneLogFolded';

export type LogLine =
  | { readonly kind: 'phase'; readonly text: string }
  | { readonly kind: 'command'; readonly text: string; readonly status: 'completed' | 'running' | 'failed' | 'warned' | 'skipped' | 'pending' }
  | { readonly kind: 'plain'; readonly text: string; readonly tone: string };

const Command = /^\s*(.+?)(?:\.{3})?\s+(COMPLETED|RUNNING|FAILED|WARNED|SKIPPED|PENDING)\s*$/;

export function readLogLine(line: string): LogLine {
  const phase = /^fluxon:\s*(.+)$/.exec(line.trim());

  if (phase) {
    return { kind: 'phase', text: phase[1]! };
  }

  const command = Command.exec(line);

  if (command) {
    return { kind: 'command', text: command[1]!, status: command[2]!.toLowerCase() as Extract<LogLine, { kind: 'command' }>['status'] };
  }

  return { kind: 'plain', text: line, tone: lineTone(line).tone };
}

const StatusMark: Record<Extract<LogLine, { kind: 'command' }>['status'], string> = {
  completed: '✓',
  running: '…',
  failed: '✗',
  warned: '!',
  skipped: '–',
  pending: '·',
};

function folded(): boolean {
  try {
    return localStorage.getItem(FoldedKey) === 'true';
  } catch {
    return false;
  }
}

export function LaneLog({ lines }: { readonly lines: readonly string[] }) {
  const [closed, setClosed] = useState(folded);
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = lines.filter((line) => line.trim() !== '').slice(-KeptLines);
  const newest = shown.length > 0 ? readLogLine(shown[shown.length - 1]!) : undefined;

  // Follow the newest line, unless the reader scrolled up to read.
  useLayoutEffect(() => {
    const box = body.current;

    if (box && stick.current) {
      box.scrollTop = box.scrollHeight;
    }
  }, [shown.length, closed]);

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = setTimeout(() => setCopied(false), 1500);

    return () => clearTimeout(timer);
  }, [copied]);

  const toggle = () => {
    setClosed(!closed);

    try {
      localStorage.setItem(FoldedKey, String(!closed));
    } catch {
      // Only a convenience.
    }
  };

  const copy = async () => {
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopied(true);
  };

  return (
    <section className={closed ? 'lane-log closed' : 'lane-log'} aria-label={t('live.log')}>
      <header>
        <button type="button" className="lane-log-toggle" aria-expanded={!closed} onClick={toggle}>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span className="lane-log-title">{t('live.logTitle')}</span>
          <span className="lane-log-count">{t('live.lines', { count: lines.length })}</span>
          {closed && newest ? <span className="lane-log-newest">{newest.text}</span> : null}
        </button>
        <IconButton label={copied ? t('live.copied') : t('live.copy')} path={copied ? Glyphs.copied : Glyphs.copy} disabled={lines.length === 0} onClick={() => void copy()} />
      </header>
      {closed ? null : (
        <div
          ref={body}
          className="lane-log-body"
          onScroll={(event) => {
            const box = event.currentTarget;

            stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
          }}
        >
          {shown.length === 0 ? (
            <span className="lane-log-empty">{t('live.noLog')}</span>
          ) : (
            shown.map((line, index) => {
              const read = readLogLine(line);
              const key = lines.length - shown.length + index;

              if (read.kind === 'phase') {
                return (
                  <div key={key} className="lane-log-phase">
                    {read.text}
                  </div>
                );
              }

              if (read.kind === 'command') {
                return (
                  <div key={key} className={`lane-log-command ${read.status}`}>
                    <span className="lane-log-status">
                      {StatusMark[read.status]} {t(`live.status.${read.status}`)}
                    </span>
                    <span>{read.text}</span>
                  </div>
                );
              }

              return (
                <div key={key} className={`lane-log-line tone-${read.tone}`}>
                  {read.text}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
