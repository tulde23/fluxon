import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { Device, MachineId } from '../shared/types.ts';
import { common } from './text.ts';
import './picker.css';

const Machines: readonly MachineId[] = ['local', 'mac'];

interface DevicePickerProps {
  readonly devices: readonly Device[];
  readonly value: string | null;
  readonly onChange: (id: string) => void;
}

/**
 * Underscores read as spaces on both sides, because AVD names are `Wear_Small_Round`
 * and nobody types that: "wear small" matched nothing until this.
 */
const normalise = (text: string) => text.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

/** What typing matches: the name, the OS, the serial or UDID, and the kind as read. */
function haystack(device: Device): string {
  return normalise(
    [device.name, device.os, device.address, device.avd, common(`kind.${device.kind}`)].filter(Boolean).join(' '),
  );
}

/**
 * One device, chosen from every machine, by searching.
 *
 * Shared by any module that acts on a single device. Each option carries its kind
 * badge and state, and a physical device keeps its warning colour here too, because
 * issue #75 was a phone chosen by a name that also belonged to an emulator: the list
 * must say which is which before anything is picked, not after. Running devices come
 * first within each machine, since those are the ones a screen can be taken of.
 *
 * A combobox in the ARIA sense: arrows move, Enter chooses, Escape closes.
 */
export function DevicePicker({ devices, value, onChange }: DevicePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  const selected = devices.find((device) => device.id === value);

  const options = useMemo(() => {
    const needle = normalise(query);

    return Machines.flatMap((machine) =>
      devices
        .filter((device) => device.machine === machine)
        .filter((device) => needle === '' || haystack(device).includes(needle))
        .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running')),
    );
  }, [devices, query]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', close);

    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const show = () => {
    setQuery('');
    setCursor(Math.max(0, options.findIndex((device) => device.id === value)));
    setOpen(true);
  };

  const choose = (device: Device) => {
    onChange(device.id);
    setOpen(false);
    input.current?.blur();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();

      if (!open) {
        show();

        return;
      }

      const step = event.key === 'ArrowDown' ? 1 : -1;

      setCursor((current) => (current + step + options.length) % Math.max(options.length, 1));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();

      const device = options[cursor];

      if (device) {
        choose(device);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  let lastMachine: MachineId | null = null;

  return (
    <div className={selected?.kind === 'physical' ? 'picker physical' : 'picker'} ref={root}>
      {selected && !open && <span className={`badge ${selected.kind}`}>{common(`kind.${selected.kind}`)}</span>}
      <input
        ref={input}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[cursor] ? `${listId}-${cursor}` : undefined}
        placeholder={common('picker.placeholder')}
        value={open ? query : (selected?.name ?? '')}
        onFocus={show}
        onClick={() => !open && show()}
        onChange={(event) => {
          setQuery(event.target.value);
          setCursor(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {selected && !open && (
        <span className={`dot ${selected.state}`} data-tip={common(`state.${selected.state}`)} />
      )}
      {open && (
        <ul className="picker-list" id={listId} role="listbox">
          {options.length === 0 && <li className="picker-empty">{common('picker.none')}</li>}
          {options.map((device, index) => {
            const heading = device.machine !== lastMachine;

            lastMachine = device.machine;

            return (
              <li key={device.id} role="presentation">
                {heading && <div className="picker-machine">{common(`machines.${device.machine}`)}</div>}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={device.id === value}
                  className={[
                    'picker-option',
                    device.kind,
                    index === cursor ? 'cursor' : '',
                    device.id === value ? 'chosen' : '',
                  ].join(' ')}
                  // Move, not enter: the list redraws under a pointer resting over it as
                  // somebody types, and `mouseenter` then drags the highlight away from
                  // the top match, so Enter chose whatever landed under the mouse.
                  onMouseMove={() => index !== cursor && setCursor(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(device);
                  }}
                >
                  <span className={`badge ${device.kind}`}>{common(`kind.${device.kind}`)}</span>
                  <span className="name">{device.name}</span>
                  {device.os && <span className="muted">{device.os}</span>}
                  <span className={`state ${device.state}`}>
                    <span className={`dot ${device.state}`} />
                    {common(`state.${device.state}`)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
