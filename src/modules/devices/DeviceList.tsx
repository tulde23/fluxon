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

/**
 * A simulator's family, for folding the switched-off ones (2026-12-11): the Mac holds a
 * simulator for every iPhone, iPad and watch Xcode ships, and the list ran to eighteen.
 */
export const SimFamilies = ['iphone', 'ipad', 'watch', 'tv', 'vision'] as const;
export type SimFamily = (typeof SimFamilies)[number];

export function simFamily(device: Pick<Device, 'name' | 'os' | 'formFactor'>): SimFamily {
  if (device.formFactor === 'watch' || /^watchOS /.test(device.os ?? '')) {
    return 'watch';
  }

  if (/^tvOS /.test(device.os ?? '') || /apple tv/i.test(device.name)) {
    return 'tv';
  }

  if (/^(visionOS|xrOS) /.test(device.os ?? '') || /vision/i.test(device.name)) {
    return 'vision';
  }

  return /ipad/i.test(device.name) ? 'ipad' : 'iphone';
}

/**
 * A device's shape, for the glyph on its row (2026-12-11): a phone, a tablet, a watch, a TV or
 * a headset, whatever runs it (emulator, simulator or the real thing).
 */
export type DeviceShape = 'phone' | 'tablet' | 'watch' | 'tv' | 'headset';

export function deviceShape(device: Pick<Device, 'platform' | 'name' | 'os' | 'formFactor' | 'avd'>): DeviceShape {
  if (device.platform === 'ios') {
    return ({ iphone: 'phone', ipad: 'tablet', watch: 'watch', tv: 'tv', vision: 'headset' } as const)[simFamily(device)];
  }

  if (device.formFactor === 'watch') {
    return 'watch';
  }

  const names = [device.name, device.avd].filter(Boolean).join(' ');

  return /(^|[^a-z])tv([^a-z]|$)|television/i.test(names) ? 'tv' : /tablet|fold/i.test(names) ? 'tablet' : 'phone';
}

const ShapeGlyphs: Record<DeviceShape, string> = { phone: Glyphs.phone, tablet: Glyphs.tablet, watch: Glyphs.watch, tv: Glyphs.tv, headset: Glyphs.headset };
const FamilyShapes: Record<SimFamily, DeviceShape> = { iphone: 'phone', ipad: 'tablet', watch: 'watch', tv: 'tv', vision: 'headset' };

function ShapeGlyph({ shape, className }: { readonly shape: DeviceShape; readonly className: string }) {
  return (
    <svg className={className} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ShapeGlyphs[shape]} />
    </svg>
  );
}

/** Whether a device stays in view when its family is folded: anything not a switched-off simulator, and the chosen one. */
export const alwaysShown = (device: Device, chosen: string | null): boolean => device.kind !== 'simulator' || device.state !== 'shutdown' || device.id === chosen;

/** Which families are open, per viewer: a convenience, so browser storage. */
const OpenKey = 'fluxon.devices.openFamilies';

