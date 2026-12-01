import { useCallback, useEffect, useState } from 'react';

import { whoseClient } from '../../../engine/fusedLocation.ts';
import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import type { CrashReport, Diagnostics, DumpResult, LocationUsers, WatchLink } from '../api.ts';
import { requestWords } from '../locationWords.ts';
import { LocationUsersSection } from './LocationUsersSection.tsx';
import { WatchLinkSection } from './WatchLinkSection.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

type Part = 'exits' | 'location' | 'wear' | 'crashes';

/** An exit Android records for a reason worth a second look. */
const BadExit = /LOW MEMORY|CRASH|ANR|SIGNALED/;

/** A summary on top: a name, one line that answers, one that explains. */
function Card({ title, value, detail, tone }: { title: string; value: string; detail?: string; tone?: 'bad' | 'warn' | 'ok' }) {
  return (
    <div className={tone ? `diag-card ${tone}` : 'diag-card'}>
      <span className="diag-card-title">{title}</span>
      <span className="diag-card-value">{value}</span>
      {detail && <span className="muted small">{detail}</span>}
    </div>
  );
}

/**
 * Why Orbit stopped, who is using location, and what a watch is paired to
 * (2026-10-14 rebuild).
 *
 * Everything is read at once and summarised in cards on top, so the answer to "is
 * anything wrong" is one glance; a part's detail is one click below. On Android: the
 * exit record (`exit-info`, which explained the overnight gaps of 2026-09-25), who has
 * asked for location, the Wear link; Capture saves all of it, logcat included, before
 * the device's small buffers wrap. On a simulator: its crash reports on the Mac, read
 * into what killed it and where, and each can be saved to this PC.
 */
