import { useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import { createT } from '../../shared/i18n.ts';
import './splash.css';

const t = createT(shellText);

/** How long the whole show runs before it gets out of the way, and the exit's own length. */
const ShowMs = 2600;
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

/**
 * The opening (2026-11-20): the Orbit mark assembling itself while the modules load
 * behind it. The ring draws round to its notch, the centre lands, and the blue dot falls
 * in from a wide orbit and clicks into the gap, with a ripple; then ring and dot turn once
 * together, as the app's animated mark does (the gap travels with the dot, so the notch
 * is never empty). Behind it, three orbits turn with a satellite each: the PC, the Mac
 * and the devices this window looks after.
 *
 * Geometry is the mark's own (client/assets/orbit-mark.svg): r = 11, a dash of 60.4 and a
 * gap of 8.7, turned -67.3 degrees so the gap sits at the top where the dot is.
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
      <div className="splash-glow" />

      <svg className="splash-orbits" viewBox="-300 -300 600 600">
        <g className="orbit orbit-1">
          <circle r="150" />
          <circle className="satellite" cx="150" cy="0" r="5" />
        </g>
        <g className="orbit orbit-2">
          <ellipse rx="230" ry="200" />
          <circle className="satellite warm" cx="0" cy="-200" r="4" />
        </g>
        <g className="orbit orbit-3">
          <circle r="290" />
          <circle className="satellite" cx="-290" cy="0" r="3" />
          <circle className="satellite soft" cx="205" cy="205" r="2.5" />
        </g>
      </svg>

      <div className="splash-centre">
        <svg className="splash-mark" viewBox="0 0 32 32">
          <g className="mark-spin">
            <circle className="mark-ring" cx="16" cy="16" r="11" transform="rotate(-67.3 16 16)" />
            <circle className="mark-core" cx="16" cy="16" r="3.6" />
            <g className="mark-dot-orbit">
              <circle className="mark-dot" cx="16" cy="5" r="3.4" />
            </g>
            <circle className="mark-ripple" cx="16" cy="5" r="3.4" />
          </g>
        </svg>

        <div className="splash-word">
          {letters.map((letter, index) => (
            <span key={index} style={{ animationDelay: `${900 + index * 45}ms` }}>
              {letter === ' ' ? ' ' : letter}
            </span>
          ))}
        </div>
        <div className="splash-tagline">{t('splash.tagline')}</div>
        {version ? <div className="splash-version">{t('status.version', { version })}</div> : null}
      </div>
    </div>
  );
}
