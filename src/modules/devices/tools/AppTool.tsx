import { useCallback, useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import type { AppAction, Build, InstalledApp, InstallProgress, MetroStatus } from '../api.ts';
import { noBuildWords } from '../fit.ts';
import { BuildPicker } from './BuildPicker.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';
import { askConfirm } from '../../../ui/Confirm.tsx';

/**
 * Orbit on this device: what is installed, installing a build, and the lifecycle.
 *
 * Three sections in the order they are asked about (2026-10-14): what is installed, as
 * labelled facts (version, build number, where it came from), then what can be done to
 * it, then what can replace it. It was one line of "Orbit 1.0.0 (55)" over a row of
 * bare icons, and which copy was on a device, Play's or a sideloaded debug build, was
 * not answered anywhere. The actions show their words here: there is room, and an
 * Uninstall should be read rather than recognised.
 *
 * Installing on a physical device asks first, because it replaces the build somebody is
 * carrying around, which is the accident issue #75 is about. Clearing and uninstalling
 * ask on any device: both sign Orbit out and forget the installation id, which then
 * registers as a new device.
 */
export function AppTool({ device, caps, tick, app, onAppInfo }: ToolProps) {
  const [info, setInfo] = useState<InstalledApp | null | undefined>(undefined);
  const [builds, setBuilds] = useState<readonly Build[]>([]);
  const [buildId, setBuildId] = useState('');
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(async () => {
    if (!caps.info) {
      return;
    }

    setInfo(undefined);

    const found = await window.fluxon.devices.appInfo(device.id).catch(() => null);

    setInfo(found);
    onAppInfo?.(found);
  }, [device.id, caps.info]); // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * The builds on disk, re-read on demand and whenever a build job finishes.
   *
   * It was read once, when this tab opened for a device, so a build finished while it
   * was open (run from the Builds module beside it, which is the whole workflow) was
   * missing from the list until the device was chosen again. The choice is kept when
   * it is still there, and otherwise moves to the newest.
   */
  const loadBuilds = useCallback(async () => {
    if (!caps.install) {
      return;
    }

    const found = await window.fluxon.devices.builds(device.id);

    setBuilds(found);
    setBuildId((current) => (found.some((build) => build.id === current) ? current : (found[0]?.id ?? '')));
  }, [device.id, caps.install]);

  useEffect(() => {
    void refresh();
    void loadBuilds();
  }, [refresh, loadBuilds]);

  /*
   * Whether the chosen build is signed with the installed Orbit's key, asked whenever
   * either changes. A different key is refused by Android, and getting past that means
   * an uninstall, so it is said before Install is pressed rather than after it fails.
   */
  const [sameKey, setSameKey] = useState<boolean | null>(null);

  useEffect(() => {
    setSameKey(null);

    if (!caps.signing || !info || !buildId) {
      return;
    }

    let current = true;

    window.fluxon.devices
      .signing(device.id, buildId)
      .then((same) => current && setSameKey(same))
      .catch(() => current && setSameKey(null));

    return () => {
      current = false;
    };
  }, [device.id, caps.signing, info, buildId]);

  // And on the device list's beat, for a build made outside the window (`orb build` in a
  // terminal, Android Studio): a directory read here, one ssh listing for a simulator.
  useEffect(() => {
    if (tick) {
      void loadBuilds().catch(() => undefined);
    }
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      window.fluxon.events.on('job.changed', (job) => {
        if (job.status === 'succeeded') {
          void loadBuilds();
        }
      }),
    [loadBuilds],
  );

  const act = async (action: AppAction, confirmText?: string) => {
    if (confirmText && !(await askConfirm(confirmText))) {
      return;
    }

    void run(action, async () => {
      await window.fluxon.devices.app(device.id, action);
      await refresh();

      return t('app.done', { action: t(`app.${action}`) });
    });
  };

  /** Run debug build's first step, when the device holds no debug build: as Install. */
  const installForDebug = async (): Promise<boolean> => {
    if (device.kind === 'physical' && !(await askConfirm(t('app.confirmPhysical', { name: device.name })))) {
      return false;
    }

    await window.fluxon.devices.install(device.id, buildId);
    await refresh();

    return true;
  };

  const installChosen = async () => {
    if (device.kind === 'physical' && !(await askConfirm(t('app.confirmPhysical', { name: device.name })))) {
      return;
    }

    void run('install', async () => {
      await window.fluxon.devices.install(device.id, buildId);
      await refresh();

      return t('app.done', { action: t('app.install') });
    });
  };

  const installing = useInstallConsole(device.id, busy === 'install');

  const chosenBuild = builds.find((build) => build.id === buildId);
  const debug = useDebug({
    device,
    enabled: caps.metro && app?.android?.metro === true,
    debugBuildChosen: chosenBuild?.needsMetro === true,
    debugInstalled: info?.source === 'adbDebug' && device.formFactor === 'phone',
    installFirst: chosenBuild?.needsMetro && info?.source !== 'adbDebug' ? installForDebug : null,
  });

  const installedLine =
    info === undefined
      ? t('app.checking')
      : info === null
        ? t('app.notInstalled')
        : [t(`app.sources.${info.source ?? 'unknown'}`, { installer: info.installer ?? '' }), info.build ? `${t('app.buildNumber')} ${info.build}` : '', info.updated ? `${t('app.updated')} ${info.updated}` : '']
            .filter(Boolean)
            .join(' · ');

  /*
   * The App tool once the panel's tiles install the newest and relaunch (2026-12-11): what is
   * installed and where it came from; another build than the newest; the debug build and Metro;
   * then looking after the app, Uninstall apart at the far end so it cannot be reached by sliding
   * off its neighbour (2026-10-14). Launch went: Relaunch is the panel's.
   */
  return (
    <div className="tool app-tool">
      {caps.info ? (
        <section className="app-installed-card">
          <h3>{t('app.installedTitle')}</h3>
          <p className={info === null ? 'muted' : undefined}>{installedLine}</p>
          {sameKey === false ? <p className="amber-box small">{t('app.differentKey')}</p> : null}
        </section>
      ) : null}

      {/*
        The build to put on, then one bar (2026-12-11): Install this one first and the app's other
        actions after it, Uninstall apart at the far end so it cannot be reached by sliding off its
        neighbour (2026-10-14). Launch went: Relaunch is the panel's.
      */}
      <Gate device={device} caps={caps} need="launch">
      <section className="app-build">
        <h3>{t('app.otherBuild')}</h3>
        {caps.install ? (
          builds.length === 0 ? (
            // Says which kind of build this device takes, since the list holds only those
            // (fit.ts): a phone APK beside a watch is not offered, so it is not missing.
            <div className="row">
              <p className="muted small">{noBuildWords(t, device)}</p>
              <IconButton label={t('app.refreshBuilds')} path={Glyphs.refresh} onClick={() => void loadBuilds()} />
            </div>
          ) : (
            <div className="row">
              <BuildPicker builds={builds} value={buildId} onChange={setBuildId} />
              <IconButton label={t('app.refreshBuilds')} path={Glyphs.refresh} onClick={() => void loadBuilds()} />
            </div>
          )
        ) : null}
        <div className="button-bar" role="toolbar" aria-label={t('app.controlHeading')}>
          {caps.install && builds.length > 0 ? (
            <IconButton
              showLabel
              tone="primary"
              label={busy === 'install' ? t('app.installing') : t('app.installThis')}
              hint={device.kind === 'physical' ? t('app.installHintPhysical') : chosenBuild?.needsMetro ? t('app.installHintMetro') : t('app.installHint')}
              path={Glyphs.install}
              disabled={busy !== null || !buildId}
              onClick={() => void installChosen()}
            />
          ) : null}
          {caps.launch ? <IconButton showLabel label={t('app.stop')} path={Glyphs.stop} disabled={busy !== null} onClick={() => void act('stop')} /> : null}
          {caps.clear && (
            <IconButton
              showLabel
              label={t('app.clear')}
              hint={t('app.clearHint')}
              path={Glyphs.erase}
              disabled={busy !== null}
              onClick={() => void act('clear', t('app.confirmClear', { name: device.name }))}
            />
          )}
          {caps.crash && <IconButton showLabel label={t('app.kill')} hint={t('app.crashHint')} path={Glyphs.crash} disabled={busy !== null} onClick={() => void act('crash')} />}
          {caps.uninstall && (
            <>
              <span className="bar-spacer" />
              <IconButton
                showLabel
                tone="danger"
                label={t('app.uninstall')}
                path={Glyphs.trash}
                disabled={busy !== null}
                onClick={() => void act('uninstall', t('app.confirmUninstall', { name: device.name }))}
              />
            </>
          )}
        </div>
        {debug.runButton ? <div className="app-main-actions">{debug.runButton}</div> : null}
        {installing && <InstallConsole state={installing} />}
      </section>
      </Gate>

      {debug.section}

      <Outcome error={error} status={status} />
      {debug.outcome}
    </div>
  );
}

/** What the install console shows: its lines, and the bytes while the build is sent. */
interface InstallState {
  readonly lines: readonly string[];
  readonly sending: { readonly sent: number; readonly total: number; readonly since: number } | null;
  readonly started: number;
}

const mb = (bytes: number) => (bytes / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const rate = (bytesPerSecond: number) =>
  bytesPerSecond >= 1_000_000 ? `${mb(bytesPerSecond)} MB` : `${Math.round(bytesPerSecond / 1000).toLocaleString('en-US')} KB`;

const secondsSince = (start: number) => Math.max(1, Math.round((Date.now() - start) / 1000)).toLocaleString('en-US');

/**
 * The install's progress, from main's `install` events (2026-10-28). Install used to say
 * "Installing…" and nothing else, for five minutes on a watch over Wi-Fi, which read as
 * nothing happening. Started fresh by each install; kept after it, until the next one or
 * another device, so a failure's words stay to be read.
 */
function useInstallConsole(deviceId: string, busy: boolean): InstallState | null {
  const [state, setState] = useState<InstallState | null>(null);

  useEffect(() => setState(null), [deviceId]);

  useEffect(() => {
    if (!busy) {
      return;
    }

    setState({ lines: [], sending: null, started: Date.now() });

    return window.fluxon.devices.onInstall((progress: InstallProgress) => {
      if (progress.deviceId !== deviceId) {
        return;
      }

      const step = progress.step;

      setState((current) => {
        const base = current ?? { lines: [], sending: null, started: Date.now() };

        switch (step.kind) {
          case 'sending':
            return {
              ...base,
              lines: base.sending ? base.lines : [...base.lines, t('app.steps.sending')],
              sending: { sent: step.sent, total: step.total, since: base.sending?.since ?? Date.now() },
            };
          case 'output':
            return { ...base, lines: [...base.lines, step.line] };
          case 'committing':
            return {
              ...base,
              lines: [
                ...base.lines,
                ...(base.sending ? [t('app.sentAll', { total: mb(base.sending.total), seconds: secondsSince(base.sending.since) })] : []),
                t('app.steps.committing'),
              ],
            };
          default:
            return { ...base, lines: [...base.lines, t(`app.steps.${step.kind}`)] };
        }
      });
    });
  }, [deviceId, busy]);

  // The outcome, once the install answers: the time it took, or nothing (the error is Outcome's).
  useEffect(() => {
    if (!busy) {
      setState((current) =>
        current && current.lines.at(-1) === 'Success' ? { ...current, lines: [...current.lines, t('app.installed', { seconds: secondsSince(current.started) })] } : current,
      );
    }
  }, [busy]);

  return state;
}

function InstallConsole({ state }: { state: InstallState }) {
  const sending = state.sending;
  const elapsed = sending ? Math.max(0.001, (Date.now() - sending.since) / 1000) : 0;

  return (
    <div className="install-console" aria-label={t('app.consoleLabel')}>
      {sending && sending.sent < sending.total && (
        <>
          <progress max={sending.total} value={sending.sent} />
          <p className="small">{t('app.sent', { sent: mb(sending.sent), total: mb(sending.total), rate: rate(sending.sent / elapsed) })}</p>
        </>
      )}
      <div className="log-lines install-lines" role="log">
        {state.lines.map((line, index) => (
          <div key={index} className={`log-line${line.startsWith('Failure') || /Exception/.test(line) ? ' error' : ''}`}>
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The newest Metro lines shown; the rest are Metro being chatty about bundling. */
const MetroTail = 40;

/** How long Run waits for a Metro it started to answer on 8081 before giving up. */
const MetroStartSeconds = 120;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The debug build, as one action (2026-10-14): Run debug build installs the chosen
 * debug build when what is on the device is not a sideloaded debug build, starts Metro
 * on this PC when nothing is serving 8081, and opens Orbit onto it by `adb reverse`.
 *
 * Metro had its own Start, Stop and Connect & open, offered whatever the device held,
 * and starting it beside a Play or release build did nothing at all: only the debug
 * build loads its JavaScript from Metro. So the section appears only when there is a
 * debug build to run (the chosen one, or the one installed), or Metro is already
 * running and may want stopping. A Metro started in a terminal is used as it is, but
 * only one started here can be stopped.
 */
function useDebug({
  device,
  enabled,
  debugBuildChosen,
  debugInstalled,
  installFirst,
}: {
  device: ToolProps['device'];
  enabled: boolean;
  debugBuildChosen: boolean;
  debugInstalled: boolean;
  installFirst: (() => Promise<boolean>) | null;
}): { runButton: React.ReactNode; section: React.ReactNode; outcome: React.ReactNode } {
  const [metro, setMetro] = useState<MetroStatus | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [reversed, setReversed] = useState(false);
  const { busy, error, status, run, setStatus } = useAction();

  const refresh = useCallback(async () => {
    const found = await window.fluxon.devices.metroStatus();

    setMetro(found);
    setLines((current) => (current.length === 0 ? [...found.lines].slice(-MetroTail) : current));

    return found;
  }, []);

  useEffect(() => setReversed(false), [device.id]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    void refresh();

    const timer = setInterval(() => void refresh(), 5_000);
    const offLines = window.fluxon.devices.onMetroLines((batch) => setLines((current) => [...current, ...batch].slice(-MetroTail)));
    const offEnd = window.fluxon.devices.onMetroEnd(() => void refresh());

    return () => {
      clearInterval(timer);
      offLines();
      offEnd();
    };
  }, [refresh, enabled]);

  if (!enabled || (!debugBuildChosen && !debugInstalled && !metro?.running)) {
    return { runButton: null, section: null, outcome: null };
  }

  const runDebug = () =>
    void run('run', async () => {
      if (installFirst) {
        setStatus(t('metro.installing'));

        if (!(await installFirst())) {
          return;
        }
      }

      if (!(await refresh()).running) {
        setStatus(t('metro.starting'));
        setLines([]);
        await window.fluxon.devices.metroStart(device.id);

        for (let waited = 0; !(await refresh()).running; waited++) {
          if (waited >= MetroStartSeconds) {
            throw new Error(t('metro.notReady', { seconds: MetroStartSeconds }));
          }

          await pause(1_000);
        }
      }

      setStatus(t('metro.opening'));
      await window.fluxon.devices.metroConnect(device.id, true);
      setReversed(true);

      return t('metro.connected');
    });

  const runButton =
    debugBuildChosen || debugInstalled ? (
      <IconButton
        showLabel
        label={busy === 'run' ? t('metro.runningDebug') : t('metro.run')}
        hint={installFirst ? t('metro.runHintInstall') : t('metro.runHint')}
        path={Glyphs.run}
        disabled={busy !== null}
        onClick={runDebug}
      />
    ) : null;

  const section = (
    <section className="metro-row-section" aria-label={t('metro.title')}>
      <span className="field-label">{t('metro.label')}</span>
      <div className="metro-row small">
        <span className={metro?.running ? 'state-dot on ok' : 'state-dot'} aria-hidden="true" />
        <span className="metro-state">{!metro ? t('metro.checking') : metro.running ? t('metro.serving') : t('metro.notServing')}</span>
        {metro?.running ? (
          <span className="muted">
            {[metro.ours ? t('metro.startedHere') : t('metro.startedElsewhere'), reversed ? t('metro.reverseSet') : ''].filter(Boolean).map((part) => ` · ${part}`)}
          </span>
        ) : null}
        <span className="spacer" />
        {metro?.ours && (
          <IconButton
            showLabel
            label={t('metro.stop')}
            path={Glyphs.stop}
            disabled={busy !== null}
            onClick={() => void run('stop', async () => window.fluxon.devices.metroStop().then(() => undefined))}
          />
        )}
      </div>
      {metro?.ours && lines.length > 0 && (
        <div className="log-lines metro-lines">
          {lines.map((line, index) => (
            <div key={index} className="log-line">
              {line}
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return { runButton, section, outcome: <Outcome error={error} status={status} /> };
}
