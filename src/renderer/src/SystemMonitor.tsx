import { type PointerEvent, useEffect, useRef, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { MacSample, SystemSample } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import './systemMonitor.css';

const t = createT(shellText);

/** How often the window asks, and how much it keeps: five minutes. */
const SampleMs = 2_000;
const Kept = 150;

/** Above these the status bar's item turns amber: a build or an emulator is starving the rest. */
const BusyCpu = 0.85;
const BusyMemory = 0.9;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/**
 * The last five minutes of this PC's CPU and memory (2026-12-11), asked every two seconds while
 * the window is shown, kept in the page. Nothing is asked while it's hidden, so a minimised
 * Fluxon costs nothing.
 */
export function useSystemMonitor(): readonly SystemSample[] {
  const [samples, setSamples] = useState<readonly SystemSample[]>([]);

  useEffect(() => {
    let stopped = false;

    const read = () => {
      if (document.hidden) {
        return;
      }

      window.fluxon.settings.system().then(
        (sample) => !stopped && setSamples((current) => [...current, sample].slice(-Kept)),
        () => undefined,
      );
    };

    read();

    const timer = setInterval(read, SampleMs);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  return samples;
}

/** What a status bar item and a chart need of a reading: this PC's or the Mac's. */
type Reading = Pick<SystemSample, 'at' | 'cpu' | 'memoryUsed' | 'memoryTotal'>;

/** The Mac's: one ssh call each, so every five seconds; five minutes kept, as for this PC. */
export const MacSampleMs = 5_000;
export const MacKept = 60;

/** After the Mac doesn't answer, how long before asking again. */
const MacQuietMs = 30_000;

/**
 * The last five minutes of the Mac's CPU and memory (2026-12-15), asked over ssh every five
 * seconds while the window is shown and the Mac answers (`reachable`), one call at a time. A
 * question it doesn't answer waits half a minute before the next.
 */
export function useMacMonitor(reachable: boolean): readonly MacSample[] {
  const [samples, setSamples] = useState<readonly MacSample[]>([]);

  useEffect(() => {
    if (!reachable) {
      return;
    }

    let stopped = false;
    let asking = false;
    let quietUntil = 0;

    const read = async () => {
      if (asking || document.hidden || Date.now() < quietUntil) {
        return;
      }

      asking = true;

      try {
        const sample = await window.fluxon.settings.macSystem();

        if (!sample) {
          quietUntil = Date.now() + MacQuietMs;
        } else if (!stopped) {
          setSamples((current) => [...current, sample].slice(-MacKept));
        }
      } catch {
        quietUntil = Date.now() + MacQuietMs;
      } finally {
        asking = false;
      }
    };

    void read();

    const timer = setInterval(() => void read(), MacSampleMs);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [reachable]);

  return samples;
}

/** The status bar's item: a sparkline of CPU and the two numbers, this PC's or the Mac's. Amber when either is high. */
export function SystemItem({ samples, onOpen, machine = 'pc' }: { samples: readonly Reading[]; onOpen: () => void; machine?: 'pc' | 'mac' }) {
  const now = samples.at(-1);

  if (!now) {
    return null;
  }

  const memory = now.memoryUsed / now.memoryTotal;
  const busy = now.cpu >= BusyCpu || memory >= BusyMemory;
  const recent = samples.slice(-30);
  const line = recent.map((sample, index) => `${index === 0 ? 'M' : 'L'}${(index / Math.max(1, recent.length - 1)) * 40},${11 - sample.cpu * 10}`).join(' ');

  return (
    <button
      className={busy ? 'status-item clickable warn system-item' : 'status-item clickable plain system-item'}
      data-tip={machine === 'mac' ? t('macSystem.title') : t('system.title')}
      data-tip-hint={machine === 'mac' ? t('macSystem.hint') : t('system.hint')}
      onClick={onOpen}
    >
      {busy ? <span className="status-dot" aria-hidden="true" /> : null}
      <svg className="system-spark" width="40" height="12" viewBox="0 0 40 12" aria-hidden="true">
        <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      {t(machine === 'mac' ? 'macSystem.item' : 'system.item', { cpu: percent(now.cpu), memory: percent(memory) })}
    </button>
  );
}

/** The drawer: CPU and memory over five minutes, each core now, and Fluxon's own share. */
export function SystemPanel({ samples }: { samples: readonly SystemSample[] }) {
  const now = samples.at(-1);

  if (!now) {
    return <p className="muted">{t('system.waiting')}</p>;
  }

  const memory = now.memoryUsed / now.memoryTotal;

  return (
    <div className="system-panel">
      <div className="system-tiles">
        <Tile label={t('system.cpu')} value={percent(now.cpu)} sub={t('system.cores', { count: now.cores.length })} />
        <Tile label={t('system.memory')} value={percent(memory)} sub={t('system.memoryOf', { used: gigabytes(now.memoryUsed), total: gigabytes(now.memoryTotal) })} />
        <Tile label={t('system.fluxon')} value={percent(now.fluxonCpu)} sub={t('system.fluxonMemory', { memory: gigabytes(now.fluxonMemory) })} />
      </div>

      <AreaChart title={t('system.cpu')} samples={samples} value={(sample) => sample.cpu} tone="cpu" />
      <AreaChart title={t('system.memory')} samples={samples} value={(sample) => sample.memoryUsed / sample.memoryTotal} tone="memory" detail={(sample) => gigabytes(sample.memoryUsed)} />

      <section className="system-section">
        <h3>{t('system.perCore')}</h3>
        <div className="system-cores" role="list">
          {now.cores.map((share, index) => (
            <div key={index} className="system-core" role="listitem" aria-label={t('system.core', { number: index + 1, value: percent(share) })} data-tip={t('system.core', { number: index + 1, value: percent(share) })}>
              <span className="system-core-fill" style={{ height: `${Math.max(2, share * 100)}%` }} />
            </div>
          ))}
        </div>
      </section>
      <p className="muted small">{t('system.note')}</p>
    </div>
  );
}

export function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="system-tile">
      <span className="muted small">{label}</span>
      <strong>{value}</strong>
      <span className="muted small">{sub}</span>
    </div>
  );
}

/** Width and height of a chart's drawing, in its own units; it scales to the drawer. */
const W = 400;
const H = 110;

/**
 * Five minutes of one share, 0 to 100% on one axis: a 2 px line over a faint fill, grid at a
 * quarter, half and three quarters, and a crosshair with the value and time under the pointer.
 */
export function AreaChart<T extends { readonly at: number }>({
  title,
  samples,
  value,
  tone,
  detail,
  kept = Kept,
}: {
  title: string;
  samples: readonly T[];
  value: (sample: T) => number;
  tone: 'cpu' | 'memory';
  detail?: (sample: T) => string;
  kept?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const span = kept - 1;
  // The newest reading sits at the right edge; an empty stretch on the left until five minutes fill.
  const x = (index: number) => W - ((samples.length - 1 - index) / span) * W;
  const y = (share: number) => H - share * H;
  const points = samples.map((sample, index) => `${x(index).toFixed(1)},${y(value(sample)).toFixed(1)}`);
  const line = points.length > 0 ? `M${points.join(' L')}` : '';
  const area = points.length > 0 ? `${line} L${x(samples.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z` : '';
  const shown = hover !== null ? samples[hover] : samples.at(-1);

  const move = (event: PointerEvent<SVGSVGElement>) => {
    const rect = box.current?.getBoundingClientRect();

    if (!rect || samples.length === 0) {
      return;
    }

    const at = ((event.clientX - rect.left) / rect.width) * W;
    const index = Math.round(samples.length - 1 - ((W - at) / W) * span);

    setHover(index >= 0 && index < samples.length ? index : null);
  };

  return (
    <section className={`system-section system-chart ${tone}`}>
      <div className="system-chart-head">
        <h3>{title}</h3>
        {shown ? (
          <span className="small">
            <strong>{percent(value(shown))}</strong>
            {detail ? <span className="muted"> · {detail(shown)}</span> : null}
            <span className="muted"> · {hover !== null ? new Date(shown.at).toLocaleTimeString('en-US') : t('system.now')}</span>
          </span>
        ) : null}
      </div>
      <svg ref={box} className="system-plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('system.chartLabel', { title, value: shown ? percent(value(shown)) : '' })} onPointerMove={move} onPointerLeave={() => setHover(null)}>
        {[0.25, 0.5, 0.75].map((share) => (
          <line key={share} className="system-grid" x1="0" x2={W} y1={y(share)} y2={y(share)} vectorEffect="non-scaling-stroke" />
        ))}
        <path className="system-area" d={area} />
        <path className="system-line" d={line} vectorEffect="non-scaling-stroke" />
        {hover !== null && shown ? <line className="system-cross" x1={x(hover)} x2={x(hover)} y1="0" y2={H} vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      <div className="system-axis muted small">
        <span>{t('system.ago')}</span>
        <span>{t('system.now')}</span>
      </div>
    </section>
  );
}
