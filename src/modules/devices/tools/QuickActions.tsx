import { useCallback, useEffect, useState } from 'react';

import { askConfirm } from '../../../ui/Confirm.tsx';
import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import { common } from '../../../ui/text.ts';
import type { Build, Capabilities } from '../api.ts';
import type { Device } from '../../../shared/types.ts';
import { shortBuildPath } from './BuildPicker.tsx';
import { t } from './shared.tsx';

/**
 * What somebody comes to Devices for (2026-12-11, asked: "boot a device, install something and
 * view the logs"), at the top of the tools: the newest build that fits, installed and launched
 * in one press, then the log; Relaunch beside it. Boot is the screen's toolbar's. The App tool
 * still has every build and every other action.
 */
export function QuickActions({ device, caps, tick, onDone }: { device: Device; caps: Capabilities; tick: number; onDone: () => void }) {
  const [newest, setNewest] = useState<Build | null | undefined>(undefined);
  const [busy, setBusy] = useState<'install' | 'relaunch' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!caps.install) {
      setNewest(null);

      return;
    }

    const found = await window.fluxon.devices.builds(device.id).catch(() => []);

    setNewest(found[0] ?? null);
  }, [device.id, caps.install]);

  useEffect(() => {
    setNote(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (tick) {
      void load();
    }
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => window.fluxon.events.on('job.changed', (job) => job.status === 'succeeded' && void load()), [load]);

  const work = async (kind: 'install' | 'relaunch', steps: () => Promise<void>) => {
    setBusy(kind);
    setNote(null);

    try {
      await steps();
      onDone();
    } catch (error) {
      setNote(common('error', { error: message(error) }));
    } finally {
      setBusy(null);
    }
  };

  const installAndLaunch = async () => {
    if (!newest) {
      return;
    }

    // As the App tool's Install: a real phone is somebody's, so it asks first.
    if (device.kind === 'physical' && !(await askConfirm(t('app.confirmPhysical', { name: device.name })))) {
      return;
    }

    await work('install', async () => {
      await window.fluxon.devices.install(device.id, newest.id);
      await window.fluxon.devices.app(device.id, 'launch');
    });
  };

  const relaunch = () =>
    work('relaunch', async () => {
      await window.fluxon.devices.app(device.id, 'stop');
      await window.fluxon.devices.app(device.id, 'launch');
    });

  if (!caps.install && !caps.launch) {
    return null;
  }

  return (
    <div className="quick-actions">
      <div className="quick-actions-row">
        {caps.install ? (
          <IconButton
            showLabel
            tone="primary"
            label={busy === 'install' ? t('quick.installing') : t('quick.install')}
            hint={newest ? t('quick.installHint', { build: shortBuildPath(newest.file) }) : t('quick.noBuild')}
            path={Glyphs.install}
            spinning={busy === 'install'}
            disabled={busy !== null || !newest}
            onClick={() => void installAndLaunch()}
          />
        ) : null}
        {caps.launch ? (
          <IconButton
            showLabel
            label={busy === 'relaunch' ? t('quick.relaunching') : t('quick.relaunch')}
            hint={t('quick.relaunchHint')}
            path={Glyphs.run}
            spinning={busy === 'relaunch'}
            disabled={busy !== null}
            onClick={() => void relaunch()}
          />
        ) : null}
      </div>
      <p className="muted small quick-actions-note">
        {note ?? (newest ? t('quick.newest', { build: shortBuildPath(newest.file), when: new Date(newest.modified).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }) : newest === null && caps.install ? t('quick.noBuild') : '')}
      </p>
    </div>
  );
}
