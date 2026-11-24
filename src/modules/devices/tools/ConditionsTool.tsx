import { useCallback, useEffect, useState } from 'react';

import { type Condition, type LogBufferSize, type LogBuffers, logBufferBytes, LogBufferSizes } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** Bytes in the units logd uses, so a preset and a reported size read alike. */
const size = (bytes: number) =>
  bytes >= 1024 ** 2 ? t('conditions.logBuffers.mib', { amount: +(bytes / 1024 ** 2).toFixed(1) }) : t('conditions.logBuffers.kib', { amount: Math.round(bytes / 1024) });

/**
 * How much log a device keeps. Read back, unlike the switches above, because logd
 * states its own sizes and there is nothing to guess: the reason for raising them is
 * that a default buffer holds a minute or two, so a log pulled to explain something a
 * few hours old is empty of it.
 */
function LogBuffersSection({ device, caps }: ToolProps) {
  const [found, setFound] = useState<LogBuffers | null>(null);
  const [chosen, setChosen] = useState<LogBufferSize | null>(null);
  const { busy, error, status, run } = useAction();

  const read = useCallback(async () => {
    const next = await window.fluxon.devices.logBuffers(device.id);

    setFound(next);
    setChosen((current) => current ?? next.suggested);
  }, [device.id]);

  useEffect(() => {
    setFound(null);
    setChosen(null);

    if (caps.logBuffers) {
      void run('read', read);
    }
  }, [device.id, caps.logBuffers, read, run]);

  const apply = (condition: Condition) =>
    void run(condition.kind, async () => {
      await window.fluxon.devices.condition(device.id, condition);
      await read();

      return t('conditions.applied');
    });

  return (
    <section>
      <h3>{t('conditions.logBuffers.title')}</h3>
      <Gate device={device} caps={caps} need="logBuffers">
        {found?.buffers.map((buffer) => (
          <p key={buffer.name} className="small mono">
            {t('conditions.logBuffers.line', { name: buffer.name, size: size(buffer.sizeBytes), used: size(buffer.consumedBytes) })}
          </p>
        ))}
        {found?.oldestMainMs !== undefined && (
          <p className="small">{t('conditions.logBuffers.oldest', { time: new Date(found.oldestMainMs).toLocaleString() })}</p>
        )}
        <div className="row">
          <select value={chosen ?? ''} onChange={(event) => setChosen(event.target.value as LogBufferSize)} disabled={!found}>
            {LogBufferSizes.map((preset) => (
              <option key={preset} value={preset}>
                {preset === found?.suggested
                  ? t('conditions.logBuffers.suggested', { size: size(logBufferBytes(preset)) })
                  : size(logBufferBytes(preset))}
              </option>
            ))}
          </select>
          <button onClick={() => chosen && apply({ kind: 'logBuffers', size: chosen })} disabled={busy !== null || !chosen}>
            {t('conditions.set')}
          </button>
          <button className="secondary" onClick={() => apply({ kind: 'logBuffersReset' })} disabled={busy !== null || !found}>
            {found ? t('conditions.logBuffers.reset', { size: size(found.defaultBytes) }) : t('conditions.reset')}
          </button>
        </div>
        <p className="muted small">{t('conditions.logBuffers.hint')}</p>
        <Outcome error={error} status={status} />
      </Gate>
    </section>
  );
}

/**
 * The states the location work keeps having to reproduce by hand. Each switch says
 * what it does and nothing reads its state back, because the OS is the only
 * authority on it and a panel that guessed would be the thing lying.
 */
export function ConditionsTool({ device, caps }: ToolProps) {
  const [level, setLevel] = useState(15);
  const { busy, error, status, run } = useAction();

  const apply = (condition: Condition) =>
    void run(condition.kind, async () => {
      await window.fluxon.devices.condition(device.id, condition);

      return t('conditions.applied');
    });

  const pair = (on: string, off: string, kind: 'airplane' | 'dark' | 'doze') => (
    <div className="row">
      <button onClick={() => apply({ kind, on: true })} disabled={busy !== null}>
        {on}
      </button>
      <button className="secondary" onClick={() => apply({ kind, on: false })} disabled={busy !== null}>
        {off}
      </button>
    </div>
  );

  return (
    <div className="tool">
      <section>
        <h3>{t('conditions.airplane')}</h3>
        <Gate device={device} caps={caps} need="airplane">
          {pair(t('conditions.on'), t('conditions.off'), 'airplane')}
        </Gate>
      </section>

      <section>
        <h3>{t('conditions.battery')}</h3>
        <Gate device={device} caps={caps} need="battery">
          <div className="row">
            <input type="range" min={0} max={100} value={level} onChange={(event) => setLevel(Number(event.target.value))} />
            <span className="mono">{level}%</span>
            <button onClick={() => apply({ kind: 'battery', level })} disabled={busy !== null}>
              {t('conditions.set')}
            </button>
            <button className="secondary" onClick={() => apply({ kind: 'batteryReset' })} disabled={busy !== null}>
              {t('conditions.reset')}
            </button>
          </div>
          {caps.batteryIsCosmetic && <p className="muted small">{t('conditions.batteryCosmetic')}</p>}
        </Gate>
        {!caps.battery && caps.batteryReset && device.kind === 'physical' && (
          <div className="row">
            <button className="secondary" onClick={() => apply({ kind: 'batteryReset' })} disabled={busy !== null}>
              {t('conditions.reset')}
            </button>
            <span className="muted small">{t('conditions.batteryResetHint')}</span>
          </div>
        )}
      </section>

      <section>
        <h3>{t('conditions.dark')}</h3>
        <Gate device={device} caps={caps} need="dark">
          {pair(t('conditions.darkOn'), t('conditions.darkOff'), 'dark')}
        </Gate>
      </section>

      <section>
        <h3>{t('conditions.doze')}</h3>
        <Gate device={device} caps={caps} need="doze">
          {pair(t('conditions.dozeOn'), t('conditions.dozeOff'), 'doze')}
          <p className="muted small">{t('conditions.dozeHint')}</p>
        </Gate>
      </section>

      <LogBuffersSection device={device} caps={caps} />

      <Outcome error={error} status={status} />
    </div>
  );
}
