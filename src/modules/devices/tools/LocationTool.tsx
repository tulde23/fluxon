import { useCallback, useEffect, useRef, useState } from 'react';

import { ArriveSecondsDriving, CruiseOptionsMph, DefaultCruiseMph, SettleSeconds, WaitOptionsMinutes } from '../../../trip/trip';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import type { Coords, TripProgress, TripStageKind, TripSummary } from '../api.ts';
import { parseCoordinate } from '../validate.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';
import { TripMap } from './TripMap.tsx';

/** Per viewer, as before: the same few places get tested over and over. */
const Remembered = 'fluxon.location';

type Mode = 'drive' | 'walk';
type Pick = 'from' | 'to';

interface Spot {
  readonly name: string;
  readonly at: string;
}

interface Kept {
  readonly from: string;
  readonly to: string;
  readonly mode: Mode;
  readonly cruiseMph: number;
  readonly returnAfter: number | null;
  readonly spots: readonly Spot[];
}

const Defaults: Kept = { from: '', to: '', mode: 'drive', cruiseMph: DefaultCruiseMph, returnAfter: null, spots: [] };

function recall(): Kept {
  try {
    const stored = JSON.parse(localStorage.getItem(Remembered) ?? '{}') as Partial<Kept> & { at?: string };

    // The old tab kept `at`; it is the start now.
    return { ...Defaults, ...stored, from: stored.from ?? stored.at ?? '' };
  } catch {
    return Defaults;
  }
}

const format = (at: Coords) => `${at.latitude.toFixed(5)}, ${at.longitude.toFixed(5)}`;

/** Miles, since the speeds are in mph: the portal's units, and the app's speed alerts'. */
const miles = (metres: number) => (metres / 1609.344).toFixed(metres < 16_093 ? 1 : 0);

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');

  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

/** How long the inputs must sit still before the roads are asked for again. */
const PlanAfterMs = 600;

/**
 * Where an emulator or simulator is, and trips for it (2026-10-14 rebuild).
 *
 * A trip is the admin portal's simulator trip (`src/trip/trip.ts`) played into the
 * device's own location: roads from OSRM, real speeds with slower ends, a settle before
 * leaving and a stay after arriving long enough to close a drive, and an optional
 * return. A click on the map picks the start or the destination; Set puts the device
 * at the start at once. It replaced a straight line between two typed coordinates at
 * one speed, which cut through houses and never parked.
 */