export function DiagnosticsTool({ device, caps, app }: ToolProps) {
  const android = device.platform === 'android';
  const need = android ? 'exits' : 'crashReports';
  const [found, setFound] = useState<Diagnostics | null>(null);
  const [users, setUsers] = useState<LocationUsers | null>(null);
  const [link, setLink] = useState<WatchLink | null>(null);
  const [captured, setCaptured] = useState<DumpResult | null>(null);
  const [savedCrash, setSavedCrash] = useState<string | null>(null);
  const [part, setPart] = useState<Part>(android ? 'exits' : 'crashes');
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(
    () =>
      void run('refresh', async () => {
        // Each part on its own: one that fails leaves the others to answer.
        const [diagnostics, location, wear] = await Promise.allSettled([
          caps[need] ? window.fluxon.devices.diagnostics(device.id) : Promise.resolve(null),
          caps.locationUsers ? window.fluxon.devices.locationUsers(device.id) : Promise.resolve(null),
          caps.watchLink ? window.fluxon.devices.watchLink(device.id) : Promise.resolve(null),
        ]);

        setFound(diagnostics.status === 'fulfilled' ? diagnostics.value : null);
        setUsers(location.status === 'fulfilled' ? location.value : null);
        setLink(wear.status === 'fulfilled' ? wear.value : null);

        const failed = [diagnostics, location, wear].find((result) => result.status === 'rejected');

        if (failed?.status === 'rejected') {
          throw failed.reason;
        }
      }),
    [device.id, caps, need, run],
  );

  useEffect(() => {
    setFound(null);
    setUsers(null);
    setLink(null);
    setCaptured(null);
    setSavedCrash(null);
    setPart(android ? 'exits' : 'crashes');

    if (caps[need]) {
      refresh();
    }
  }, [device.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const capture = () =>
    void run('capture', async () => {
      setCaptured(await window.fluxon.devices.dump(device.id));
    });

  const saveCrash = (crash: CrashReport) =>
    void run('save', async () => {
      const { file } = await window.fluxon.devices.crashSave(device.id, crash.file);

      setSavedCrash(file);
    });

  const parts: Part[] = android ? ['exits', 'location', 'wear'] : ['crashes'];

  return (
    <div className="tool diagnostics">
      <Gate device={device} caps={caps} need={need}>
        <div className="button-bar" role="toolbar" aria-label={t('diagnostics.title')}>
          <IconButton showLabel label={t('diagnostics.refresh')} path={Glyphs.refresh} spinning={busy === 'refresh'} disabled={busy !== null} onClick={refresh} />
          {caps.dump && (
            <IconButton
              showLabel
              tone="primary"
              label={busy === 'capture' ? t('diagnostics.capturing') : t('diagnostics.capture')}
              hint={t('diagnostics.captureHint')}
              path={Glyphs.download}
              disabled={busy !== null}
              onClick={capture}
            />
          )}
        </div>

        {captured && (
          <p className="saved">
            {t('diagnostics.captured', { folder: captured.folder })}
            <button className="link" onClick={() => void window.fluxon.devices.reveal(captured.file)}>
              {t('saved.reveal')}
            </button>
          </p>
        )}
        {captured && captured.failed.length > 0 && <p className="muted small">{t('diagnostics.captureFailed', { parts: captured.failed.join(', ') })}</p>}

        <div className="diag-cards">
          {android ? (
            <>
              <ExitCard found={found} />
              <LocationCard users={users} appId={app?.android?.id} />
              <WearCard link={link} />
            </>
          ) : (
            <CrashCard found={found} />
          )}
        </div>

        {parts.length > 1 && (
          <div className="segmented" role="tablist" aria-label={t('diagnostics.title')}>
            {parts.map((each) => (
              <button key={each} type="button" role="tab" aria-selected={part === each} className={part === each ? 'active' : undefined} onClick={() => setPart(each)}>
                {t(`diagnostics.parts.${each}`)}
              </button>
            ))}
          </div>
        )}

        {part === 'exits' && <Exits found={found} />}
        {part === 'location' && <LocationUsersSection found={users} appId={app?.android?.id} />}
        {part === 'wear' && <WatchLinkSection found={link} />}
        {part === 'crashes' && (
          <Crashes
            crashes={found?.crashes ?? null}
            saving={busy === 'save'}
            saved={savedCrash}
            onSave={saveCrash}
          />
        )}
      </Gate>
      <Outcome error={error ? message(error) : null} status={status} />
    </div>
  );
}

function ExitCard({ found }: { found: Diagnostics | null }) {
  const last = found?.exits?.[0];

  if (!found) {
    return <Card title={t('diagnostics.cards.process')} value={t('diagnostics.reading')} />;
  }

  return last ? (
    <Card
      title={t('diagnostics.cards.process')}
      value={t('diagnostics.lastExit', { reason: last.reason })}
      detail={[last.timestamp, last.rss && t('diagnostics.memory', { rss: last.rss })].filter(Boolean).join(' · ')}
      tone={BadExit.test(last.reason) ? 'bad' : undefined}
    />
  ) : (
    <Card title={t('diagnostics.cards.process')} value={t('diagnostics.noExits')} tone="ok" />
  );
}

function LocationCard({ users, appId }: { users: LocationUsers | null; appId?: string }) {
  if (!users) {
    return <Card title={t('diagnostics.cards.location')} value={t('diagnostics.reading')} />;
  }

  const gpsNow = users.gps.some((span) => span.to === undefined);
  const own = users.active.find((entry) => whoseClient(entry.client, entry.request, appId) === 'app' && entry.request.priority !== 'passive');

  return (
    <Card
      title={t('diagnostics.cards.location')}
      value={gpsNow ? t('diagnostics.gpsOn') : t('diagnostics.gpsOff')}
      detail={own ? t('diagnostics.appAsking', { request: requestWords(t, own.request, own.client.packageName) }) : t('diagnostics.appNotAsking')}
      tone={gpsNow ? 'warn' : undefined}
    />
  );
}

function WearCard({ link }: { link: WatchLink | null }) {
  if (!link) {
    return <Card title={t('diagnostics.cards.wear')} value={t('diagnostics.reading')} />;
  }

  const peers = link.peers.filter((peer) => peer.isWatch !== link.local?.isWatch);
  const first = peers[0];
  const mismatched = peers.some((peer) => peer.appSameKey === false);

  return first ? (
    <Card
      title={t('diagnostics.cards.wear')}
      value={first.connected ? t('diagnostics.pairedConnected', { name: first.name }) : t('diagnostics.pairedAway', { name: first.name })}
      detail={mismatched ? t('diagnostics.keysDiffer') : peers.length > 1 ? t('diagnostics.morePaired', { count: peers.length - 1 }) : undefined}
      tone={mismatched ? 'warn' : 'ok'}
    />
  ) : (
    <Card title={t('diagnostics.cards.wear')} value={t('diagnostics.nothingPaired')} />
  );
}

function CrashCard({ found }: { found: Diagnostics | null }) {
  const crashes = found?.crashes;
  const newest = crashes?.[0];

  if (!crashes) {
    return <Card title={t('diagnostics.cards.crashes')} value={t('diagnostics.reading')} />;
  }

  return newest ? (
    <Card
      title={t('diagnostics.cards.crashes')}
      value={t('diagnostics.crashCount', { count: crashes.length })}
      detail={t('diagnostics.newestCrash', { what: newest.summary.what ?? '?', time: newest.summary.time ?? '' })}
      tone="bad"
    />
  ) : (
    <Card title={t('diagnostics.cards.crashes')} value={t('diagnostics.noCrashes')} tone="ok" />
  );
}

function Exits({ found }: { found: Diagnostics | null }) {
  if (!found?.exits) {
    return null;
  }

  return (
    <section>
      {found.exits.length === 0 && <p className="muted small">{t('diagnostics.noExits')}</p>}
      {found.exits.map((exit) => (
        <div key={`${exit.timestamp}-${exit.pid}`} className={BadExit.test(exit.reason) ? 'exit bad' : 'exit'}>
          <div className="row">
            <strong>{exit.reason}</strong>
            {exit.subreason && <span className="muted">{exit.subreason}</span>}
            <span className="grow" />
            <span className="mono small">{exit.timestamp}</span>
          </div>
          {(exit.rss || exit.description) && (
            <p className="muted small">{[exit.rss && t('diagnostics.memory', { rss: exit.rss }), exit.description].filter(Boolean).join(' · ')}</p>
          )}
        </div>
      ))}
    </section>
  );
}

function Frames({ title, frames }: { title: string; frames: CrashReport['summary']['frames'] }) {
  return frames.length === 0 ? null : (
    <div className="crash-frames">
      <span className="muted small">{title}</span>
      {frames.map((frame, index) => (
        <div key={index} className="crash-frame mono small">
          <span className="crash-image">{frame.image}</span>
          <span>{frame.symbol ?? '?'}</span>
        </div>
      ))}
    </div>
  );
}

function Crashes({
  crashes,
  saving,
  saved,
  onSave,
}: {
  crashes: readonly CrashReport[] | null;
  saving: boolean;
  saved: string | null;
  onSave: (crash: CrashReport) => void;
}) {
  if (!crashes) {
    return null;
  }

  return (
    <section>
      {crashes.length === 0 && <p className="muted small">{t('diagnostics.noCrashes')}</p>}
      {saved && (
        <p className="saved">
          {t('saved.file', { name: saved.split(/[\\/]/).pop() ?? saved })}
          <button className="link" onClick={() => void window.fluxon.devices.reveal(saved)}>
            {t('saved.reveal')}
          </button>
        </p>
      )}
      {crashes.map((crash) => (
        <div key={crash.file} className="exit bad crash">
          <div className="row">
            <strong>{crash.summary.what ?? t('diagnostics.unknownCrash')}</strong>
            <span className="grow" />
            <span className="mono small">{crash.summary.time}</span>
            <IconButton label={t('diagnostics.saveCrash')} hint={crash.file} path={Glyphs.save} disabled={saving} onClick={() => onSave(crash)} />
          </div>
          <p className="muted small">
            {t('diagnostics.crashBuild', { app: crash.summary.app, version: crash.summary.version ?? '?', build: crash.summary.build ?? '?' })}
            {crash.summary.detail && ` · ${crash.summary.detail}`}
          </p>
          <Frames title={t('diagnostics.thrownAt')} frames={crash.summary.thrownAt} />
          <Frames title={t('diagnostics.crashedIn')} frames={crash.summary.frames} />
        </div>
      ))}
    </section>
  );
}
