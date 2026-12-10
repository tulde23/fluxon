import { useCallback, useState } from 'react';

import devicesText from '../../../../locales/en-US/devices.json';
import { createT } from '../../../shared/i18n.ts';
import type { Device } from '../../../shared/types.ts';
import { message } from '../../../ui/module.ts';
import { common } from '../../../ui/text.ts';
import type { Capabilities, DevicesConfig, InstalledApp } from '../api.ts';
import type { DeviceApp } from '../deviceApps.ts';

const base = createT(devicesText);

/**
 * The name the words call the app by (`{{app}}`): the one the Devices tab is showing,
 * set by its view as the device changes (setAppName), "the app" before it knows. One per
 * page, as each project's tab is a page of its own.
 */
let appName = base('theApp');

export const setAppName = (name: string | undefined): void => {
  appName = name ?? base('theApp');
};

export const t: typeof base = (key, values) => base(key, { app: appName, ...values });

export interface ToolProps {
  readonly device: Device;
  readonly caps: Capabilities;

  /**
   * Counts the device list's own refreshes (`ListRefreshMs`), so a tool can look again
   * on the same beat rather than run a timer of its own. Optional: `Gate` takes the
   * props without it.
   */
  readonly tick?: number;

  /** The tab's app on this device (deviceApps.ts), and what the project offers for it. */
  readonly app?: DeviceApp;
  readonly config?: DevicesConfig;

  /** What the App tool last read of the installed app, so the screen's header can name it. */
  readonly onAppInfo?: (info: InstalledApp | null) => void;
}

/** Why a device cannot do something, in the words the panel shows beside the control. */
export function reason(device: Device, need: keyof Capabilities): string {
  if (device.state !== 'running' && need !== 'crashReports') {
    return t('reasons.notRunning');
  }

  if (need === 'push') {
    return device.platform === 'android' ? t('reasons.pushAndroid') : t('reasons.simulatorOnly');
  }

  if (need === 'location') {
    return t('reasons.virtualOnly');
  }

  if (need === 'battery') {
    return t('reasons.batteryVirtualOnly');
  }

  if ((need === 'install' || need === 'record') && device.platform === 'android') {
    return t('reasons.localOnly');
  }

  return t('reasons.androidOnly');
}

/** Renders `children` when the device can, and the reason when it cannot. */
export function Gate({ device, caps, need, children }: ToolProps & { need: keyof Capabilities; children: React.ReactNode }) {
  return caps[need] ? <>{children}</> : <p className="muted small">{reason(device, need)}</p>;
}

/**
 * One action at a time per tool: a busy flag for the buttons, the error if it failed,
 * and a line saying what happened if it did not.
 */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const run = useCallback(async (name: string, work: () => Promise<string | void>) => {
    setBusy(name);
    setError(null);
    setStatus(null);

    try {
      const done = await work();

      setStatus(done ?? null);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  }, []);

  return { busy, error, status, run, setStatus };
}

export function Outcome({ error, status }: { error: string | null; status: string | null }) {
  if (error) {
    return <p className="problem small">{common('error', { error })}</p>;
  }

  return status ? <p className="ok small">{status}</p> : null;
}
