import { useCallback, useEffect, useRef, useState } from 'react';

import type { Device, DeviceList } from '../../shared/types.ts';
import { DevicePicker } from '../../ui/DevicePicker.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import { capabilities, type Key } from './api.ts';
import { AppTool } from './tools/AppTool.tsx';
import { ConditionsTool } from './tools/ConditionsTool.tsx';
import { DiagnosticsTool } from './tools/DiagnosticsTool.tsx';
import { LinksTool } from './tools/LinksTool.tsx';
import { LocationTool } from './tools/LocationTool.tsx';
import { LogsTool } from './tools/LogsTool.tsx';
import { PushTool } from './tools/PushTool.tsx';
import { t, type ToolProps } from './tools/shared.tsx';
import { WirelessPanel } from './WirelessPanel.tsx';
import './devices.css';

/** How often "keep refreshing" asks for a new screenshot. adb takes about a second. */
const RefreshMs = 2_000;

/**
 * What the type box offers, as a list under it (2026-10-14): things typed into Orbit
 * while testing it. Values, not sentences, so they stay in code: the seeded test
 * accounts (`scripts/seed-demo.mjs`, `@orbit.test`, which can never reach a person) and
 * map searches for a name, a category and an address. Never a password.
 */
const TypeSamples = [
  'dana@orbit.test',
  'miles@orbit.test',
  'priya@orbit.test',
  'Starbucks',
  'BBQ',
  'parks',
  '1600 Amphitheatre Parkway',
] as const;

/** How often the device list refreshes itself. One list is adb here and simctl over ssh. */
const ListRefreshMs = 10_000;

/** Android's `screenrecord` limit, stated here for the hint; capture.ts enforces it. */
const AndroidRecordMinutes = 3;

const Tools = {
  app: AppTool,
  logs: LogsTool,
  location: LocationTool,
  links: LinksTool,
  conditions: ConditionsTool,
  push: PushTool,
  diagnostics: DiagnosticsTool,
} satisfies Record<string, (props: ToolProps) => React.ReactNode>;

type ToolId = keyof typeof Tools;

/** Each tab's picture, beside its name. A tool without one fails the typecheck. */
const ToolGlyphs: Record<ToolId, string> = {
  app: Glyphs.apps,
  logs: Glyphs.lines,
  location: Glyphs.pin,
  links: Glyphs.pair,
  conditions: Glyphs.sliders,
  push: Glyphs.bell,
  diagnostics: Glyphs.pulse,
};

/**
 * A tab that cannot be used on this device, with why. Only Location so far: Orbit never
 * simulates a position on a physical device (`capabilities`), so its whole tab is off
 * there rather than a tab of controls that each say so.
 */
function unavailableTool(id: ToolId, device: Device): string | null {
  return id === 'location' && device.kind === 'physical' ? t('reasons.virtualOnly') : null;
}

/** Per-viewer conveniences; see App.tsx on storage. */
const ChosenKey = 'orb-insights.devices.chosen';
const ToolKey = 'orb-insights.devices.tool';
const PanelKey = 'orb-insights.devices.panelWidth';

/**
 * The tool panel's width, draggable between these; the screen takes what is left.
 * The floor is the seven tabs on one line, icons included (2026-10-14): narrower, they
 * wrapped onto two. A width remembered from before is raised to it.
 */
const PanelMin = 640;
const PanelMax = 900;
const PanelDefault = 640;

const clampPanel = (width: number) => Math.min(PanelMax, Math.max(PanelMin, Math.round(width)));

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A nicety; it simply starts fresh next time.
  }
}

