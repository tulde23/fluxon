import { useCallback, useEffect, useState } from 'react';

import type { AppAction, Build, InstalledApp } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * Orbit on this device: what is installed, installing a build, and the lifecycle.
 *
 * Installing on a physical device asks first, because it replaces the build somebody is
 * carrying around, which is the accident issue #75 is about. Clearing and uninstalling
 * ask on any device: both sign Orbit out and forget the installation id, which then
 * registers as a new device.
 */
export function AppTool({ device, caps }: ToolProps) {
  const [info, setInfo] = useState<InstalledApp | null | undefined>(undefined);
  const [builds, setBuilds] = useState<readonly Build[]>([]);
  const [buildId, setBuildId] = useState('');
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(async () => {
    if (!caps.info) {
      return;
    }

    setInfo(undefined);
    setInfo(await window.orb.devices.appInfo(device.id).catch(() => null));
  }, [device.id, caps.info]);

  /*
   * The builds on disk, re-read on demand and whenever a build job finishes.
   *
   * It was read once, when this tab opened for a device, so a build finished while it
   * was open (run from the Builds module beside it, which is the whole workflow) was
   * missing from the list until the device was chosen again. The choice is kept when
   * it is still there, and otherwise moves to the newest.
   */
  const loadBuilds = useCallback(async () => {
    if (!caps.install) {
      return;
    }

    const found = await window.orb.devices.builds(device.id);

    setBuilds(found);
    setBuildId((current) => (found.some((build) => build.id === current) ? current : (found[0]?.id ?? '')));
  }, [device.id, caps.install]);

  useEffect(() => {
    void refresh();
    void loadBuilds();
  }, [refresh, loadBuilds]);

  useEffect(
    () =>
      window.orb.builds.onJob((job) => {
        if (job.status === 'succeeded') {
          void loadBuilds();
        }
      }),
    [loadBuilds],
  );

  const act = (action: AppAction, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) {
      return;
    }

    void run(action, async () => {
      await window.orb.devices.app(device.id, action);
      await refresh();

      return t('app.done', { action: t(`app.${action}`) });
    });
  };

  const installChosen = () => {
    if (device.kind === 'physical' && !window.confirm(t('app.confirmPhysical', { name: device.name }))) {
      return;
    }

    void run('install', async () => {
      await window.orb.devices.install(device.id, buildId);
      await refresh();

      return t('app.done', { action: t('app.install') });
    });
  };

  return (
    <div className="tool">
      <Gate device={device} caps={caps} need="info">
        <p className="lead">
          {info === undefined
            ? t('app.checking')
            : info
              ? t('app.installed', { version: info.version ?? '?', build: info.build ?? '?' })
              : t('app.notInstalled')}
        </p>
      </Gate>

      <section>
        <h3>{t('app.build')}</h3>
        <Gate device={device} caps={caps} need="install">
          {builds.length === 0 ? (
            <p className="muted small">{t('app.noBuilds')}</p>
          ) : (
            <div className="row">
              <select value={buildId} onChange={(event) => setBuildId(event.target.value)}>
                {builds.map((build) => (
                  <option key={build.id} value={build.id}>
                    {build.modified.slice(0, 16).replace('T', ' ')} · {build.needsMetro ? t('app.needsMetro') : t('app.noMetro')} · {build.file}
                  </option>
                ))}
              </select>
              <button onClick={installChosen} disabled={busy !== null || !buildId}>
                {busy === 'install' ? t('app.installing') : t('app.install')}
              </button>
              <button className="secondary" onClick={() => void loadBuilds()} title={t('app.refreshBuilds')} aria-label={t('app.refreshBuilds')}>
                ↻
              </button>
            </div>
          )}
        </Gate>
      </section>

      <section>
        <div className="row wrap">
          <Gate device={device} caps={caps} need="launch">
            <button onClick={() => act('launch')} disabled={busy !== null}>
              {t('app.launch')}
            </button>
            <button className="secondary" onClick={() => act('stop')} disabled={busy !== null}>
              {t('app.stop')}
            </button>
          </Gate>
          {caps.clear && (
            <button className="secondary" onClick={() => act('clear', t('app.confirmClear', { name: device.name }))} disabled={busy !== null}>
              {t('app.clear')}
            </button>
          )}
          {caps.uninstall && (
            <button className="danger" onClick={() => act('uninstall', t('app.confirmUninstall', { name: device.name }))} disabled={busy !== null}>
              {t('app.uninstall')}
            </button>
          )}
        </div>
      </section>

      {caps.crash && (
        <section>
          <button className="secondary" onClick={() => act('crash')} disabled={busy !== null}>
            {t('app.crash')}
          </button>
          <p className="muted small">{t('app.crashHint')}</p>
        </section>
      )}

      <Outcome error={error} status={status} />
    </div>
  );
}
