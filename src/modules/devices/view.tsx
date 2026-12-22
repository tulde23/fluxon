import { useCallback, useEffect, useRef, useState } from 'react';

import type { Device, DeviceList } from '../../shared/types.ts';
import { captureMenu, CapturesLibrary } from '../../ui/CapturesLibrary.tsx';
import { useContextMenu } from '../../ui/ContextMenu.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { onOpenModule, openModule } from '../../ui/navigate.ts';
import { common } from '../../ui/text.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { CaptureItem, Suite, TestRun } from '../tests/api.ts';
import { capabilities, type DevicesConfig, type InstalledApp, type Key } from './api.ts';
import { appForDevice } from './deviceApps.ts';
import { DeviceList as DeviceColumn, overWifi } from './DeviceList.tsx';
import { AppTool } from './tools/AppTool.tsx';
import { QuickActions } from './tools/QuickActions.tsx';
import { ConditionsTool } from './tools/ConditionsTool.tsx';
import { DiagnosticsTool } from './tools/DiagnosticsTool.tsx';
import { LinksTool } from './tools/LinksTool.tsx';
import { LocationTool } from './tools/LocationTool.tsx';
import { LogsTool } from './tools/LogsTool.tsx';
import { PushTool } from './tools/PushTool.tsx';
import { reason, setAppName, t, type ToolProps } from './tools/shared.tsx';
import { turnPng, useScreenTurn, useTurnedPicture } from './screenTurn.ts';
import { WirelessDialog } from './WirelessPanel.tsx';
import './devices.css';

/** How often Live asks for a new screenshot. adb takes about a second. */
const RefreshMs = 2_000;

/** How often the device list refreshes itself. One list is adb here and simctl over ssh. */
const ListRefreshMs = 10_000;

/** Android's `screenrecord` limit, stated here for the hint; capture.ts enforces it. */
const AndroidRecordMinutes = 3;

/** A press that moves less than this, in the drawn picture's pixels, is a tap, not a swipe. */
const SwipeSlop = 8;

/** A screen turned a quarter, for Rotate: the emulator console's `rotate`. */
const RotateGlyph = 'M4 12a8 8 0 0 1 14-5.3M18 3v4h-4M20 12a8 8 0 0 1-14 5.3M6 21v-4h4';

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
 * The tools in two named rows (2026-12-10, board 6): the ones about the app, then the ones
 * that change the device's world around it. Tests left for a tab of its own; the panel keeps
 * a card that opens it. A tool missing from both rows fails the typecheck (`Ungrouped`).
 */
const ToolGroups = [
  { id: 'app', tools: ['logs', 'app', 'diagnostics'] },
  { id: 'around', tools: ['location', 'links', 'conditions', 'push'] },
] as const satisfies readonly { readonly id: string; readonly tools: readonly ToolId[] }[];

/** Each tool's picture beside its name on its tab. */
const ToolGlyphs: Record<(typeof ToolGroups)[number]['tools'][number], string> = {
  app: Glyphs.apps,
  logs: Glyphs.lines,
  diagnostics: Glyphs.pulse,
  location: Glyphs.pin,
  links: Glyphs.open,
  conditions: Glyphs.sliders,
  push: Glyphs.bell,
};

type Ungrouped = Exclude<ToolId, (typeof ToolGroups)[number]['tools'][number]>;
const everyToolGrouped: [Ungrouped] extends [never] ? true : Ungrouped = true;
void everyToolGrouped;

/** How many of a device's captures the strip under its screen shows. */
const RecentCaptures = 5;

/**
 * A tab that cannot be used on this device at all, with a word for the tab's tooltip and the
 * full reason under it. Location: never a simulated position on a physical device
 * (`capabilities`). Push: only a simulator takes one, so Android's whole tab is off.
 */
function unavailableTool(id: ToolId, device: Device): { short: string; hint: string } | null {
  if (id === 'location' && device.kind === 'physical') {
    return { short: t('reasons.virtualOnlyShort'), hint: t('reasons.virtualOnly') };
  }

  if (id === 'push' && device.platform === 'android') {
    return { short: t('reasons.simulatorOnlyShort'), hint: reason(device, 'push') };
  }

  return null;
}

