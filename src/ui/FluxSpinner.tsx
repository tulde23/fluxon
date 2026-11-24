import { useId, useState } from 'react';

import './flux-spinner.css';

/*
 * The mark's geometry (assets/mark.svg, viewBox 10 10 80 80): the outer lines pinch in
 * through the point, where the middle line runs straight. The particles ride these.
 */
const Lines = ['M17 27 C38 27 40 47 50 47 S62 27 83 27', 'M17 50 C38 50 40 50 50 50 S62 50 83 50', 'M17 73 C38 73 40 53 50 53 S62 73 83 73'] as const;

/** One pass along a line, and each line's start within it, so the three never move together. */
const PassSeconds = 1.25;
const Offsets = [0, 0.42, 0.83] as const;

function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Fluxon's progress indicator (2026-11-24): the splash's field in miniature. The mark's
 * three lines, drawn faint in the splash's cyan, with a particle streaming
 * along each, in through the coral point and out the far side, as every device and
 * machine meets in one place on the splash.
 *
 * Drawn with SVG motion along the mark's own paths, so it is right at any size, from a
 * 16 px button icon to a page waiting on its first answer. With reduced motion it is the
 * mark, still. Give it a `label` when it stands alone; beside text that already says
 * what is happening, leave it out and it is hidden from screen readers.
 */
export function FluxSpinner({ size = 16, label, className }: { readonly size?: number; readonly label?: string; readonly className?: string }) {
  const [calm] = useState(reducedMotion);
  const id = useId().replace(/:/g, '');

  return (
    <svg
      className={['flux-spinner', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="10 10 80 80"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient id={`${id}-streak`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="currentColor" stopOpacity="0" />
          <stop offset="1" stopColor="currentColor" stopOpacity="1" />
        </linearGradient>
      </defs>

      {Lines.map((d) => (
        <path key={d} className="flux-spinner-line" d={d} />
      ))}

      {calm
        ? null
        : Lines.map((d, index) => (
            <rect key={d} className="flux-spinner-particle" x="-12" y="-3.5" width="18" height="7" rx="3.5" fill={`url(#${id}-streak)`}>
              <animateMotion
                path={d}
                dur={`${PassSeconds}s`}
                begin={`-${(Offsets[index] ?? 0) * PassSeconds}s`}
                repeatCount="indefinite"
                rotate="auto"
                calcMode="spline"
                keyTimes="0;1"
                keySplines="0.45 0.05 0.55 0.95"
              />
            </rect>
          ))}

      <circle className={calm ? 'flux-spinner-point' : 'flux-spinner-point pulsing'} cx="50" cy="50" r="8" />
    </svg>
  );
}
