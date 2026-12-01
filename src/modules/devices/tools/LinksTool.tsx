import { useCallback, useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import type { AppLinkState } from '../api.ts';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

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
 * Links opened on a device as if tapped somewhere else (2026-12-01 rebuild): the project's
 * own (fluxon.yaml `devices.links`), and any https:// link or link on the app's own
 * scheme. On Android the tab says whether the app's app-link claims verified, which
 * decides whether a link tapped in Messages opens the app or the website, and a link can
 * be handed to the app directly whatever the claim says.
 *
 * It built Orbit's invite links and offered Orbit's screens by their routes until then;
 * Orbit keeps those as its own links in its fluxon.yaml.
 */
export function LinksTool({ device, caps, app, config }: ToolProps) {
  const [custom, setCustom] = useState('');
  const [recent, setRecent] = useState<string[]>(recallRecent);
  const [inApp, setInApp] = useState(false);
  const [claims, setClaims] = useState<readonly AppLinkState[] | null>(null);
  const [checking, setChecking] = useState(false);
  const { busy, error, status, run } = useAction();
  const links = config?.links ?? [];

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
      await window.fluxon.devices.link(device.id, url, inApp);

      if (remember) {
        setRecent((current) => [url, ...current.filter((other) => other !== url)].slice(0, RecentKept));
      }

      return t('links.opened', { url });
    });

  const android = device.platform === 'android';

  return (
    <div className="tool links">
      <Gate device={device} caps={caps} need="links">
        {links.length > 0 ? (
          <section>
            <h3>{t('links.project')}</h3>
            <div className="link-cards">
              {links.map(({ name, url }) => (
                <div key={name} className="link-card">
                  <span className="link-name">{name}</span>
                  <code className="link-url" data-tip={url}>
                    {url}
                  </code>
                  <IconButton showLabel tone="primary" label={t('links.open')} path={Glyphs.open} disabled={busy !== null} onClick={() => open(url)} />
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section>
          <h3>{t('links.custom')}</h3>
          <div className="row">
            <input
              className="field grow mono"
              placeholder={app?.scheme ? t('links.customPlaceholderScheme', { scheme: app.scheme }) : t('links.customPlaceholder')}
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
          {links.length === 0 ? <p className="muted small">{t('links.noProjectLinks')}</p> : null}
        </section>

        {android && (
          <section>
            <h3>{t('links.android')}</h3>
            <div className="row wrap">
              <span className="muted small">{t('links.openWith')}</span>
              <div className="segmented" role="radiogroup" aria-label={t('links.openWith')}>
                {([false, true] as const).map((direct) => (
                  <button
                    key={String(direct)}
                    type="button"
                    role="radio"
                    aria-checked={inApp === direct}
                    className={inApp === direct ? 'active' : undefined}
                    data-tip={t(direct ? 'links.withApp' : 'links.withAndroid')}
                    data-tip-hint={t(direct ? 'links.withAppHint' : 'links.withAndroidHint')}
                    onClick={() => setInApp(direct)}
                  >
                    {t(direct ? 'links.withApp' : 'links.withAndroid')}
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
          </section>
        )}
      </Gate>
      <Outcome error={error ? message(error) : null} status={status} />
    </div>
  );
}
