import { Fragment, useCallback, useEffect, useRef, useState } from 'react';

import type { Device, DeviceList } from '../../shared/types.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import { capabilities, type Key, type DevicesConfig } from './api.ts';
import { AppTool } from './tools/AppTool.tsx';
import { ConditionsTool } from './tools/ConditionsTool.tsx';
import { DiagnosticsTool } from './tools/DiagnosticsTool.tsx';
import { LinksTool } from './tools/LinksTool.tsx';
import { LocationTool } from './tools/LocationTool.tsx';
import { LogsTool } from './tools/LogsTool.tsx';
import { PushTool } from './tools/PushTool.tsx';
import { setAppName, t, type ToolProps } from './tools/shared.tsx';
import { appForDevice } from './deviceApps.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { WirelessPanel } from './WirelessPanel.tsx';
import type { CaptureItem } from '../tests/api.ts';
import { openModule } from '../../ui/navigate.ts';
import { DeviceList as DeviceColumn } from './DeviceList.tsx';
import './devices.css';

/** How often "keep refreshing" asks for a new screenshot. adb takes about a second. */
const RefreshMs = 2_000;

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

/**
 * The rail's order (2026-12-03), in two named groups since 2026-12-10: the tools about the
 * app, then the ones that change the device's world around it. Tests left for a tab of its
 * own; the rail keeps a shortcut to it. A tool missing from both groups fails the typecheck
 * (`Ungrouped`).
 */
const ToolGroups = [
  { id: 'app', tools: ['app', 'logs', 'diagnostics'] },
  { id: 'around', tools: ['location', 'links', 'conditions', 'push'] },
] as const satisfies readonly { readonly id: string; readonly tools: readonly ToolId[] }[];

type Ungrouped = Exclude<ToolId, (typeof ToolGroups)[number]['tools'][number]>;
const everyToolGrouped: [Ungrouped] extends [never] ? true : Ungrouped = true;
void everyToolGrouped;

/** Each tool's picture, above its name. A tool without one fails the typecheck. */
const ToolGlyphs: Record<ToolId, string> = {
  app: Glyphs.apps,
  logs: Glyphs.lines,
  location: Glyphs.pin,
  links: Glyphs.pair,
  conditions: Glyphs.sliders,
  push: Glyphs.bell,
  diagnostics: Glyphs.pulse,
};

/** How many of a device's captures the strip under its screen shows. */
const RecentCaptures = 6;

/**
 * A tab that cannot be used on this device, with why. Only Location so far: Orbit never
 * simulates a position on a physical device (`capabilities`), so its whole tab is off
 * there rather than a tab of controls that each say so.
 */
function unavailableTool(id: ToolId, device: Device): string | null {
  return id === 'location' && device.kind === 'physical' ? t('reasons.virtualOnly') : null;
}

/** Per-viewer conveniences; see App.tsx on storage. */
const ChosenKey = 'fluxon.devices.chosen';
const ToolKey = 'fluxon.devices.tool';
const PanelKey = 'fluxon.devices.panelWidth';

/**
 * The tool panel's width, draggable between these; the screen takes what is left.
 * The floor was the seven tabs on one line (2026-10-14); the tools sit in a rail now
 * (2026-12-03), and it stays for what the tools themselves lay out (Location's map).
 * The ceiling lets the tools have the room a tall, narrow phone screen leaves.
 */
