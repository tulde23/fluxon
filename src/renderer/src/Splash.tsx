import { type CSSProperties, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import { createT } from '../../shared/i18n.ts';
import './splash.css';

const t = createT(shellText);

/** How long the whole show runs before it gets out of the way, and the exit's own length. */
const ShowMs = 2800;
const ExitMs = 550;

/** With reduced motion: the finished mark, briefly, then a plain fade. */
const ReducedShowMs = 500;

function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/*
 * The field behind the mark, in pixels: a box this size is centred on the mark's own
 * centre (splash.css), so every line pinches through the coral point. The lines are the
 * mark's top and bottom lines at a larger scale: level at the edges, drawn in towards the
 * centre, and level again on the far side.
 */
const FieldW = 2400;
const FieldH = 1400;
const FieldLines = 13;
const Spacing = 64;

/** How close to the centre a line passes, as a share of its distance at the edge. */
const Pinch = 0.08;

const fieldPath = (index: number): string => {
  const middle = (FieldLines - 1) / 2;
  const cx = FieldW / 2;
  const edge = FieldH / 2 + (index - middle) * Spacing;
  const near = FieldH / 2 + (index - middle) * Spacing * Pinch;

  return `M0 ${edge} C${cx - 520} ${edge} ${cx - 240} ${near} ${cx} ${near} S${cx + 520} ${edge} ${FieldW} ${edge}`;
};

const Field = Array.from({ length: FieldLines }, (_, index) => ({
  index,
  d: fieldPath(index),
  distance: Math.abs(index - (FieldLines - 1) / 2),
}));

/**
 * Particles flowing along the field: one or two a line, at their own speeds, so the flow
 * never looks like a loop. Deterministic, so every opening looks the same.
 */
const Particles = Field.flatMap((line) =>
  [0, 1].slice(0, line.index % 3 === 0 ? 1 : 2).map((n) => ({
    key: `${line.index}-${n}`,
    d: line.d,
    duration: 2.1 + ((line.index * 7 + n * 5) % 9) * 0.17,
    delay: 1.15 + ((line.index * 3 + n * 11) % 10) * 0.12,
    warm: (line.index + n) % 5 === 0,
  })),
);

/**
 * The opening (Fluxon, 2026-11-24), the mark (assets/mark.svg) assembling while the
 * modules load behind it. Faint field lines sweep in across the window and converge on
 * the mark; the mark's three lines draw in level, then the outer two pinch together; the
 * coral point, the fluxon, snaps in where they meet with a flash and a shockwave; and
 * particles start flowing along every line, in through the point and out the far side:
 * every device and machine, through one place.
 *
 * Every module mounts underneath at once, so this delays nothing: a click or any key
 * skips it, and reduced motion gets the finished mark and a fade.
 */
export function Splash({ version }: { readonly version?: string }) {
  const [phase, setPhase] = useState<'show' | 'exit' | 'gone'>('show');
  const [calm] = useState(reducedMotion);

  useEffect(() => {
    const exit = setTimeout(() => setPhase((current) => (current === 'show' ? 'exit' : current)), calm ? ReducedShowMs : ShowMs);

    return () => clearTimeout(exit);
  }, [calm]);

  useEffect(() => {
    if (phase !== 'exit') {
      return;
    }

    const gone = setTimeout(() => setPhase('gone'), ExitMs);

    return () => clearTimeout(gone);
  }, [phase]);

  useEffect(() => {
    const skip = () => setPhase((current) => (current === 'show' ? 'exit' : current));

    window.addEventListener('keydown', skip);

    return () => window.removeEventListener('keydown', skip);
  }, []);

  if (phase === 'gone') {
    return null;
  }

  const letters = [...t('brand')];

  return (
    <div
      className={`splash ${phase === 'exit' ? 'exit' : ''} ${calm ? 'calm' : ''}`}
      role="presentation"
      aria-hidden="true"
      onClick={() => setPhase('exit')}
    >
      <div className="splash-centre">
        <div className="splash-stage">
          <div className="splash-field" style={{ width: FieldW, height: FieldH }}>
            <svg viewBox={`0 0 ${FieldW} ${FieldH}`} width={FieldW} height={FieldH}>
              {Field.map((line) => (
                <path
                  key={line.index}
                  className="field-line"
                  d={line.d}
                  pathLength={1}
                  style={{ animationDelay: `${120 + line.distance * 70}ms`, opacity: 0.55 - line.distance * 0.06 } as CSSProperties}
                />
              ))}
            </svg>
            {Particles.map((particle) => (
              <span
                key={particle.key}
                className={`field-particle ${particle.warm ? 'warm' : ''}`}
                style={
                  {
                    offsetPath: `path('${particle.d}')`,
                    animationDuration: `500ms, ${particle.duration}s`,
                    animationDelay: `${particle.delay}s, ${particle.delay}s`,
                  } as CSSProperties
                }
              />
            ))}
          </div>

          <div className="splash-flash" />

          <svg className="splash-mark" viewBox="10 10 80 80">
            <g className="mark-lines">
              <path className="mark-line mark-top" d="M17 27 C38 27 40 47 50 47 S62 27 83 27" pathLength={1} />
              <path className="mark-line mark-middle" d="M17 50 C38 50 40 50 50 50 S62 50 83 50" pathLength={1} />
              <path className="mark-line mark-bottom" d="M17 73 C38 73 40 53 50 53 S62 73 83 73" pathLength={1} />
            </g>
            <circle className="mark-ripple" cx="50" cy="50" r="7" />
            <circle className="mark-point" cx="50" cy="50" r="7" />
          </svg>
        </div>

        <div className="splash-word">
          {letters.map((letter, index) => (
            <span key={index} style={{ animationDelay: `${950 + index * 50}ms` }}>
              {letter === ' ' ? ' ' : letter}
            </span>
          ))}
        </div>
        <div className="splash-tagline">{t('splash.tagline')}</div>
        {version ? <div className="splash-version">{t('status.version', { version })}</div> : null}
      </div>
    </div>
  );
}
