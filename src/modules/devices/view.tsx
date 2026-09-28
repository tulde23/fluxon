import { useCallback, useEffect, useRef, useState } from 'react';

import devicesText from '../../../locales/en-US/devices.json';
import { createT } from '../../shared/i18n.ts';
import type { Device, DeviceList, MachineId } from '../../shared/types.ts';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import './devices.css';

const t = createT(devicesText);

const Machines: readonly MachineId[] = ['local', 'mac'];

/** How often "keep refreshing" asks for a new screenshot. adb takes about a second. */
const RefreshMs = 2_000;

function Devices() {
  const [list, setList] = useState<DeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<Record<string, 'boot' | 'shot'>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shot, setShot] = useState<{ device: Device; png: string } | null>(null);
  const [keepRefreshing, setKeepRefreshing] = useState(false);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    setLoading(true);

    try {
      setList(await window.orb.devices.list());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const track = (id: string, action: 'boot' | 'shot' | null) =>
    setBusy((current) => {
      const next = { ...current };

      if (action) {
        next[id] = action;
      } else {
        delete next[id];
      }

      return next;
    });

  const fail = (id: string, error: unknown) => setErrors((current) => ({ ...current, [id]: message(error) }));
  const clear = (id: string) =>
    setErrors((current) => {
      const { [id]: _gone, ...rest } = current;

      return rest;
    });

  const boot = async (device: Device) => {
    track(device.id, 'boot');
    clear(device.id);

    try {
      await window.orb.devices.boot(device.id);
      await refresh();
    } catch (error) {
      fail(device.id, error);
    } finally {
      track(device.id, null);
    }
  };

  const screenshot = useCallback(async (device: Device, quiet = false) => {
    if (inFlight.current) {
      return;
    }

    inFlight.current = true;

    if (!quiet) {
      track(device.id, 'shot');
    }

    try {
      const png = await window.orb.devices.screenshot(device.id);

      setShot({ device, png });
      clear(device.id);
    } catch (error) {
      fail(device.id, error);
      setKeepRefreshing(false);
    } finally {
      inFlight.current = false;
      track(device.id, null);
    }
  }, []);

  useEffect(() => {
    if (!keepRefreshing || !shot) {
      return;
    }

    const timer = setInterval(() => void screenshot(shot.device, true), RefreshMs);

    return () => clearInterval(timer);
  }, [keepRefreshing, shot?.device.id, screenshot]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="devices">
      <section className="list">
        <div className="toolbar">
          <button onClick={() => void refresh()} disabled={loading}>
            {loading ? t('actions.loading') : t('actions.refresh')}
          </button>
        </div>
        {Machines.map((machine) => {
          const status = list?.machines.find((entry) => entry.id === machine);
          const devices = list?.devices.filter((device) => device.machine === machine) ?? [];

          return (
            <div key={machine} className="machine">
              <h2>{common(`machines.${machine}`)}</h2>
              {status && !status.reachable && (
                <p className="problem">{t('machine.unreachable', { error: status.error ?? '' })}</p>
              )}
              {status?.reachable && status.error && (
                <p className="problem">{t('machine.adbError', { error: status.error })}</p>
              )}
              {status?.reachable && devices.length === 0 && <p className="muted">{t('machine.empty')}</p>}
              {devices.map((device) => (
                <DeviceRow
                  key={device.id}
                  device={device}
                  busy={busy[device.id]}
                  error={errors[device.id]}
                  selected={shot?.device.id === device.id}
                  onBoot={() => void boot(device)}
                  onShot={() => void screenshot(device)}
                />
              ))}
            </div>
          );
        })}
      </section>
      <section className="viewer">
        {shot ? (
          <>
            <div className="toolbar">
              <span>{t('screenshot.of', { name: shot.device.name, machine: common(`machines.${shot.device.machine}`) })}</span>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={keepRefreshing}
                  onChange={(event) => setKeepRefreshing(event.target.checked)}
                />
                {t('actions.keepRefreshing')}
              </label>
            </div>
            <img className="screen" src={`data:image/png;base64,${shot.png}`} alt={t('screenshot.alt', { name: shot.device.name })} />
          </>
        ) : (
          <p className="muted centered">{t('screenshot.empty')}</p>
        )}
      </section>
    </div>
  );
}

interface DeviceRowProps {
  readonly device: Device;
  readonly busy?: 'boot' | 'shot';
  readonly error?: string;
  readonly selected: boolean;
  readonly onBoot: () => void;
  readonly onShot: () => void;
}

function DeviceRow({ device, busy, error, selected, onBoot, onShot }: DeviceRowProps) {
  const running = device.state === 'running';

  return (
    <div className={`device ${device.kind}${selected ? ' selected' : ''}`}>
      <div className="line">
        <span className={`badge ${device.kind}`}>{common(`kind.${device.kind}`)}</span>
        <span className="name">{device.name}</span>
        <span className={`state ${device.state}`}>{common(`state.${device.state}`)}</span>
      </div>
      <div className="line">
        <code className="address" title={device.address ?? device.avd}>{device.address ?? device.avd}</code>
        {device.os && <span className="muted">{device.os}</span>}
        <span className="spacer" />
        {!running && device.state !== 'unauthorized' && device.state !== 'offline' && (
          <button onClick={onBoot} disabled={busy !== undefined}>
            {busy === 'boot' ? t('actions.booting') : t('actions.boot')}
          </button>
        )}
        {running && (
          <button onClick={onShot} disabled={busy !== undefined}>
            {t('actions.screenshot')}
          </button>
        )}
      </div>
      {device.kind === 'physical' && <p className="warning">{t('physicalWarning')}</p>}
      {error && <p className="problem">{common('error', { error })}</p>}
    </div>
  );
}

/** A phone in front of a monitor: one list across both machines. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="4" width="14" height="10" rx="1.5" />
    <path d="M6 18h6M9 14v4" />
    <rect x="15" y="8" width="7" height="13" rx="1.5" />
    <path d="M18 18h1" />
  </svg>
);

export const devicesView: ModuleView = {
  title: t('title'),
  group: 'devices',
  icon: Icon,
  View: Devices,
};
