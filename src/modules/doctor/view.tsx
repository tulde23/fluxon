import { useCallback, useEffect, useState } from 'react';

import doctorText from '../../../locales/en-US/doctor.json';
import { createT } from '../../shared/i18n.ts';
import type { MachineId } from '../../shared/types.ts';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { Check } from './api.ts';
import './doctor.css';

const t = createT(doctorText);

const Machines: readonly MachineId[] = ['local', 'mac'];

function Doctor() {
  const [checks, setChecks] = useState<readonly Check[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);

    try {
      setChecks(await window.orb.doctor.run());
    } catch (caught) {
      setError(message(caught));
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <div className="doctor">
      <div className="toolbar">
        <span className="muted">{t('intro')}</span>
        <span className="spacer" />
        <button onClick={() => void run()} disabled={running}>
          {running ? t('running') : t('run')}
        </button>
      </div>
      {error && <p className="problem">{common('error', { error })}</p>}
      {Machines.map((machine) => (
        <div key={machine} className="machine">
          <h2>{common(`machines.${machine}`)}</h2>
          {checks
            ?.filter((check) => check.machine === machine)
            .map((check) => (
              <div key={check.id} className={`check ${check.status}`}>
                <span className={`badge ${check.status}`}>{t(`status.${check.status}`)}</span>
                <span className="name">{t(`checks.${check.id}.label`)}</span>
                {check.value && <code className="address">{check.value}</code>}
                {check.status !== 'ok' && <p className="hint">{t(`checks.${check.id}.hint`)}</p>}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

/** A clipboard with a tick: what is installed, checked off. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="4" width="14" height="17" rx="2" />
    <path d="M9 4V3h6v1" />
    <path d="m9 13 2 2 4-4" />
  </svg>
);

export const doctorView: ModuleView = {
  title: t('title'),
  group: 'setup',
  icon: Icon,
  View: Doctor,
};