const PanelMin = 640;
const PanelMax = 1100;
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
  const [captures, setCaptures] = useState<readonly CaptureItem[]>([]);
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

  // The chosen device's recent captures, by hand and by tests, under its screen.
  const loadCaptures = useCallback(() => {
    window.fluxon.tests.captures().then(setCaptures, () => setCaptures([]));
  }, []);

  useEffect(loadCaptures, [loadCaptures, saved]);
  useAppEvent('job.changed', (job) => job.run?.kind === 'test' && job.status !== 'running' && loadCaptures());
  const recent = chosen ? captures.filter((item) => item.deviceName === chosen.name).slice(0, RecentCaptures) : [];

  // The tab's apps and what its fluxon.yaml offers (app.ts readConfig): read once a mount,
  // and again when the project file may have changed (the setup steps write it, a pull moves it).
  const [config, setConfig] = useState<DevicesConfig | null>(null);
  const readConfig = useCallback(() => {
    void window.fluxon.devices.config().then(setConfig, () => setConfig(null));
  }, []);

  useEffect(readConfig, [readConfig]);

  // And on coming back to the window: a flow opened in an editor (Tests) has been changed there.
  useEffect(() => {
    window.addEventListener('focus', readConfig);

    return () => window.removeEventListener('focus', readConfig);
  }, [readConfig]);
  useAppEvent('checkout.changed', readConfig);
  useAppEvent('project.changed', readConfig);

  // The app this device is about, and its name in every sentence the tools say.
  const chosenApp = chosen && config ? appForDevice(config.apps, chosen) : undefined;

  setAppName(chosenApp?.name);
  const testable = chosen !== undefined && (config?.tests ?? []).length > 0 && ((chosen.platform === 'android' && chosen.machine === 'local') || (chosen.platform === 'ios' && chosen.kind === 'simulator'));
  const running = chosen?.state === 'running';

  const refresh = useCallback(async () => {
    setLoading(true);

    try {
      setList(await window.fluxon.devices.list());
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
        setList(await window.fluxon.devices.list());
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
      setShot({ deviceId: device.id, png: await window.fluxon.devices.screenshot(device.id) });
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
      const { address } = await window.fluxon.devices.boot(device.id);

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
      await window.fluxon.devices.shutdown(device.id);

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
        await window.fluxon.devices.wirelessDisconnect(chosen.id);
        await refresh();
      }
    });

  const download = () =>
    guard(async () => {
      if (chosen && png) {
        setSaved((await window.fluxon.devices.download(chosen.id, png)).file);
      }
    });

  const toggleRecording = () =>
    guard(async () => {
      if (!chosen) {
        return;
      }

      if (recordingSince === null) {
        await window.fluxon.devices.recordStart(chosen.id);
        setRecordingSince(Date.now());
        setNow(Date.now());
      } else {
        setRecordingSince(null);
        setSaved((await window.fluxon.devices.recordStop(chosen.id)).file);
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

      await window.fluxon.devices.tap(chosen.id, x, y);
      setTimeout(() => void screenshot(chosen, true), 600);
    });

  const press = (key: Key) =>
    guard(async () => {
      if (chosen) {
        await window.fluxon.devices.key(chosen.id, key);
        setTimeout(() => void screenshot(chosen, true), 600);
      }
    });

  const typeBox = useRef<HTMLInputElement>(null);

  const sendText = () =>
    guard(async () => {
      if (chosen && text) {
        await window.fluxon.devices.type(chosen.id, text);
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
        <strong className="devices-bar-name">{chosen ? chosen.name : t('screen.empty')}</strong>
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
            {/*
              Record and Download sit here, beside the screenshot they act on, rather than
              floating over its corner, where they covered the device's own buttons and a
              tap meant for the screen landed on them (2026-10-14).
            */}
            {caps?.record && (
              <IconButton
                tone={recordingSince === null ? undefined : 'danger'}
                showLabel={recordingSince !== null}
                label={recordingSince === null ? t('fab.record') : t('fab.stopRecording', { elapsed: elapsed(now - recordingSince) })}
                hint={recordingSince === null && chosen.platform === 'android' ? t('fab.recordLimit', { minutes: AndroidRecordMinutes }) : undefined}
                path={recordingSince === null ? Glyphs.record : Glyphs.stop}
                onClick={() => void toggleRecording()}
              />
            )}
            <IconButton label={t('fab.download')} path={Glyphs.download} disabled={!png} onClick={() => void download()} />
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
              <button className="link" onClick={() => void window.fluxon.devices.reveal(saved)}>
                {t('saved.reveal')}
              </button>
              <button className="link muted" onClick={() => setSaved(null)}>
                {t('saved.dismiss')}
              </button>
            </p>
          )}
        </div>
      )}

      <div className="devices-body" style={{ gridTemplateColumns: chosen && caps ? `240px 1fr ${panelWidth}px` : '240px 1fr' }}>
        <DeviceColumn devices={list?.devices ?? []} value={chosenId} onChange={choose} />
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
              <div className="type-samples" role="group" aria-label={t('input.samples')} hidden={(config?.typing ?? []).length === 0}>
                <span className="muted small">{t('input.samples')}</span>
                {(config?.typing ?? []).map((sample) => (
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

          {chosen ? (
            <div className="recent-captures" aria-label={t('recent.title')}>
              <span className="player-label">{t('recent.title')}</span>
              {recent.length === 0 ? (
                <span className="muted small">{t('recent.none')}</span>
              ) : (
                recent.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`recent-capture kind-${item.kind}`}
                    data-tip={item.name}
                    data-tip-hint={new Date(item.at).toLocaleString('en-US')}
                    onClick={() => openModule({ id: 'tests', view: 'captures' })}
                  >
                    {item.url ? <img src={item.url} alt={item.name} /> : <span className="small">{t(`recent.kinds.${item.kind}`)}</span>}
                  </button>
                ))
              )}
              <button type="button" className="link small" onClick={() => openModule({ id: 'tests', view: 'captures' })}>
                {t('recent.all')}
              </button>
            </div>
          ) : null}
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
            <div className="tool-body">
              <Tool key={chosen.id} device={chosen} caps={caps} tick={tick} app={chosenApp} config={config ?? undefined} />
            </div>
            <nav className="tool-rail" role="tablist" aria-orientation="vertical">
              {ToolGroups.map((group, index) => (
                <Fragment key={group.id}>
                  {index > 0 ? <div className="tool-rail-divider" aria-hidden="true" /> : null}
                  <div className="tool-rail-group">{t(`toolGroups.${group.id}`)}</div>
                  {group.tools.map((id) => (
                    <button
                      key={id}
                      role="tab"
                      aria-selected={id === shownTool}
                      className={id === shownTool ? 'tool-tab active' : 'tool-tab'}
                      disabled={unavailableTool(id, chosen) !== null}
                      data-tip={unavailableTool(id, chosen) ?? undefined}
                      onClick={() => chooseTool(id)}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={ToolGlyphs[id]} />
                      </svg>
                      <span>{t(`tabs.${id}`)}</span>
                    </button>
                  ))}
                </Fragment>
              ))}
              {testable ? (
                <>
                  <div className="tool-rail-divider" aria-hidden="true" />
                  <button type="button" className="tool-tab tool-shortcut" data-tip={t('testsShortcut.label')} data-tip-hint={t('testsShortcut.hint')} onClick={() => openModule({ id: 'tests', device: chosen.id })}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={Glyphs.check} />
                    </svg>
                    <span>{t('testsShortcut.short')}</span>
                  </button>
                </>
              ) : null}
            </nav>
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