/** Per-viewer conveniences; see App.tsx on storage. */
const ChosenKey = 'fluxon.devices.chosen';
const ToolKey = 'fluxon.devices.tool';
const PanelKey = 'fluxon.devices.panelWidth.v2';

/**
 * The tool panel's width, draggable between these; the screen takes what is left. Board 6
 * gives it about 390 px beside the device list; the ceiling lets a tool that lays out more
 * (Location's map, Logs' columns) have the room a tall, narrow phone screen leaves.
 */
const PanelMin = 340;
const PanelMax = 1100;
const PanelDefault = 400;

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

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

/** "Today 10:14" when it is today, else the date too: a capture card's time. */
function when(iso: string): string {
  const date = new Date(iso);

  return date.toDateString() === new Date().toDateString() ? clock(iso) : date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * Choose a device, see its screen, and act on it (board 6, 2026-12-10).
 *
 * Three columns: every device down the left, the chosen one's screen in the middle with what
 * was captured on it beneath, and the tools on the right, under a card that opens Tests with
 * it ticked. The screen sits between the list and the tools because most tools want it in
 * view while they work: a tap lands, a link opens, a route moves the dot.
 */
function Devices() {
  const [list, setList] = useState<DeviceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(() => recall(ChosenKey));
  const [tool, setTool] = useState<ToolId>(() => {
    const stored = recall(ToolKey);

    return stored && stored in Tools ? (stored as ToolId) : 'logs';
  });
  const [busy, setBusy] = useState<'boot' | 'shot' | 'shutdown' | 'wipe' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<{ deviceId: string; png: string } | null>(null);
  const [live, setLive] = useState(false);
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [recordedSteps, setRecordedSteps] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [wireless, setWireless] = useState(false);
  const [library, setLibrary] = useState(false);
  const [panelWidth, setPanelWidth] = useState(() => clampPanel(Number(recall(PanelKey)) || PanelDefault));
  const [captures, setCaptures] = useState<readonly CaptureItem[]>([]);
  const [appInfo, setAppInfo] = useState<InstalledApp | null | undefined>(undefined);
  const [suites, setSuites] = useState<readonly Suite[]>([]);
  const [runs, setRuns] = useState<readonly TestRun[]>([]);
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

  // The project's flows and runs, for the card that opens Tests with this device ticked.
  const loadTests = useCallback(() => {
    window.fluxon.tests.suites().then(setSuites, () => setSuites([]));
    window.fluxon.tests.history().then(setRuns, () => setRuns([]));
  }, []);

  useEffect(loadCaptures, [loadCaptures, saved]);
  // A capture deleted, kept or renamed anywhere (the library, another tab): the strip reads again.
  useAppEvent('captures.changed', () => loadCaptures());
  useAppEvent('flows.changed', loadTests);
  const captureMenuHost = useContextMenu();
  useEffect(loadTests, [loadTests]);
  useAppEvent('job.changed', (job) => {
    if (job.run?.kind === 'test' && job.status !== 'running') {
      loadCaptures();
      loadTests();
    }
  });
  const ofDevice = chosen ? captures.filter((item) => item.deviceName === chosen.name) : [];
  const recent = ofDevice.slice(0, RecentCaptures);

  // The tab's apps and what its fluxon.yaml offers (app.ts readConfig): read once a mount,
  // and again when the project file may have changed (the setup steps write it, a pull moves it).
  const [config, setConfig] = useState<DevicesConfig | null>(null);
  const readConfig = useCallback(() => {
    void window.fluxon.devices.config().then(setConfig, () => setConfig(null));
  }, []);

  useEffect(readConfig, [readConfig]);

  // And on coming back to the window: a flow opened in an editor (Tests) has been changed there.
  useEffect(() => {
    const again = () => {
      readConfig();
      loadTests();
    };

    window.addEventListener('focus', again);

    return () => window.removeEventListener('focus', again);
  }, [readConfig, loadTests]);
  useAppEvent('checkout.changed', readConfig);
  useAppEvent('project.changed', readConfig);

  // The app this device is about, and its name in every sentence the tools say.
  const chosenApp = chosen && config ? appForDevice(config.apps, chosen) : undefined;

  setAppName(chosenApp?.name);
  const running = chosen?.state === 'running';

  // What is installed, for the header's line; the App tool tells it again after each act.
  useEffect(() => {
    setAppInfo(undefined);

    if (!chosen || !caps?.info) {
      return;
    }

    let current = true;

    window.fluxon.devices.appInfo(chosen.id).then(
      (found) => current && setAppInfo(found),
      () => current && setAppInfo(null),
    );

    return () => {
      current = false;
    };
  }, [chosen?.id, caps?.info]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const screenshot = useCallback(async (device: Device, quiet = false): Promise<string | null> => {
    if (inFlight.current) {
      return null;
    }

    inFlight.current = true;

    if (!quiet) {
      setBusy('shot');
    }

    try {
      const png = await window.fluxon.devices.screenshot(device.id);

      setShot({ deviceId: device.id, png });
      setError(null);

      return png;
    } catch (caught) {
      setError(message(caught));
      setLive(false);

      return null;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }, []);

  // Choosing a running device is asking to see it.
  useEffect(() => {
    if (chosen && running && caps?.screen && shot?.deviceId !== chosen.id) {
      void screenshot(chosen);
    }
  }, [chosen?.id, running]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!live || !chosen || !running || !caps?.screen) {
      return;
    }

    const timer = setInterval(() => void screenshot(chosen, true), RefreshMs);

    return () => clearInterval(timer);
  }, [live, chosen?.id, running, screenshot]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setLive(false);
    setLibrary(false);
  };

  const chooseTool = (id: ToolId) => {
    setTool(id);
    keep(ToolKey, id);
  };

  // Another tab asking for a device, and maybe a tool on it (a failed test's "Open the device's log").
  useEffect(
    () =>
      onOpenModule((request) => {
        if (request.id !== 'devices') {
          return;
        }

        if (request.device) {
          // A test run names its device by address; a device id is taken as it is.
          const found = list?.devices.find((device) => device.id === request.device || device.address === request.device);

          choose(found?.id ?? request.device);
        }

        if (request.tool && request.tool in Tools) {
          chooseTool(request.tool as ToolId);
        }

        setLibrary(request.view === 'captures');
      }),
    [list], // eslint-disable-line react-hooks/exhaustive-deps
  );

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

  // Wipe and boot: asked first, since it erases the whole device, then it comes up as a serial.
  const wipe = async (device: Device) => {
    if (!(await askConfirm(t('actions.wipeConfirm', { name: device.name }), { danger: true }))) {
      return;
    }

    setBusy('wipe');
    setError(null);
    setLive(false);

    try {
      const { address } = await window.fluxon.devices.wipe(device.id);

      if (device.platform === 'android') {
        choose(`${device.machine}:serial:${address}`);
      }

      setShot(null);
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
    setLive(false);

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

  /** Screenshot: a fresh picture of the screen, kept in the captures library. */
  // The chosen screen's turn, for saving; set where the turn is read, further down.
  const turnRef = useRef(0);
  const takeScreenshot = () =>
    guard(async () => {
      if (!chosen) {
        return;
      }

      const png = await screenshot(chosen);

      if (png) {
        // Saved as it's seen: a sideways simulator's picture turned (2026-12-15).
        setSaved((await window.fluxon.devices.download(chosen.id, await turnPng(png, turnRef.current))).file);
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
        setRecordedSteps(0);
        setNow(Date.now());
      } else {
        setRecordingSince(null);
        setSaved((await window.fluxon.devices.recordStop(chosen.id)).file);
      }
    });

  /** Each tap, swipe, key and text while recording is a step main notes; this counts them for the card. */
  const stepped = () => recordingSince !== null && setRecordedSteps((count) => count + 1);

  /** A press on the screenshot, scaled from the picture as drawn to the device's pixels. */
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  const toDevice = (image: HTMLImageElement, clientX: number, clientY: number) => {
    const box = image.getBoundingClientRect();

    return { x: ((clientX - box.left) / box.width) * image.naturalWidth, y: ((clientY - box.top) / box.height) * image.naturalHeight };
  };

  const release = (event: React.PointerEvent<HTMLImageElement>) =>
    guard(async () => {
      const start = pressedAt.current;

      pressedAt.current = null;

      if (!chosen || !caps?.input || !start) {
        return;
      }

      const image = event.currentTarget;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      const to = toDevice(image, event.clientX, event.clientY);

      if (moved < SwipeSlop) {
        await window.fluxon.devices.tap(chosen.id, to.x, to.y);
      } else {
        await window.fluxon.devices.swipe(chosen.id, toDevice(image, start.x, start.y), to);
      }

      stepped();
      setTimeout(() => void screenshot(chosen, true), 600);
    });

  const press = (key: Key) =>
    guard(async () => {
      if (chosen) {
        await window.fluxon.devices.key(chosen.id, key);
        stepped();
        setTimeout(() => void screenshot(chosen, true), key === 'rotate' ? 1_200 : 600);
      }
    });

  const typeBox = useRef<HTMLInputElement>(null);

  const sendText = () =>
    guard(async () => {
      if (chosen && text) {
        await window.fluxon.devices.type(chosen.id, text);
        setText('');
        stepped();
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
  // Which way it's turned (2026-12-15): a turn seen redraws the screen, and a simulator's
  // picture, which never turns itself, is turned here.
  const turn = useScreenTurn(chosen ?? null, Boolean(running && caps?.orientation), () => chosen && void screenshot(chosen, true));
  const picture = useTurnedPicture(png, turn);
  turnRef.current = turn;
  const [shape, setShape] = useState<{ width: number; height: number } | null>(null);
  const landscape = Boolean(shape && chosen?.formFactor !== 'watch' && shape.width > shape.height * 1.15);
  // The quarter-turn animation plays only when the same device flips, never on choosing one.
  const lastLandscape = useRef<{ id: string; landscape: boolean } | null>(null);
  const [turnedIn, setTurnedIn] = useState(false);

  useEffect(() => {
    setShape(null);
    setTurnedIn(false);
  }, [chosen?.id]);

  useEffect(() => {
    if (!shape || !chosen) {
      return;
    }

    const before = lastLandscape.current;

    setTurnedIn(Boolean(before && before.id === chosen.id && before.landscape !== landscape));
    lastLandscape.current = { id: chosen.id, landscape };
  }, [landscape, shape]); // eslint-disable-line react-hooks/exhaustive-deps
  // A remembered tab that this device cannot use shows App instead, and stays remembered.
  const shownTool: ToolId = chosen && unavailableTool(tool, chosen) ? 'app' : tool;
  const Tool = Tools[shownTool];

  // The header's line: where it is, what it runs, and the app on it, as far as each is known.
  const appWords = (() => {
    if (!chosenApp || appInfo === undefined) {
      return '';
    }

    if (appInfo === null) {
      return t('meta.notInstalled', { app: chosenApp.name });
    }

    if (!appInfo.version) {
      return '';
    }

    const variant = t(`meta.sources.${appInfo.source ?? 'unknown'}`);

    return variant ? t('meta.appVariant', { app: chosenApp.name, version: appInfo.version, variant }) : t('meta.app', { app: chosenApp.name, version: appInfo.version });
  })();
  const meta = chosen ? [chosen.address, chosen.os, appWords].filter(Boolean).join(' · ') : '';

  // The card that opens Tests: this device's app's flows, and its newest run here.
  const suite = chosen ? (suites.find((each) => each.app === chosenApp?.key) ?? suites.find((each) => (chosen.platform === 'ios' ? each.ios : each.android))) : undefined;
  const testable =
    chosen !== undefined && suite !== undefined && ((chosen.platform === 'android' && chosen.machine === 'local') || (chosen.platform === 'ios' && chosen.kind === 'simulator'));
  const lastRun = suite && chosen ? runs.find((run) => run.app === suite.app && run.serial === chosen.address && run.status !== 'running' && run.cases.length > 0) : undefined;
  const lastWords = (() => {
    if (!lastRun) {
      return t('testsShortcut.notRun');
    }

    const flaky = lastRun.cases.filter((found) => found.flaky).length;
    const failed = lastRun.cases.filter((found) => !found.ok).length;
    const passed = lastRun.cases.length - failed - flaky;
    const values = { time: clock(lastRun.startedAt), passed, failed, flaky };

    return failed > 0 ? t('testsShortcut.lastFailed', values) : t('testsShortcut.last', values);
  })();

  const wirelessPanel = wireless ? (
    <WirelessDialog
      onClose={() => setWireless(false)}
      onConnected={(id) => {
        void refresh().then(() => {
          if (id) {
            choose(id);
          }
        });
      }}
    />
  ) : null;

  if (library && chosen) {
    return (
      <div className="devices devices-library">
        <CapturesLibrary device={chosen.name} onBack={() => setLibrary(false)} backLabel={t('recent.back', { name: chosen.name })} />
      </div>
    );
  }

  return (
    <div className="devices">
      <div className="devices-body" style={{ gridTemplateColumns: chosen && caps ? `260px minmax(0, 1fr) ${panelWidth}px` : '260px minmax(0, 1fr)' }}>
        <DeviceColumn
          devices={list?.devices ?? []}
          value={chosenId}
          onChange={choose}
          onConnectWatch={() => setWireless(!wireless)}
          watchOpen={wireless}
          onRefresh={() => void refresh()}
          refreshing={loading}
        />

        <main className="screen-column">
          <header className="device-head">
            <h1>{chosen ? chosen.name : t('screen.empty')}</h1>
            {meta ? <span className="muted small device-meta">{meta}</span> : null}
            <span className="spacer" />
          </header>

          {/*
            The screen's actions as one toolbar (2026-12-11): power, then capture, then the
            library, and what can't be undone alone at the far end. They sat loose in the heading.
          */}
          {chosen ? (
            <div className="device-toolbar" role="toolbar" aria-label={t('toolbar.label')}>
              <div className="button-bar" role="group" aria-label={t('toolbar.power')}>
                {chosen.state === 'shutdown' ? (
                  <IconButton
                    tone="primary"
                    showLabel
                    label={busy === 'boot' ? t('actions.booting') : t('actions.boot')}
                    path={Glyphs.power}
                    spinning={busy === 'boot'}
                    disabled={busy !== null}
                    onClick={() => void boot(chosen)}
                  />
                ) : null}
                {/* Running is the switch: it says the state, and a press shuts the device down. */}
                {caps?.shutdown ? (
                  <button
                    type="button"
                    className="power-toggle"
                    aria-label={busy === 'shutdown' ? t('actions.shuttingDown') : t('actions.shutdown')}
                    data-tip={t('actions.shutdown')}
                    data-tip-hint={t('quick.shutdownHint')}
                    disabled={busy !== null}
                    onClick={() => void shutdown(chosen)}
                  >
                    {busy === 'shutdown' ? <FluxSpinner size={14} /> : <span className="power-dot" aria-hidden="true" />}
                    <span className="power-state">{busy === 'shutdown' ? t('actions.shuttingDown') : t('quick.running')}</span>
                    <span className="power-act">{t('actions.shutdown')}</span>
                  </button>
                ) : null}
                {overWifi(chosen) && chosen.machine === 'local' && chosen.kind === 'physical' ? (
                  <IconButton showLabel label={t('wireless.disconnect')} path={Glyphs.unplug} onClick={() => void disconnectChosen()} />
                ) : null}
              </div>
              {running && caps?.screen ? (
                <div className="button-bar" role="group" aria-label={t('toolbar.capture')}>
                  <IconButton
                    showLabel
                    label={busy === 'shot' ? t('actions.capturing') : t('actions.screenshot')}
                    hint={t('actions.screenshotHint')}
                    path={Glyphs.camera}
                    disabled={busy !== null}
                    onClick={() => void takeScreenshot()}
                  />
                  {caps?.record &&
                    (recordingSince === null ? (
                      <IconButton
                        showLabel
                        label={t('fab.record')}
                        hint={chosen.platform === 'android' ? t('fab.recordLimit', { minutes: AndroidRecordMinutes }) : undefined}
                        path={Glyphs.record}
                        onClick={() => void toggleRecording()}
                      />
                    ) : (
                      <button
                        type="button"
                        className="record-stop"
                        aria-label={t('fab.stopRecording', { elapsed: elapsed(now - recordingSince) })}
                        data-tip={t('fab.stopRecording', { elapsed: elapsed(now - recordingSince) })}
                        onClick={() => void toggleRecording()}
                      >
                        <span className="record-stop-square" aria-hidden="true" />
                        {elapsed(now - recordingSince)}
                      </button>
                    ))}
                  <IconButton showLabel label={t('actions.live')} hint={t('actions.liveHint')} path={Glyphs.live} pressed={live} onClick={() => setLive(!live)} />
                </div>
              ) : null}
              <div className="button-bar" role="group" aria-label={t('recent.title')}>
                <IconButton showLabel label={t('recent.open', { count: ofDevice.length })} hint={t('recent.openHint')} path={Glyphs.gallery} onClick={() => setLibrary(true)} />
              </div>
              <span className="spacer" />
              {caps?.wipe ? (
                <IconButton
                  tone="danger"
                  showLabel
                  label={busy === 'wipe' ? t('actions.wiping') : t('actions.wipe')}
                  hint={t('actions.wipeHint')}
                  path={Glyphs.erase}
                  spinning={busy === 'wipe'}
                  disabled={busy !== null}
                  onClick={() => void wipe(chosen)}
                />
              ) : null}
            </div>
          ) : null}

          {wirelessPanel}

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

          <div className="screen-row">
            <div className={landscape ? 'screen-area landscape' : 'screen-area'}>
              {png && picture && chosen ? (
                <div key={landscape ? 'landscape' : 'portrait'} className={`phone-frame ${chosen.formFactor}${landscape ? ' landscape' : ' portrait'}${turnedIn ? ' turned-in' : ''}`}>
                  <img
                    className={caps?.input ? 'screen tappable' : 'screen'}
                    src={picture}
                    data-tip={t('screen.alt', { name: chosen.name })}
                    data-tip-hint={caps?.input ? t('screen.explain') : t('screen.explainIos')}
                    onLoad={(event) => setShape({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                    alt={t('screen.alt', { name: chosen.name })}
                    draggable={false}
                    onPointerDown={(event) => {
                      pressedAt.current = { x: event.clientX, y: event.clientY };
                    }}
                    onPointerUp={(event) => void release(event)}
                  />
                  {recordingSince !== null ? <span className="rec-badge">● {t('screen.rec')}</span> : null}
                </div>
              ) : (
                <p className="muted">
                  {!chosen
                    ? t('screen.empty')
                    : chosen.state === 'shutdown'
                      ? t('screen.off', { name: chosen.name })
                      : running
                        ? caps?.screen
                          ? ''
                          : t('screen.notYet', { name: chosen.name })
                        : t('screen.unavailable', { name: chosen.name, state: common(`state.${chosen.state}`).toLowerCase() })}
                </p>
              )}
            </div>

            {/*
              Android's keys and typing, under the screen with no box or heading (2026-12-15): the box's
              explanation became the screen's tooltip, and a simulator, which takes no input from
              here, shows nothing.
            */}
            {chosen && running && png && caps?.input ? (
              <div className="on-screen" role="group" aria-label={t('screen.onTitle')}>
                <div className="row">
                  {(['back', 'home', 'recents'] as const).map((key) => (
                    <IconButton key={key} label={t(`input.${key}`)} path={Glyphs[key]} onClick={() => void press(key)} />
                  ))}
                  {caps.rotate ? <IconButton label={t('input.rotate')} path={RotateGlyph} onClick={() => void press('rotate')} /> : null}
                </div>
                <div className="row">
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
                </div>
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
            ) : null}

            {/* Recording, on any device that records: a simulator too. */}
            {chosen && running && png && recordingSince !== null ? (
              <div className="recording-card">
                <span>{t('recording.card', { elapsed: elapsed(now - recordingSince), count: recordedSteps })}</span>
                <span className="muted small">{chosen.platform === 'android' ? t('recording.limit', { minutes: AndroidRecordMinutes }) : t('recording.limitIos')}</span>
              </div>
            ) : null}
          </div>

          {chosen ? (
            <section className="captured" aria-label={t('recent.title')}>
              {captureMenuHost.menu}
              <div className="captured-head">
                <h2>{t('recent.title')}</h2>
                <span className="spacer" />
                <button type="button" className="link small" onClick={() => setLibrary(true)}>
                  {t('recent.all')}
                </button>
              </div>
              {recent.length === 0 ? (
                <p className="muted small">{t('recent.none')}</p>
              ) : (
                <div className="captured-strip">
                  {recent.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`captured-card${item.kind === 'walkthrough' || item.kept ? ' kept' : ''}${item.source === 'test' ? ' from-test' : ''}`}
                      data-tip={item.name}
                      data-tip-hint={new Date(item.at).toLocaleString('en-US')}
                      onClick={() => setLibrary(true)}
                      onContextMenu={(event) =>
                        captureMenuHost.open(event, captureMenu(item, { onOpen: () => setLibrary(true), onDeleted: loadCaptures, onError: setError }))
                      }
                    >
                      <span className="captured-thumb">
                        {item.url && item.kind === 'screenshot' ? (
                          <img src={item.url} alt="" />
                        ) : (
                          <span className="small">
                            {t(`recent.kinds.${item.kind}`)}
                            {item.kind === 'video' ? ` · ${t(`recent.from.${item.source}`)}` : ''}
                          </span>
                        )}
                      </span>
                      <span className="captured-name">{item.name}</span>
                      <span className="muted small">{[when(item.at), item.kept ? t('recent.kept') : ''].filter(Boolean).join(' · ')}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          ) : null}
        </main>

        {chosen && caps && (
          <aside className="tools" aria-label={t('panel.tools')}>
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
            <QuickActions
              device={chosen}
              caps={caps}
              tick={tick}
              running={running}
              onDone={() => chooseTool('logs')}
            />
            {/* One strip of tabs along the panel's top, the two groups parted by a rule, Tests at its end (2026-12-11). */}
            <div className="tool-strip">
              <div className="tool-strip-tabs" role="tablist" aria-label={t('panel.tools')}>
                {ToolGroups.map((group, index) => (
                  <div key={group.id} className="tool-strip-group" role="group" aria-label={t(`toolGroups.${group.id}`)}>
                    {index > 0 ? <span className="tool-strip-rule" aria-hidden="true" /> : null}
                    {group.tools.map((id) => {
                      const off = unavailableTool(id, chosen);

                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={id === shownTool}
                          className={id === shownTool ? 'tool-tab active' : 'tool-tab'}
                          disabled={off !== null}
                          aria-description={off?.hint}
                          data-tip={off ? off.short : t(`tabs.${id}`)}
                          data-tip-hint={off?.hint}
                          onClick={() => chooseTool(id)}
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d={ToolGlyphs[id]} />
                          </svg>
                          <span>{t(`tabs.${id}`)}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              {testable && suite ? (
                <button
                  type="button"
                  className="tool-strip-tests"
                  aria-label={t('testsShortcut.label')}
                  data-tip={t('testsShortcut.label')}
                  data-tip-hint={`${t('testsShortcut.sub', { app: suite.app, count: suite.flows.length })} · ${lastWords}. ${t('testsShortcut.hint')}`}
                  onClick={() => openModule({ id: 'tests', device: chosen.id })}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={Glyphs.check} />
                  </svg>
                  <span>{t('testsShortcut.short')}</span>
                  <span className="tool-strip-count">{suite.flows.length}</span>
                  <span aria-hidden="true">→</span>
                </button>
              ) : null}
            </div>
            <div className="tool-body" role="tabpanel" aria-label={t(`tabs.${shownTool}`)}>
              <Tool key={chosen.id} device={chosen} caps={caps} tick={tick} app={chosenApp} config={config ?? undefined} onAppInfo={setAppInfo} />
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