export function LocationTool({ device, caps }: ToolProps) {
  const initial = useRef(recall()).current;
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [cruiseMph, setCruiseMph] = useState(initial.cruiseMph);
  const [returnAfter, setReturnAfter] = useState<number | null>(initial.returnAfter);
  const [spots, setSpots] = useState<readonly Spot[]>(initial.spots);
  const [pick, setPick] = useState<Pick>('to');
  const [spotName, setSpotName] = useState('');
  const [plan, setPlan] = useState<TripSummary | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [progress, setProgress] = useState<TripProgress | null>(null);
  const [devicePoint, setDevicePoint] = useState<Coords | null>(null);
  const { busy, error, status, run, setStatus } = useAction();

  useEffect(() => {
    try {
      localStorage.setItem(Remembered, JSON.stringify({ from, to, mode, cruiseMph, returnAfter, spots }));
    } catch {
      // Remembering is a nicety.
    }
  }, [from, to, mode, cruiseMph, returnAfter, spots]);

  const start = parseCoordinate(from) ?? null;
  const end = parseCoordinate(to) ?? null;
  const running = progress !== null && !progress.done;

  // The roads, asked for again whenever what the trip is changes and then sits still.
  useEffect(() => {
    setPlan(null);
    setPlanError(null);

    if (!start || !end || running) {
      return;
    }

    let current = true;
    const timer = setTimeout(() => {
      setPlanning(true);
      window.fluxon.devices
        .tripPlan(device.id, { mode, cruiseMph, from: start, to: end, returnAfterMinutes: returnAfter })
        .then((found) => current && setPlan(found))
        .catch((caught) => current && setPlanError(message(caught)))
        .finally(() => current && setPlanning(false));
    }, PlanAfterMs);

    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [device.id, from, to, mode, cruiseMph, returnAfter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      window.fluxon.devices.onTrip((update) => {
        if (update.deviceId !== device.id) {
          return;
        }

        setProgress(update);

        if (update.at) {
          setDevicePoint(update.at);
        }

        if (update.done) {
          setStatus(t('location.arrived'));
        }
      }),
    [device.id, setStatus],
  );

  // Leaving the tab, or the device, ends the trip: nothing else would.
  useEffect(
    () => () => {
      void window.fluxon.devices.tripStop(device.id).catch(() => undefined);
    },
    [device.id],
  );

  const onPick = useCallback(
    (at: Coords) => {
      if (running) {
        return;
      }

      (pick === 'from' ? setFrom : setTo)(format(at));
    },
    [pick, running],
  );

  const setHere = () =>
    void run('set', async () => {
      if (!start) {
        throw new Error(t('location.invalid'));
      }

      await window.fluxon.devices.location(device.id, start);
      setDevicePoint(start);

      return t('location.placed');
    });

  const startTrip = () =>
    void run('trip', async () => {
      setProgress(null);
      await window.fluxon.devices.tripStart(device.id);
    });

  const stopTrip = () =>
    void run('stop', async () => {
      await window.fluxon.devices.tripStop(device.id);
      setProgress(null);

      return t('location.stopped');
    });

  const saveSpot = () => {
    const name = spotName.trim();

    if (name && end) {
      setSpots((current) => [...current.filter((spot) => spot.name !== name), { name, at: to }]);
      setSpotName('');
    }
  };

  const swap = () => {
    setFrom(to);
    setTo(from);
  };

  const stage = (kind: TripStageKind) => t(`location.stages.${kind}`);

  return (
    <div className="tool location">
      <Gate device={device} caps={caps} need="location">
        <TripMap from={start} to={end} device={devicePoint} legs={plan?.legs ?? []} onPick={onPick} />

        <div className="row">
          <div className="segmented" role="radiogroup" aria-label={t('location.clickSets')}>
            {(['from', 'to'] as const).map((which) => (
              <button
                key={which}
                type="button"
                role="radio"
                aria-checked={pick === which}
                className={pick === which ? `active pick-${which}` : `pick-${which}`}
                data-tip={t('location.clickSets')}
                data-tip-hint={t(`location.pickHints.${which}`)}
                onClick={() => setPick(which)}
              >
                <span className={`pin-dot ${which}`} aria-hidden="true" />
                {t(`location.picks.${which}`)}
              </button>
            ))}
          </div>
          <span className="muted small">{t('location.clickHint')}</span>
        </div>

        <dl className="facts trip-points">
          <dt>{t('location.picks.from')}</dt>
          <dd className="row">
            <input className="field grow" placeholder="35.2271, -80.8431" value={from} disabled={running} onChange={(event) => setFrom(event.target.value)} />
            <IconButton
              label={t('location.set')}
              hint={t('location.setHint')}
              path={Glyphs.pin}
              disabled={busy !== null || running || !start}
              onClick={setHere}
            />
          </dd>
          <dt>{t('location.picks.to')}</dt>
          <dd className="row">
            <input className="field grow" placeholder="35.2210, -80.8400" value={to} disabled={running} onChange={(event) => setTo(event.target.value)} />
            <IconButton label={t('location.swap')} path={Glyphs.swap} disabled={running} onClick={swap} />
          </dd>
        </dl>

        {(spots.length > 0 || end) && (
          <div className="tag-chips" role="group" aria-label={t('location.spots')}>
            <span className="muted small">{t('location.spots')}</span>
            {spots.map((spot) => (
              <button
                key={spot.name}
                type="button"
                className="tag-chip"
                disabled={running}
                data-tip={spot.at}
                data-tip-hint={t('location.spotHint')}
                onClick={() => (pick === 'from' ? setFrom : setTo)(spot.at)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setSpots((current) => current.filter((other) => other.name !== spot.name));
                }}
              >
                {spot.name}
              </button>
            ))}
            {end && (
              <span className="row spot-new">
                <input
                  className="field"
                  placeholder={t('location.spotName')}
                  value={spotName}
                  onChange={(event) => setSpotName(event.target.value)}
                  onKeyDown={(event) => event.key === 'Enter' && saveSpot()}
                />
                <IconButton label={t('location.saveSpot')} path={Glyphs.save} disabled={!spotName.trim()} onClick={saveSpot} />
              </span>
            )}
          </div>
        )}

        <section>
          <h3>{t('location.trip')}</h3>
          <div className="row wrap">
            <div className="segmented" role="radiogroup" aria-label={t('location.mode')}>
              {(['drive', 'walk'] as const).map((which) => (
                <button key={which} type="button" role="radio" aria-checked={mode === which} className={mode === which ? 'active' : undefined} disabled={running} onClick={() => setMode(which)}>
                  {t(`location.modes.${which}`)}
                </button>
              ))}
            </div>
            {mode === 'drive' && (
              <div className="segmented" role="radiogroup" aria-label={t('location.cruise')} data-tip={t('location.cruise')} data-tip-hint={t('location.cruiseHint')}>
                {CruiseOptionsMph.map((mph) => (
                  <button key={mph} type="button" role="radio" aria-checked={cruiseMph === mph} className={cruiseMph === mph ? 'active' : undefined} disabled={running} onClick={() => setCruiseMph(mph)}>
                    {t('location.mph', { mph })}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="row wrap">
            <div className="segmented" role="radiogroup" aria-label={t('location.return')} data-tip={t('location.return')} data-tip-hint={t('location.returnHint')}>
              <button type="button" role="radio" aria-checked={returnAfter === null} className={returnAfter === null ? 'active' : undefined} disabled={running} onClick={() => setReturnAfter(null)}>
                {t('location.oneWay')}
              </button>
              {WaitOptionsMinutes.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  role="radio"
                  aria-checked={returnAfter === minutes}
                  className={returnAfter === minutes ? 'active' : undefined}
                  disabled={running}
                  onClick={() => setReturnAfter(minutes)}
                >
                  {t('location.backAfter', { minutes })}
                </button>
              ))}
            </div>
          </div>

          <p className={planError ? 'problem small' : 'muted small'}>
            {planError
              ? planError
              : planning
                ? t('location.planning')
                : plan
                  ? t('location.planned', { miles: miles(plan.metres), time: clock(plan.seconds) })
                  : t('location.needPoints')}
          </p>

          <div className="button-bar" role="toolbar" aria-label={t('location.trip')}>
            {running ? (
              <IconButton showLabel tone="danger" label={t('location.stop')} path={Glyphs.stop} disabled={busy === 'stop'} onClick={stopTrip} />
            ) : (
              <IconButton
                showLabel
                tone="primary"
                label={t('location.start')}
                hint={t('location.startHint', { settle: SettleSeconds, arrive: ArriveSecondsDriving / 60 })}
                path={Glyphs.route}
                disabled={busy !== null || !plan}
                onClick={startTrip}
              />
            )}
          </div>

          {progress && (
            <div className="trip-progress">
              <div className="trip-bar">
                {plan?.stages.map((part) => (
                  <span
                    key={`${part.kind}-${part.start}`}
                    className={`trip-stage ${part.kind}`}
                    style={{ flexGrow: Math.max(1, part.end - part.start) }}
                    data-tip={stage(part.kind)}
                  />
                ))}
                <span className="trip-now" style={{ left: `${(progress.seconds / Math.max(1, progress.total)) * 100}%` }} />
              </div>
              <p className="small">
                {t('location.progress', {
                  stage: stage(progress.stage),
                  mph: Math.round(progress.metresPerSecond / 0.447_04),
                  at: clock(progress.seconds),
                  total: clock(progress.total),
                })}
              </p>
              {progress.error && <p className="problem small">{t('location.refused', { error: progress.error })}</p>}
            </div>
          )}
        </section>
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