const elapsed = (ms: number) => {
  const seconds = Math.floor(ms / 1000);

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * Choose a device, see its screen, and act on it.
 *
 * The screen is on the left because most tools want it visible while they work: a tap
 * lands, a link opens, a route moves the dot. The tools are tabs on the right, each
 * disabled with its reason where the device cannot do it. Choosing a running device
 * takes a screenshot at once.
 */
function Devices() {
  const [list, setList] = useState<DeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(() => recall(ChosenKey));
  const [tool, setTool] = useState<ToolId>(() => {
    const stored = recall(ToolKey);

    return stored && stored in Tools ? (stored as ToolId) : 'app';
  });
  const [busy, setBusy] = useState<'boot' | 'shot' | 'shutdown' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<{ deviceId: string; png: string } | null>(null);
  const [keepRefreshing, setKeepRefreshing] = useState(false);
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [wireless, setWireless] = useState(false);
  const [panelWidth, setPanelWidth] = useState(() => clampPanel(Number(recall(PanelKey)) || PanelDefault));
  const inFlight = useRef(false);

  /**
   * Dragging the panel's edge. Listeners go on the window, not the handle, so a fast
   * drag that outruns the handle keeps resizing; the width is saved once, on release.
   */
  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();

    const startX = event.clientX;
    const startWidth = panelWidth;
    let latest = startWidth;

    const move = (moved: PointerEvent) => {
      latest = clampPanel(startWidth + (startX - moved.clientX));
      setPanelWidth(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      keep(PanelKey, String(latest));
    };

    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const nudgePanel = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowLeft' ? 24 : event.key === 'ArrowRight' ? -24 : 0;

    if (step !== 0) {
      event.preventDefault();

      const next = clampPanel(panelWidth + step);

      setPanelWidth(next);
      keep(PanelKey, String(next));
    }
  };

  const chosen = list?.devices.find((device) => device.id === chosenId);
  const caps = chosen ? capabilities(chosen) : null;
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

  /*
   * The list keeps itself current (2026-10-14): a phone plugged in, a watch dropping off
   * Wi-Fi or an emulator booted elsewhere used to wait for the refresh button. Quietly,
   * so the button does not spin every few seconds; never two at once, since a list asks
   * the Mac over ssh; and not while the window is hidden. A failure is left for the next
   * tick or the button, which reports it.
   */
  const listing = useRef(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const tick = async () => {
      if (listing.current || document.hidden) {
        return;
      }

      listing.current = true;

      try {
        setList(await window.orb.devices.list());
        setTick((count) => count + 1);
      } catch {
        // The next tick, or the refresh button, tries again.
      } finally {
        listing.current = false;
      }
    };

    const timer = window.setInterval(() => void tick(), ListRefreshMs);

    return () => window.clearInterval(timer);
  }, []);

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

  useEffect(() => {
    if (recordingSince === null) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 500);

    return () => clearInterval(timer);
  }, [recordingSince]);

  const choose = (id: string) => {
    setChosenId(id);
    keep(ChosenKey, id);
    setError(null);
    setKeepRefreshing(false);
  };

  const chooseTool = (id: ToolId) => {
    setTool(id);
    keep(ToolKey, id);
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

  const shutdown = async (device: Device) => {
    setBusy('shutdown');
    setError(null);
    setKeepRefreshing(false);

    try {
      await window.orb.devices.shutdown(device.id);

      // A stopped emulator goes back to being its AVD, so the choice follows it there.
      if (device.avd && device.id.includes(':serial:')) {
        choose(`${device.machine}:avd:${device.avd}`);
      }

      setShot(null);
      await refresh();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  };

  const guard = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (caught) {
      setError(message(caught));
    }
  };

  /** A wireless device is let go of by address; a USB one cannot be, and is not offered. */
  const disconnectChosen = () =>
    guard(async () => {
      if (chosen) {
        await window.orb.devices.wirelessDisconnect(chosen.id);
        await refresh();
      }
    });

  const download = () =>
    guard(async () => {
      if (chosen && png) {
        setSaved((await window.orb.devices.download(chosen.id, png)).file);
      }
    });

  const toggleRecording = () =>
    guard(async () => {
      if (!chosen) {
        return;
      }

      if (recordingSince === null) {
        await window.orb.devices.recordStart(chosen.id);
        setRecordingSince(Date.now());
        setNow(Date.now());
      } else {
        setRecordingSince(null);
        setSaved((await window.orb.devices.recordStop(chosen.id)).file);
      }
    });

  /** A click on the screenshot, scaled from the image as drawn to the device's pixels. */
  const tapAt = (event: React.MouseEvent<HTMLImageElement>) =>
    guard(async () => {
      if (!chosen || !caps?.input) {
        return;
      }

      const image = event.currentTarget;
      const box = image.getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width) * image.naturalWidth;
      const y = ((event.clientY - box.top) / box.height) * image.naturalHeight;

      await window.orb.devices.tap(chosen.id, x, y);
      setTimeout(() => void screenshot(chosen, true), 600);
    });

  const press = (key: Key) =>
    guard(async () => {
      if (chosen) {
        await window.orb.devices.key(chosen.id, key);
        setTimeout(() => void screenshot(chosen, true), 600);
      }
    });

  const typeBox = useRef<HTMLInputElement>(null);

  const sendText = () =>
    guard(async () => {
      if (chosen && text) {
        await window.orb.devices.type(chosen.id, text);
        setText('');
        setTimeout(() => void screenshot(chosen, true), 600);
      }
    });

  const problems = (list?.machines ?? []).flatMap((machine) => {
    const name = common(`machines.${machine.id}`);

    if (!machine.reachable) {
      return [t('machine.unreachable', { machine: name, error: machine.error ?? '' })];
    }

    return machine.error ? [t('machine.adbError', { machine: name, error: machine.error })] : [];
  });

  const png = shot && chosen && shot.deviceId === chosen.id ? shot.png : null;
  // A remembered tab that this device cannot use shows App instead, and stays remembered.
  const shownTool: ToolId = chosen && unavailableTool(tool, chosen) ? 'app' : tool;
  const Tool = Tools[shownTool];

  return (
    <div className="devices">
      <div className="devices-bar">
        <DevicePicker devices={list?.devices ?? []} value={chosenId} onChange={choose} />
        <IconButton label={t('actions.refresh')} path={Glyphs.refresh} spinning={loading} disabled={loading} onClick={() => void refresh()} />
        {chosen && chosen.state === 'shutdown' && (
          <IconButton
            tone="primary"
            label={busy === 'boot' ? t('actions.booting') : t('actions.boot')}
            path={Glyphs.power}
            spinning={busy === 'boot'}
            disabled={busy !== null}
            onClick={() => void boot(chosen)}
          />
        )}
        {caps?.shutdown && (
          <IconButton
            label={busy === 'shutdown' ? t('actions.shuttingDown') : t('actions.shutdown')}
            path={Glyphs.power}
            disabled={busy !== null}
            onClick={() => void shutdown(chosen!)}
          />
        )}
        <IconButton label={t('wireless.open')} path={Glyphs.wireless} pressed={wireless} expanded={wireless} onClick={() => setWireless(!wireless)} />
        {chosen?.machine === 'local' && chosen.kind === 'physical' && chosen.address && /:\d+$|_adb-tls-connect/.test(chosen.address) && (
          <IconButton label={t('wireless.disconnect')} path={Glyphs.unplug} onClick={() => void disconnectChosen()} />
        )}
        <span className="spacer" />
        {chosen && running && (
          <>
            <IconButton label={t('actions.keepRefreshing')} path={Glyphs.live} pressed={keepRefreshing} onClick={() => setKeepRefreshing(!keepRefreshing)} />
            <IconButton
              tone="primary"
              label={busy === 'shot' ? t('actions.capturing') : t('actions.screenshot')}
              path={Glyphs.camera}
              disabled={busy !== null}
              onClick={() => void screenshot(chosen)}
            />
          </>
        )}
      </div>

      {wireless && (
        <WirelessPanel
          onClose={() => setWireless(false)}
          onConnected={(id) => {
            void refresh().then(() => {
              if (id) {
                choose(id);
              }
            });
          }}
        />
      )}

      {(problems.length > 0 || chosen?.kind === 'physical' || error || saved) && (
        <div className="devices-notes">
          {chosen?.kind === 'physical' && <p className="warning">{t('physicalWarning')}</p>}
          {error && <p className="problem">{common('error', { error })}</p>}
          {problems.map((problem) => (
            <p key={problem} className="problem">
              {problem}
            </p>
          ))}
          {saved && (
            <p className="saved">
              {t('saved.file', { name: saved.split(/[\\/]/).pop() ?? saved })}
              <button className="link" onClick={() => void window.orb.devices.reveal(saved)}>
                {t('saved.reveal')}
              </button>
              <button className="link muted" onClick={() => setSaved(null)}>
                {t('saved.dismiss')}
              </button>
            </p>
          )}
        </div>
      )}

      <div className="devices-body" style={{ gridTemplateColumns: chosen && caps ? `1fr ${panelWidth}px` : '1fr' }}>
        <div className="screen-column">
          <div className="screen-area">
            {png && chosen ? (
              <div className="screen-frame">
                <img
                  className={caps?.input ? 'screen tappable' : 'screen'}
                  src={`data:image/png;base64,${png}`}
                  alt={t('screen.alt', { name: chosen.name })}
                  onClick={(event) => void tapAt(event)}
                />
                <div className="fabs">
                  {caps?.record && (
                    <button
                      className={recordingSince === null ? 'fab' : 'fab recording'}
                      onClick={() => void toggleRecording()}
                      aria-label={recordingSince === null ? t('fab.record') : t('fab.stopRecording', { elapsed: elapsed(now - recordingSince) })}
                      data-tip={
                        recordingSince === null
                          ? chosen.platform === 'android'
                            ? `${t('fab.record')}. ${t('fab.recordLimit', { minutes: AndroidRecordMinutes })}`
                            : t('fab.record')
                          : t('fab.stopRecording', { elapsed: elapsed(now - recordingSince) })
                      }
                    >
                      {recordingSince === null ? (
                        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                          <circle cx="12" cy="12" r="6" fill="currentColor" />
                        </svg>
                      ) : (
                        <>
                          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                          </svg>
                          <span className="fab-time">{elapsed(now - recordingSince)}</span>
                        </>
                      )}
                    </button>
                  )}
                  <button className="fab" onClick={() => void download()} aria-label={t('fab.download')} data-tip={t('fab.download')}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 4v11" />
                      <path d="m7 10 5 5 5-5" />
                      <path d="M5 20h14" />
                    </svg>
                  </button>
                </div>
              </div>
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

          {caps?.input && png && (
            <div className="input-bar">
              <span className="muted small hint">{t('input.hint')}</span>
              {(['back', 'home', 'recents'] as const).map((key) => (
                <IconButton key={key} label={t(`input.${key}`)} path={Glyphs[key]} onClick={() => void press(key)} />
              ))}
              <input
                className="field"
                placeholder={t('input.typePlaceholder')}
                ref={typeBox}
                data-tip={t('input.typePlaceholder')}
                data-tip-hint={t('input.typeHint')}
                aria-description={t('input.typeHint')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && void sendText()}
              />
              <IconButton tone="primary" label={t('input.send')} path={Glyphs.send} disabled={!text} onClick={() => void sendText()} />
              {/*
                Chips, always in view: a <datalist> offered the same values and gave no
                sign it was there, so the box read as a bare text field.
              */}
              <div className="type-samples" role="group" aria-label={t('input.samples')}>
                <span className="muted small">{t('input.samples')}</span>
                {TypeSamples.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    className="sample-chip"
                    onClick={() => {
                      setText(sample);
                      typeBox.current?.focus();
                    }}
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {chosen && caps && (
          <aside className="tools">
            <div
              className="resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('panel.resize')}
              aria-valuemin={PanelMin}
              aria-valuemax={PanelMax}
              aria-valuenow={panelWidth}
              tabIndex={0}
              onPointerDown={startResize}
              onKeyDown={nudgePanel}
              onDoubleClick={() => {
                setPanelWidth(PanelDefault);
                keep(PanelKey, String(PanelDefault));
              }}
              data-tip={t('panel.resize')}
            />
            <nav className="tool-tabs" role="tablist">
              {(Object.keys(Tools) as ToolId[]).map((id) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={id === shownTool}
                  className={id === shownTool ? 'tool-tab active' : 'tool-tab'}
                  disabled={unavailableTool(id, chosen) !== null}
                  data-tip={unavailableTool(id, chosen) ?? undefined}
                  onClick={() => chooseTool(id)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={ToolGlyphs[id]} />
                  </svg>
                  {t(`tabs.${id}`)}
                </button>
              ))}
            </nav>
            <div className="tool-body">
              <Tool key={chosen.id} device={chosen} caps={caps} tick={tick} />
            </div>
          </aside>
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
  icon: Icon,
  View: Devices,
};