function readOpen(): Set<string> {
  try {
    const found = JSON.parse(localStorage.getItem(OpenKey) ?? '[]') as unknown;

    return new Set(Array.isArray(found) ? found.filter((each): each is string => typeof each === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Its state in a word: a running simulator is "booted", as simctl says it. */
export const stateWord = (device: Device) => t(`list.states.${device.state === 'running' && device.kind === 'simulator' ? 'booted' : device.state}`);

/**
 * Every device down the left (2026-12-10, the Devices redesign; board 6): each machine's,
 * running first, each row a state dot (filled when running, a ring when off), the name, its
 * kind in its platform's colour and its state on the right; a physical device in the warning
 * colour (issue #75: say which is which before anything is picked). A search narrows it once
 * the list is long; Connect a watch and Refresh are at the top. It is the list Tests ticks devices from.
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
  const [open, setOpen] = useState<Set<string>>(readOpen);
  const needle = normalise(query);

  const toggle = (key: string) =>
    setOpen((now) => {
      const next = new Set(now);

      if (!next.delete(key)) {
        next.add(key);
      }

      try {
        localStorage.setItem(OpenKey, JSON.stringify([...next]));
      } catch {
        // Only a convenience: the family is still open or closed.
      }

      return next;
    });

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
      {/* At the top (2026-12-11): at the foot, Connect a watch sat below every simulator. */}
      <div className="device-list-actions">
        <button type="button" className="dashed-button" aria-expanded={watchOpen} onClick={onConnectWatch}>
          {t('list.connectWatch')}
        </button>
        <IconButton label={t('actions.refresh')} path={Glyphs.refresh} spinning={refreshing} disabled={refreshing} onClick={onRefresh} />
      </div>
      {devices.length > 8 ? (
        <input className="field" type="search" placeholder={t('list.find')} aria-label={t('list.find')} value={query} onChange={(event) => setQuery(event.target.value)} />
      ) : null}
      {groups.length === 0 ? <p className="muted small">{common('picker.none')}</p> : null}
      {groups.map((group) => (
        <section key={group.machine}>
          <h4 className="device-list-machine">{common(`machines.${group.machine}`)}</h4>
          <ul>
            {/* A search shows every match; otherwise switched-off simulators fold by family. */}
            {(needle ? group.devices : group.devices.filter((device) => alwaysShown(device, value))).map((device) => (
              <Row key={device.id} device={device} chosen={device.id === value} onChoose={onChange} />
            ))}
          </ul>
          {needle
            ? null
            : SimFamilies.map((family) => {
                const folded = group.devices.filter((device) => !alwaysShown(device, value) && simFamily(device) === family);
                const key = `${group.machine}:${family}`;
                const isOpen = open.has(key);

                if (folded.length === 0) {
                  return null;
                }

                return (
                  <div key={family} className="device-fold">
                    <button type="button" className={isOpen ? 'device-fold-head open' : 'device-fold-head'} aria-expanded={isOpen} onClick={() => toggle(key)}>
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9 6l6 6-6 6" />
                      </svg>
                      <ShapeGlyph shape={FamilyShapes[family]} className="device-fold-shape" />
                      <span>{t(`list.families.${family}`)}</span>
                      <span className="device-fold-count">{folded.length}</span>
                    </button>
                    {isOpen ? (
                      <ul>
                        {folded.map((device) => (
                          <Row key={device.id} device={device} chosen={false} onChoose={onChange} />
                        ))}
                      </ul>
                    ) : null}
                  </div>
                );
              })}
        </section>
      ))}
      <div className="device-list-foot">
        <p className="muted small">{t('list.note')}</p>
      </div>
    </nav>
  );
}

/** One device's row: its state dot, name, kind in its platform's colour, and state. */
function Row({ device, chosen, onChoose }: { readonly device: Device; readonly chosen: boolean; readonly onChoose: (id: string) => void }) {
  return (
    <li>
      <button
        type="button"
        className={['device-row', chosen ? 'chosen' : '', device.kind === 'physical' ? 'physical' : '', device.state === 'running' ? 'running' : ''].filter(Boolean).join(' ')}
        aria-current={chosen ? 'true' : undefined}
        data-tip={device.name}
        data-tip-hint={[device.os, device.address].filter(Boolean).join(' · ') || undefined}
        onClick={() => onChoose(device.id)}
      >
        <span className={device.state === 'running' ? 'state-dot on' : 'state-dot'} aria-hidden="true" />
        <ShapeGlyph shape={deviceShape(device)} className={`device-row-shape ${device.kind === 'physical' ? 'physical' : device.platform}`} />
        <span className="device-row-text">
          <span className="device-row-name">{device.name}</span>
          <span className={`device-row-kind ${device.kind === 'physical' ? 'physical' : device.platform}`}>{kindLine(device)}</span>
        </span>
        <span className="device-row-state">{stateWord(device)}</span>
      </button>
    </li>
  );
}
