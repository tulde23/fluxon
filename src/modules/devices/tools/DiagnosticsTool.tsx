import { useCallback, useEffect, useState } from 'react';

import type { Diagnostics } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * Why Orbit last ended. On Android that is `exit-info`, the record that explained the
 * overnight gaps of 2026-09-25 (two SIGKILLs at 285–400 MB, CLAUDE.md). A simulator
 * has no such record; its crash reports are on the Mac.
 */
export function DiagnosticsTool({ device, caps }: ToolProps) {
  const [found, setFound] = useState<Diagnostics | null>(null);
  const { busy, error, status, run } = useAction();
  const need = device.platform === 'android' ? 'exits' : 'crashReports';

  const refresh = useCallback(
    () =>
      void run('refresh', async () => {
        setFound(await window.orb.devices.diagnostics(device.id));
      }),
    [device.id, run],
  );

  useEffect(() => {
    setFound(null);

    if (caps[need]) {
      refresh();
    }
  }, [device.id, caps, need, refresh]);

  return (
    <div className="tool">
      <Gate device={device} caps={caps} need={need}>
        <div className="row">
          <h3 className="grow">{device.platform === 'android' ? t('diagnostics.exitsTitle') : t('diagnostics.crashesTitle')}</h3>
          <button className="secondary" onClick={refresh} disabled={busy !== null}>
            {t('diagnostics.refresh')}
          </button>
        </div>

        {found?.exits && found.exits.length === 0 && <p className="muted small">{t('diagnostics.noExits')}</p>}
        {found?.exits?.map((exit) => (
          <div key={`${exit.timestamp}-${exit.pid}`} className={`exit ${/LOW MEMORY|CRASH|ANR|SIGNALED/.test(exit.reason) ? 'bad' : ''}`}>
            <div className="row">
              <strong>{exit.reason}</strong>
              {exit.subreason && <span className="muted">{exit.subreason}</span>}
              <span className="grow" />
              <span className="mono small">{exit.timestamp}</span>
            </div>
            {(exit.rss || exit.description) && (
              <p className="muted small">
                {[exit.rss && t('diagnostics.memory', { rss: exit.rss }), exit.description].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
        ))}

        {found?.crashes && found.crashes.length === 0 && <p className="muted small">{t('diagnostics.noCrashes')}</p>}
        {found?.crashes?.map((name) => (
          <code key={name} className="address block">
            {name}
          </code>
        ))}
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
