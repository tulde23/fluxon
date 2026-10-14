import { useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { metresBetween, parseCoordinate } from '../validate.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** Metres a second. Named for what they stand for, since nobody thinks in m/s. */
const Speeds = { walk: 1.4, cycle: 5, drive: 13, highway: 30 } as const;

type Speed = keyof typeof Speeds;

/** The last positions typed, per viewer: the same few places get tested over and over. */
const Remembered = 'orb-insights.location';

function recall(): { at: string; to: string; speed: Speed } {
  try {
    return { at: '', to: '', speed: 'walk', ...JSON.parse(localStorage.getItem(Remembered) ?? '{}') };
  } catch {
    return { at: '', to: '', speed: 'walk' };
  }
}

export function LocationTool({ device, caps }: ToolProps) {
  const initial = recall();
  const [at, setAt] = useState(initial.at);
  const [to, setTo] = useState(initial.to);
  const [speed, setSpeed] = useState<Speed>(initial.speed);
  const [moving, setMoving] = useState<string | null>(null);
  const { busy, error, status, run, setStatus } = useAction();

  useEffect(() => {
    try {
      localStorage.setItem(Remembered, JSON.stringify({ at, to, speed }));
    } catch {
      // Remembering is a nicety.
    }
  }, [at, to, speed]);

  useEffect(
    () =>
      window.orb.devices.onRoute((progress) => {
        if (progress.deviceId !== device.id) {
          return;
        }

        if (progress.done) {
          setMoving(null);
          setStatus(t('location.arrived'));
        } else if (progress.steps) {
          setMoving(t('location.moving', { step: progress.step ?? 0, steps: progress.steps }));
        }
      }),
    [device.id, setStatus],
  );

  const from = parseCoordinate(at);
  const target = parseCoordinate(to);

  const setHere = () =>
    void run('set', async () => {
      if (!from) {
        throw new Error(t('location.invalid'));
      }

      await window.orb.devices.location(device.id, from);

      return t('conditions.applied');
    });

  const startRoute = () =>
    void run('route', async () => {
      if (!from || !target) {
        throw new Error(t('location.invalid'));
      }

      await window.orb.devices.routeStart(device.id, from, target, Speeds[speed]);

      const minutes = Math.max(1, Math.round(metresBetween(from, target) / Speeds[speed] / 60));

      setMoving(device.platform === 'ios' ? t('location.movingSimulator', { minutes }) : t('location.moving', { step: 0, steps: '…' }));
    });

  const stopRoute = () =>
    void run('stop', async () => {
      await window.orb.devices.routeStop(device.id);
      setMoving(null);
    });

  return (
    <div className="tool">
      <Gate device={device} caps={caps} need="location">
        <section>
          <h3>{t('location.at')}</h3>
          <div className="row">
            <input className="field" placeholder="35.2271, -80.8431" value={at} onChange={(event) => setAt(event.target.value)} />
            <IconButton tone="primary" label={t('location.set')} path={Glyphs.pin} disabled={busy !== null || !from} onClick={setHere} />
          </div>
          <p className="muted small">{t('location.atHint')}</p>
        </section>

        <section>
          <h3>{t('location.to')}</h3>
          <input className="field" placeholder="35.2210, -80.8400" value={to} onChange={(event) => setTo(event.target.value)} />
          <div className="row">
            <select value={speed} onChange={(event) => setSpeed(event.target.value as Speed)} aria-label={t('location.speed')}>
              {(Object.keys(Speeds) as Speed[]).map((name) => (
                <option key={name} value={name}>
                  {t(`location.speeds.${name}`)}
                </option>
              ))}
            </select>
            {moving ? (
              <IconButton label={t('location.stop')} path={Glyphs.stop} disabled={busy !== null} onClick={stopRoute} />
            ) : (
              <IconButton tone="primary" label={t('location.start')} path={Glyphs.route} disabled={busy !== null || !from || !target} onClick={startRoute} />
            )}
          </div>
          {moving && <p className="small">{moving}</p>}
        </section>
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
