import { useState } from 'react';

import type { Condition } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * The states the location work keeps having to reproduce by hand. Each control says
 * what it does and nothing reads the current state back, because the OS is the only
 * authority on it and a panel that guessed would be the thing lying.
 */
export function ConditionsTool({ device, caps }: ToolProps) {
  const [level, setLevel] = useState(15);
  const { busy, error, status, run } = useAction();

  const apply = (condition: Condition) =>
    void run(condition.kind, async () => {
      await window.orb.devices.condition(device.id, condition);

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

      <Outcome error={error} status={status} />
    </div>
  );
}
