import { useCallback, useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import type { AppAction, Build, InstalledApp, MetroStatus } from '../api.ts';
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
                    {new Date(build.modified).toLocaleString()} · {build.needsMetro ? t('app.needsMetro') : t('app.noMetro')} · {build.file}
                  </option>
                ))}
              </select>
              <IconButton
                tone="primary"
                label={busy === 'install' ? t('app.installing') : t('app.install')}
                path={Glyphs.install}
                disabled={busy !== null || !buildId}
                onClick={installChosen}
              />
              <IconButton label={t('app.refreshBuilds')} path={Glyphs.refresh} onClick={() => void loadBuilds()} />
            </div>
          )}
        </Gate>
      </section>

      <section>
        <div className="row wrap">
          <Gate device={device} caps={caps} need="launch">
            <IconButton tone="primary" label={t('app.launch')} path={Glyphs.run} disabled={busy !== null} onClick={() => act('launch')} />
            <IconButton label={t('app.stop')} path={Glyphs.stop} disabled={busy !== null} onClick={() => act('stop')} />
          </Gate>
          {caps.clear && (
            <IconButton
              label={t('app.clear')}
              path={Glyphs.erase}
              disabled={busy !== null}
              onClick={() => act('clear', t('app.confirmClear', { name: device.name }))}
            />
          )}
          {caps.uninstall && (
            <IconButton
              tone="danger"
              label={t('app.uninstall')}
              path={Glyphs.trash}
              disabled={busy !== null}
              onClick={() => act('uninstall', t('app.confirmUninstall', { name: device.name }))}
            />
          )}
        </div>
      </section>

      {caps.crash && (
        <section>
          <IconButton label={t('app.crash')} path={Glyphs.crash} disabled={busy !== null} onClick={() => act('crash')} />
          <p className="muted small">{t('app.crashHint')}</p>
        </section>
      )}

      {caps.metro && <MetroSection deviceId={device.id} needed={builds.find((build) => build.id === buildId)?.needsMetro === true} />}

      <Outcome error={error} status={status} />
    </div>
  );
}

/** The newest Metro lines shown; the rest are Metro being chatty about bundling. */
const MetroTail = 40;

/**
 * Metro for the debug build, beside the install that needs it.
 *
 * Start runs `expo start --dev-client` on this PC (it keeps running until Stop or until
 * orb-insights closes); Connect & open points this device at it by `adb reverse` and
 * opens the debug build straight onto the server. A Metro started in a terminal is
 * recognised as running and used as it is, but only one started here can be stopped.
 */
function MetroSection({ deviceId, needed }: { deviceId: string; needed: boolean }) {
  const [metro, setMetro] = useState<MetroStatus | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(async () => {
    const found = await window.orb.devices.metroStatus();

    setMetro(found);
    setLines((current) => (current.length === 0 ? [...found.lines].slice(-MetroTail) : current));
  }, []);

  useEffect(() => {
    void refresh();

    const timer = setInterval(() => void refresh(), 5_000);
    const offLines = window.orb.devices.onMetroLines((batch) => setLines((current) => [...current, ...batch].slice(-MetroTail)));
    const offEnd = window.orb.devices.onMetroEnd(() => void refresh());

    return () => {
      clearInterval(timer);
      offLines();
      offEnd();
    };
  }, [refresh]);

  const state = !metro ? t('metro.checking') : metro.running ? (metro.ours ? t('metro.runningHere') : t('metro.runningElsewhere')) : t('metro.stopped');

  return (
    <section>
      <h3>{t('metro.title')}</h3>
      <p className={metro?.running ? 'ok small' : 'muted small'}>{state}</p>
      {needed && !metro?.running && <p className="muted small">{t('metro.neededHint')}</p>}
      <div className="row wrap">
        {!metro?.running && (
          <IconButton
            tone="primary"
            label={t('metro.start')}
            path={Glyphs.run}
            disabled={busy !== null}
            onClick={() =>
              void run('start', async () => {
                setLines([]);
                await window.orb.devices.metroStart();
                await refresh();

                return t('metro.started');
              })
            }
          />
        )}
        {metro?.ours && (
          <IconButton
            label={t('metro.stop')}
            path={Glyphs.stop}
            disabled={busy !== null}
            onClick={() => void run('stop', async () => window.orb.devices.metroStop().then(refresh))}
          />
        )}
        {metro?.running && (
          <IconButton
            tone="primary"
            label={t('metro.connect')}
            path={Glyphs.plug}
            disabled={busy !== null}
            onClick={() =>
              void run('connect', async () => {
                await window.orb.devices.metroConnect(deviceId, true);

                return t('metro.connected');
              })
            }
          />
        )}
      </div>
      <p className="muted small">{t('metro.connectHint')}</p>
      {metro?.ours && lines.length > 0 && (
        <div className="log-lines metro-lines">
          {lines.map((line, index) => (
            <div key={index} className="log-line">
              {line}
            </div>
          ))}
        </div>
      )}
      <Outcome error={error} status={status} />
    </section>
  );
}
