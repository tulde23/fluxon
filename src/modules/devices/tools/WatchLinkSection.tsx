import { useCallback, useEffect, useState } from 'react';

import type { WatchLink, WatchLinkPeer } from '../api.ts';
import { requestWords } from '../locationWords.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** One paired device: whether it is up, whether Orbit on both ends can talk, and what it asks for. */
function Peer({ peer, local }: { peer: WatchLinkPeer; local: WatchLink['local'] }) {
  const state = [
    t(`watchLink.kind.${peer.isWatch ? 'watch' : 'phone'}`),
    peer.connected ? t('watchLink.connected') : t('watchLink.notConnected'),
    ...(peer.nearby ? [] : [t('watchLink.notNearby')]),
    ...(peer.hops !== undefined && peer.hops > 1 ? [t('watchLink.viaHops', { hops: peer.hops })] : []),
    ...(peer.deviceId ? [t('watchLink.here')] : []),
  ].join(', ');

  // Orbit's own pairing is only worth a word when this device has Orbit at all.
  const orbit = local?.orbit
    ? peer.orbit
      ? peer.orbitSameKey === false
        ? null
        : t('watchLink.orbitHere')
      : t('watchLink.orbitMissingThere', { name: peer.name })
    : null;

  return (
    <div className="exit">
      <strong>{t('watchLink.peer', { name: peer.name, id: peer.id })}</strong>
      <p className="muted small">
        {state}
        {orbit && ` · ${orbit}`}
      </p>
      {peer.orbitSameKey === false && <p className="warning small">{t('watchLink.differentKeys')}</p>}
      {peer.isWatch && !local?.isWatch && (
        <p className={peer.asking ? 'small' : 'muted small'}>
          {peer.asking ? (
            <>
              <span className="badge watch">{t('locationUsers.whose.watch')}</span>{' '}
              {t('watchLink.asking', { request: requestWords(t, peer.asking) })}
            </>
          ) : (
            t('watchLink.notAsking')
          )}
        </p>
      )}
    </div>
  );
}

/**
 * Which phone this watch is paired to over Wear, or which watches this phone has.
 *
 * Written on 2026-10-14, when the GPS that ran on a phone at 05:23 was the watch's
 * request, carried out on the phone it was connected to, and the phone's Orbit and
 * the watch's turned out to be signed with different keys. Each paired device is
 * found in the device list when adb reaches it too. No Bluetooth address and no
 * signing key is ever shown (see `engine/wearLink.ts`).
 */
export function WatchLinkSection({ device, caps }: ToolProps) {
  const [found, setFound] = useState<WatchLink | null>(null);
  const { busy, error, status, run } = useAction();

  const refresh = useCallback(
    () =>
      void run('refresh', async () => {
        setFound(await window.orb.devices.watchLink(device.id));
      }),
    [device.id, run],
  );

  useEffect(() => {
    setFound(null);

    if (caps.watchLink) {
      refresh();
    }
  }, [device.id, caps.watchLink, refresh]);

  const local = found?.local;
  const peers = (found?.peers ?? []).filter((peer) => peer.isWatch !== local?.isWatch);

  return (
    <section>
      <Gate device={device} caps={caps} need="watchLink">
        <div className="row">
          <h3 className="grow">{t('watchLink.title')}</h3>
          <button className="secondary" onClick={refresh} disabled={busy !== null}>
            {t('diagnostics.refresh')}
          </button>
        </div>
        <p className="muted small">{t('watchLink.lead')}</p>

        {found && (
          <>
            <p className="small">
              {local
                ? t(local.isWatch ? 'watchLink.thisWatch' : 'watchLink.thisPhone', { name: local.name, id: local.id })
                : t('watchLink.unknown')}
              {local && !local.orbit && ` · ${t('watchLink.orbitMissingHere')}`}
            </p>
            {peers.length === 0 && <p className="muted small">{t('watchLink.none')}</p>}
            {peers.map((peer) => (
              <Peer key={peer.id} peer={peer} local={local} />
            ))}
          </>
        )}
      </Gate>
      <Outcome error={error} status={status} />
    </section>
  );
}
