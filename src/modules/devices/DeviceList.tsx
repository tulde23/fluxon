import { useMemo, useState } from 'react';

import type { Device, MachineId } from '../../shared/types.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { common } from '../../ui/text.ts';
import { t } from './tools/shared.tsx';
import '../../ui/picker.css';

const Machines: readonly MachineId[] = ['local', 'mac'];

const normalise = (text: string) => text.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

/** An Android device reached over Wi-Fi: by `ip:port`, or by the name discovery gives it. */
export const overWifi = (device: Device) => device.platform === 'android' && device.address !== undefined && /:\d+$|_adb-tls-connect/.test(device.address);

/**
 * A device's second line: what it is, and for a physical one how it is reached, as the
 * board says it ("emulator", "phone · USB", "watch · Wi-Fi", "simulator").
 */
export function kindLine(device: Device): string {
  if (device.kind !== 'physical') {
    return t(`list.kinds.${device.kind}`);
  }

  const form = t(`list.kinds.${device.formFactor}`);

  return device.platform === 'android' && device.state === 'running' ? `${form} · ${t(`list.links.${overWifi(device) ? 'wifi' : 'usb'}`)}` : form;
}

/** Its state in a word: a running simulator is "booted", as simctl says it. */
export const stateWord = (device: Device) => t(`list.states.${device.state === 'running' && device.kind === 'simulator' ? 'booted' : device.state}`);

/**
 * Every device down the left (2026-12-10, the Devices redesign; board 6): each machine's,
 * running first, each row a state dot (filled when running, a ring when off), the name, its
 * kind in its platform's colour and its state on the right; a physical device in the warning
 * colour (issue #75: say which is which before anything is picked). A search narrows it once
 * the list is long; Connect a watch is at the foot. It is the list Tests ticks devices from.
 */
export function DeviceList({
  devices,
  value,
  onChange,
  onConnectWatch,
  watchOpen,
  onRefresh,
  refreshing,
}: {
  readonly devices: readonly Device[];
  readonly value: string | null;
  readonly onChange: (id: string) => void;
  readonly onConnectWatch: () => void;
  readonly watchOpen: boolean;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}) {
  const [query, setQuery] = useState('');
  const needle = normalise(query);
  const groups = useMemo(
    () =>
      Machines.map((machine) => ({
        machine,
        devices: devices
          .filter((device) => device.machine === machine)
          .filter((device) => !needle || normalise([device.name, device.os, device.address, device.avd, kindLine(device)].filter(Boolean).join(' ')).includes(needle))
          .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.name.localeCompare(b.name)),
      })).filter((group) => group.devices.length > 0),
    [devices, needle],
  );

  return (
    <nav className="device-list" aria-label={t('list.title')}>
      {devices.length > 8 ? (
        <input className="field" type="search" placeholder={t('list.find')} aria-label={t('list.find')} value={query} onChange={(event) => setQuery(event.target.value)} />
      ) : null}
      {groups.length === 0 ? <p className="muted small">{common('picker.none')}</p> : null}
      {groups.map((group) => (
        <section key={group.machine}>
          <h4 className="device-list-machine">{common(`machines.${group.machine}`)}</h4>
          <ul>
            {group.devices.map((device) => (
              <li key={device.id}>
                <button
                  type="button"
                  className={['device-row', device.id === value ? 'chosen' : '', device.kind === 'physical' ? 'physical' : '', device.state === 'running' ? 'running' : ''].filter(Boolean).join(' ')}
                  aria-current={device.id === value ? 'true' : undefined}
                  data-tip={device.name}
                  data-tip-hint={[device.os, device.address].filter(Boolean).join(' · ') || undefined}
                  onClick={() => onChange(device.id)}
                >
                  <span className={device.state === 'running' ? 'state-dot on' : 'state-dot'} aria-hidden="true" />
                  <span className="device-row-text">
                    <span className="device-row-name">{device.name}</span>
                    <span className={`device-row-kind ${device.kind === 'physical' ? 'physical' : device.platform}`}>{kindLine(device)}</span>
                  </span>
                  <span className="device-row-state">{stateWord(device)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="device-list-foot">
        <div className="device-list-actions">
          <button type="button" className="dashed-button" aria-expanded={watchOpen} onClick={onConnectWatch}>
            {t('list.connectWatch')}
          </button>
          <IconButton label={t('actions.refresh')} path={Glyphs.refresh} spinning={refreshing} disabled={refreshing} onClick={onRefresh} />
        </div>
        <p className="muted small">{t('list.note')}</p>
      </div>
    </nav>
  );
}
