import { useMemo, useState } from 'react';

import type { Device, MachineId } from '../../shared/types.ts';
import { common } from '../../ui/text.ts';
import { t } from './tools/shared.tsx';
import '../../ui/picker.css';

const Machines: readonly MachineId[] = ['local', 'mac'];

const normalise = (text: string) => text.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Every device down the left (2026-12-10, the Devices redesign): each machine's, running first,
 * each with its kind badge, OS and state, a physical device in the warning colour as the picker
 * draws it (issue #75: say which is which before anything is picked). A search narrows it once
 * the list is long. It replaced the picker in the bar, which hid the list behind a click.
 */
export function DeviceList({ devices, value, onChange }: { readonly devices: readonly Device[]; readonly value: string | null; readonly onChange: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const needle = normalise(query);
  const groups = useMemo(
    () =>
      Machines.map((machine) => ({
        machine,
        devices: devices
          .filter((device) => device.machine === machine)
          .filter((device) => !needle || normalise([device.name, device.os, device.address, device.avd, common(`kind.${device.kind}`)].filter(Boolean).join(' ')).includes(needle))
          .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.name.localeCompare(b.name)),
      })).filter((group) => group.devices.length > 0),
    [devices, needle],
  );

  return (
    <nav className="device-list" aria-label={t('list.title')}>
      {devices.length > 6 ? (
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
                  onClick={() => onChange(device.id)}
                >
                  <span className={`dot ${device.state}`} data-tip={common(`state.${device.state}`)} />
                  <span className="device-row-text">
                    <span className="device-row-name">{device.name}</span>
                    <span className="muted small">{[common(`kind.${device.kind}`), device.os].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
