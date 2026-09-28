import { useCallback, useEffect, useRef, useState } from 'react';

import devicesText from '../../../locales/en-US/devices.json';
import { createT } from '../../shared/i18n.ts';
import type { Device, DeviceList } from '../../shared/types.ts';
import { DevicePicker } from '../../ui/DevicePicker.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import './devices.css';

const t = createT(devicesText);

/** How often "keep refreshing" asks for a new screenshot. adb takes about a second. */
const RefreshMs = 2_000;

/** The chosen device, remembered for this viewer; see App.tsx on storage. */
const ChosenKey = 'orb-insights.devices.chosen';

function remembered(): string | null {
  try {
    return localStorage.getItem(ChosenKey);
  } catch {
    return null;
  }
}

function remember(id: string): void {
  try {
    localStorage.setItem(ChosenKey, id);
  } catch {
    // A nicety; the picker simply starts empty next time.
  }
}

/**
 * Choose a device, see its screen.
 *
 * That is the whole of this module today, so the screen gets the room and the choice
 * is one control. Choosing a running device takes a screenshot at once; choosing one
 * that is off offers to boot it, and the screenshot follows when it is up.
 */
function Devices() {
  const [list, setList] = useState<DeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(remembered);
  const [busy, setBusy] = useState<'boot' | 'shot' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<{ deviceId: string; png: string } | null>(null);
  const [keepRefreshing, setKeepRefreshing] = useState(false);
  const inFlight = useRef(false);

  const chosen = list?.devices.find((device) => device.id === chosenId);
  const running = chosen?.state === 'running';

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

  const screenshot = useCallback(async (device: Device, quiet = false) => {
    if (inFlight.current) {
      return;
    }

    inFlight.current = true;

    if (!quiet) {
      setBusy('shot');
    }

    try {
      setShot({ deviceId: device.id, png: await window.orb.devices.screenshot(device.id) });
      setError(null);
    } catch (caught) {
      setError(message(caught));
      setKeepRefreshing(false);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }, []);

  // Choosing a running device is asking to see it.
  useEffect(() => {
    if (chosen && running && shot?.deviceId !== chosen.id) {
      void screenshot(chosen);
    }
  }, [chosen?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!keepRefreshing || !chosen || !running) {
      return;
    }

    const timer = setInterval(() => void screenshot(chosen, true), RefreshMs);

    return () => clearInterval(timer);
  }, [keepRefreshing, chosen?.id, running, screenshot]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (id: string) => {
    setChosenId(id);
    remember(id);
    setError(null);
    setKeepRefreshing(false);
  };

  const boot = async (device: Device) => {
    setBusy('boot');
    setError(null);

    try {
      const { address } = await window.orb.devices.boot(device.id);

      // A booted AVD stops being `local:avd:Name` and becomes the emulator serial it
      // was given, so the choice follows it; a simulator keeps its UDID.
      if (device.id.includes(':avd:')) {
        choose(`${device.machine}:serial:${address}`);
      }

      await refresh();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  };

  const problems = (list?.machines ?? []).flatMap((machine) => {
    const name = common(`machines.${machine.id}`);

    if (!machine.reachable) {
      return [t('machine.unreachable', { machine: name, error: machine.error ?? '' })];
    }

    return machine.error ? [t('machine.adbError', { machine: name, error: machine.error })] : [];
  });

  const png = shot && chosen && shot.deviceId === chosen.id ? shot.png : null;

  return (
    <div className="devices">
      <div className="devices-bar">
        <DevicePicker devices={list?.devices ?? []} value={chosenId} onChange={choose} />
        <button
          className="icon-button"
          onClick={() => void refresh()}
          disabled={loading}
          aria-label={t('actions.refresh')}
          title={t('actions.refresh')}
        >
          <svg className={loading ? 'spin' : undefined} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>
        {chosen && !running && chosen.state === 'shutdown' && (
          <button onClick={() => void boot(chosen)} disabled={busy !== null}>
            {busy === 'boot' ? t('actions.booting') : t('actions.boot')}
          </button>
        )}
        <span className="spacer" />
        {chosen && running && (
          <>
            <label className="toggle">
              <input type="checkbox" checked={keepRefreshing} onChange={(event) => setKeepRefreshing(event.target.checked)} />
              {t('actions.keepRefreshing')}
            </label>
            <button onClick={() => void screenshot(chosen)} disabled={busy !== null}>
              {busy === 'shot' ? t('actions.capturing') : t('actions.screenshot')}
            </button>
          </>
        )}
      </div>
      {(problems.length > 0 || chosen?.kind === 'physical' || error) && (
        <div className="devices-notes">
          {chosen?.kind === 'physical' && <p className="warning">{t('physicalWarning')}</p>}
          {error && <p className="problem">{common('error', { error })}</p>}
          {problems.map((problem) => (
            <p key={problem} className="problem">
              {problem}
            </p>
          ))}
        </div>
      )}
      <div className="screen-area">
        {png && chosen ? (
          <img className="screen" src={`data:image/png;base64,${png}`} alt={t('screen.alt', { name: chosen.name })} />
        ) : (
          <p className="muted">
            {!chosen
              ? t('screen.empty')
              : chosen.state === 'shutdown'
                ? t('screen.off', { name: chosen.name })
                : running
                  ? ''
                  : t('screen.unavailable', { name: chosen.name, state: common(`state.${chosen.state}`).toLowerCase() })}
          </p>
        )}
      </div>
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
