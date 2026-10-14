import { useCallback, useEffect, useState } from 'react';

import type { Diagnostics, DumpResult } from '../api.ts';
import { LocationUsersSection } from './LocationUsersSection.tsx';
import { WatchLinkSection } from './WatchLinkSection.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * Why Orbit last ended. On Android that is `exit-info`, the record that explained the
 * overnight gaps of 2026-09-25 (two SIGKILLs at 285–400 MB, CLAUDE.md). A simulator
 * has no such record; its crash reports are on the Mac.
 *
 * Capture saves that and everything else worth keeping, logcat included, before the
 * device's small log buffers wrap (dump.ts). Android only.
 * On Android, beneath it, who has been asking the device for its location.
 */
export function DiagnosticsTool({ device, caps }: ToolProps) {
  const [found, setFound] = useState<Diagnostics | null>(null);
  const [captured, setCaptured] = useState<DumpResult | null>(null);
  const { busy, error, status, run } = useAction();
  const need = device.platform === 'android' ? 'exits' : 'crashReports';

  const refresh = useCallback(
    () =>
      void run('refresh', async () => {
        setFound(await window.orb.devices.diagnostics(device.id));
      }),
    [device.id, run],
  );

  const capture = () =>
    void run('capture', async () => {
      setCaptured(await window.orb.devices.dump(device.id));
    });

  useEffect(() => {
    setFound(null);
    setCaptured(null);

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

      {/* Not gated with a reason: the section above already says why, once. */}
      {caps.dump && (
        <>
          <div className="row">
            <h3 className="grow">{t('diagnostics.captureTitle')}</h3>
            <button className="secondary" onClick={capture} disabled={busy !== null}>
              {t('diagnostics.capture')}
            </button>
          </div>
          <p className="muted small">{t('diagnostics.captureHint')}</p>
          {captured && (
            <p className="saved">
              {t('diagnostics.captured', { folder: captured.folder })}
              <button className="link" onClick={() => void window.orb.devices.reveal(captured.file)}>
                {t('saved.reveal')}
              </button>
            </p>
          )}
          {captured && captured.failed.length > 0 && (
            <p className="muted small">{t('diagnostics.captureFailed', { parts: captured.failed.join(', ') })}</p>
          )}
        </>
      )}
      <Outcome error={error} status={status} />

      {device.platform === 'android' && <WatchLinkSection device={device} caps={caps} />}
      {device.platform === 'android' && <LocationUsersSection device={device} caps={caps} />}
    </div>
  );
}
