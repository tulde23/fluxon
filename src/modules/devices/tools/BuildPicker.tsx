import { useEffect, useId, useRef, useState } from 'react';

import type { Build } from '../api.ts';
import { t } from './shared.tsx';
import '../../../ui/picker.css';

/**
 * A build's file, cut to its last two folders and its name (2026-10-14).
 *
 * A simulator build sits under `DerivedData/Orbit-<hash>/Build/Products/…`, and the
 * whole of it pushed the date and kind out of a select the panel's width. The folder
 * nearest the file is the one that says what it is (`Debug-watchsimulator`);
 * the full path is the option's popover.
 */
export function shortBuildPath(file: string): string {
  // Android builds are this PC's Windows paths, simulator builds the Mac's.
  const parts = file.split(/[\\/]/);

  // The file and the folder holding it (2026-12-11): `Release-iphonesimulator/Orbit.app`. A
  // leading `…/` and a third folder pushed the file's own name out of the select's width.
  return parts.slice(-2).join('/');
}

/** Whether it needs Metro, as a chip coloured like the device picker's kind badge. */
function Chip({ build }: { build: Build }) {
  return <span className={`badge ${build.needsMetro ? 'warn' : 'ok'}`}>{build.needsMetro ? t('app.needsMetro') : t('app.noMetro')}</span>;
}

function Summary({ build }: { build: Build }) {
  return (
    <>
      <Chip build={build} />
      <span className="name">{new Date(build.modified).toLocaleString()}</span>
      <span className="muted path">{shortBuildPath(build.file)}</span>
    </>
  );
}

/**
 * The builds that fit a device, in the device picker's shape: a chip before each, so
 * which ones need Metro is read before anything is chosen, the way a physical device is
 * in the device list. A listbox in the ARIA sense: arrows move, Enter or Space chooses,
 * Escape closes. No search: there are a handful, newest first.
 */
export function BuildPicker({
  builds,
  value,
  onChange,
}: {
  readonly builds: readonly Build[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const selected = builds.find((build) => build.id === value);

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
    setCursor(Math.max(0, builds.findIndex((build) => build.id === value)));
    setOpen(true);
  };

  const choose = (build: Build) => {
    onChange(build.id);
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();

      if (!open) {
        show();

        return;
      }

      const step = event.key === 'ArrowDown' ? 1 : -1;

      setCursor((current) => (current + step + builds.length) % Math.max(builds.length, 1));
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault();

      const build = builds[cursor];

      if (build) {
        choose(build);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="picker build-picker" ref={root}>
      <button
        ref={button}
        type="button"
        className="build-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={t('app.buildChoice')}
        aria-activedescendant={open ? `${listId}-${cursor}` : undefined}
        data-tip={selected?.file}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        {selected ? <Summary build={selected} /> : <span className="muted">{t('app.buildChoice')}</span>}
        <svg className="caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <ul className="picker-list" id={listId} role="listbox" aria-label={t('app.buildChoice')}>
          {builds.map((build, index) => (
            <li
              key={build.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={build.id === value}
              className={['picker-option', index === cursor ? 'cursor' : '', build.id === value ? 'chosen' : ''].join(' ')}
              data-tip={build.file}
              onMouseMove={() => index !== cursor && setCursor(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(build);
              }}
            >
              <Summary build={build} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
