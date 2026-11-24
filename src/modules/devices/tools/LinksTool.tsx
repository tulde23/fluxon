import { useCallback, useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import type { AppLinkState } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * Screens of the app, opened by their `orbit://` route (2026-10-14). Routes, not text:
 * they are expo-router's paths under `client/app`, with the `(tabs)` group left out as
 * the router leaves it out, so they stay in code and only their names are words.
 */
const Screens = [
  ['map', 'map'],
  ['timeline', 'timeline'],
  ['places', 'places'],
  ['newPlace', 'place/new'],
  ['loop', 'loop'],
  ['invite', 'loop/invite'],
  ['checkIn', 'check-in'],
  ['settings', 'settings'],
  ['alerts', 'settings/alerts'],
  ['devices', 'settings/devices'],
  ['report', 'settings/report'],
  ['subscribe', 'subscribe'],
  ['help', 'help'],
] as const;

/** The links last opened by hand, per viewer, newest first. */
const RecentKey = 'fluxon.links.recent';
const RecentKept = 6;

function recallRecent(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(RecentKey) ?? '[]');

    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string').slice(0, RecentKept) : [];
  } catch {
    return [];
  }
}

/**
 * Orbit's links, opened as if tapped somewhere else (2026-10-14 rebuild): the invite in
 * both forms, any screen of the app, and any other link. The web form uses the host the
 * app itself claims, read from its configuration, so opening it tests the real claim
 * (#180), and on Android the tab says whether that claim verified, which decides whether
 * an invite tapped in Messages opens Orbit or the website.
 */
export function LinksTool({ device, caps }: ToolProps) {
  const [code, setCode] = useState('ABC123');
  const [custom, setCustom] = useState('');
  const [recent, setRecent] = useState<string[]>(recallRecent);
  const [forceOrbit, setForceOrbit] = useState(false);
  const [webUrl, setWebUrl] = useState<string | undefined>(undefined);
  const [claims, setClaims] = useState<readonly AppLinkState[] | null>(null);
  const [checking, setChecking] = useState(false);
  const { busy, error, status, run } = useAction();

  useEffect(() => {
    void window.fluxon.devices.config().then((config) => setWebUrl(config.webUrl));
  }, []);

  const readClaims = useCallback(
    async (recheck: boolean) => {
      if (!caps.appLinks) {
        return;
      }

      setChecking(true);

      try {
        setClaims(await window.fluxon.devices.appLinks(device.id, recheck));
      } catch {
        setClaims(null);
      } finally {
        setChecking(false);
      }
    },
    [device.id, caps.appLinks],
  );

  useEffect(() => {
    void readClaims(false);
  }, [readClaims]);

  useEffect(() => {
    try {
      localStorage.setItem(RecentKey, JSON.stringify(recent));
    } catch {
      // Remembering is a nicety.
    }
  }, [recent]);

  const open = (url: string, remember = false) =>
    void run('open', async () => {
      await window.fluxon.devices.link(device.id, url, forceOrbit);

      if (remember) {
        setRecent((current) => [url, ...current.filter((other) => other !== url)].slice(0, RecentKept));
      }

      return t('links.opened', { url });
    });

  const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const invites: readonly { kind: 'app' | 'web'; url: string }[] = [
    { kind: 'app', url: `orbit://join/${cleanCode}` },
    ...(webUrl ? [{ kind: 'web' as const, url: `${webUrl.replace(/\/$/, '')}/join/${cleanCode}` }] : []),
  ];
  const android = device.platform === 'android';

  return (
    <div className="tool links">
      <Gate device={device} caps={caps} need="links">
        <section>
          <h3>{t('links.invite')}</h3>
          <div className="row">
            <span className="muted small">{t('links.code')}</span>
            <input
              className="field mono code-field"
              aria-label={t('links.code')}
              value={code}
              maxLength={12}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
            />
          </div>
          <div className="link-cards">
            {invites.map(({ kind, url }) => (
              <div key={kind} className="link-card">
                <span className={`badge ${kind === 'app' ? 'orbit' : 'ok'}`}>{t(`links.kinds.${kind}`)}</span>
                <code className="link-url" data-tip={url} data-tip-hint={t(`links.kindHints.${kind}`)}>
                  {url}
                </code>
                <IconButton showLabel tone="primary" label={t('links.open')} path={Glyphs.open} disabled={busy !== null || !cleanCode} onClick={() => open(url)} />
              </div>
            ))}
          </div>

          {android && (
            <>
              <div className="row wrap">
                <span className="muted small">{t('links.openWith')}</span>
                <div className="segmented" role="radiogroup" aria-label={t('links.openWith')}>
                  {([false, true] as const).map((orbit) => (
                    <button
                      key={String(orbit)}
                      type="button"
                      role="radio"
                      aria-checked={forceOrbit === orbit}
                      className={forceOrbit === orbit ? 'active' : undefined}
                      data-tip={t(orbit ? 'links.withOrbit' : 'links.withAndroid')}
                      data-tip-hint={t(orbit ? 'links.withOrbitHint' : 'links.withAndroidHint')}
                      onClick={() => setForceOrbit(orbit)}
                    >
                      {t(orbit ? 'links.withOrbit' : 'links.withAndroid')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="claims">
                <span className="muted small">{t('links.claim')}</span>
                {checking ? (
                  <span className="muted small">{t('links.checking')}</span>
                ) : claims === null || claims.length === 0 ? (
                  <span className="muted small">{t('links.noClaim')}</span>
                ) : (
                  claims.map((claim) => (
                    <span
                      key={claim.host}
                      className={claim.verified ? 'claim ok' : 'claim warn'}
                      data-tip={claim.verified ? t('links.verified') : t('links.unverified', { state: claim.state })}
                      data-tip-hint={claim.verified ? t('links.verifiedHint') : t('links.unverifiedHint')}
                    >
                      <span className={claim.verified ? 'dot running' : 'dot offline'} />
                      {claim.host}
                      <span className="claim-state">{claim.verified ? t('links.verified') : t('links.unverified', { state: claim.state })}</span>
                    </span>
                  ))
                )}
                <IconButton label={t('links.recheck')} hint={t('links.recheckHint')} path={Glyphs.refresh} spinning={checking} disabled={checking} onClick={() => void readClaims(true)} />
              </div>
            </>
          )}
        </section>

        <section>
          <h3>{t('links.screens')}</h3>
          <div className="tag-chips">
            {Screens.map(([name, route]) => (
              <button
                key={route}
                type="button"
                className="tag-chip screen-chip"
                disabled={busy !== null}
                data-tip={`orbit://${route}`}
                onClick={() => open(`orbit://${route}`)}
              >
                {t(`links.screenNames.${name}`)}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3>{t('links.custom')}</h3>
          <div className="row">
            <input
              className="field grow mono"
              placeholder={t('links.customPlaceholder')}
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && custom.trim() && open(custom.trim(), true)}
            />
            <IconButton showLabel tone="primary" label={t('links.open')} path={Glyphs.open} disabled={busy !== null || !custom.trim()} onClick={() => open(custom.trim(), true)} />
          </div>
          {recent.length > 0 && (
            <div className="tag-chips">
              <span className="muted small">{t('links.recent')}</span>
              {recent.map((url) => (
                <button key={url} type="button" className="tag-chip mono" data-tip={url} onClick={() => setCustom(url)}>
                  {url.length > 40 ? `${url.slice(0, 39)}…` : url}
                </button>
              ))}
            </div>
          )}
        </section>
      </Gate>
      <Outcome error={error ? message(error) : null} status={status} />
    </div>
  );
}
