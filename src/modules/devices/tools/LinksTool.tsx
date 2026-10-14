import { useEffect, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * Orbit's links, opened as if tapped somewhere else: the invite in both forms, and any
 * other `orbit://` or `https://` link. The web form uses the host the app itself claims,
 * read from its configuration, so testing it tests the real claim (#180).
 */
export function LinksTool({ device, caps }: ToolProps) {
  const [code, setCode] = useState('ABC123');
  const [custom, setCustom] = useState('');
  const [forceOrbit, setForceOrbit] = useState(false);
  const [webUrl, setWebUrl] = useState<string | undefined>(undefined);
  const { busy, error, status, run } = useAction();

  useEffect(() => {
    void window.orb.devices.config().then((config) => setWebUrl(config.webUrl));
  }, []);

  const open = (url: string) =>
    void run('open', async () => {
      await window.orb.devices.link(device.id, url, forceOrbit);

      return t('links.opened', { url });
    });

  const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const invites = [`orbit://join/${cleanCode}`, ...(webUrl ? [`${webUrl.replace(/\/$/, '')}/join/${cleanCode}`] : [])];

  return (
    <div className="tool">
      <Gate device={device} caps={caps} need="links">
        <section>
          <h3>{t('links.invite')}</h3>
          <input className="field mono" aria-label={t('links.code')} value={code} onChange={(event) => setCode(event.target.value)} />
          {invites.map((url) => (
            <div key={url} className="row">
              <code className="address grow" data-tip={url}>
                {url}
              </code>
              <IconButton tone="primary" label={t('links.open')} path={Glyphs.open} disabled={busy !== null || !cleanCode} onClick={() => open(url)} />
            </div>
          ))}
        </section>

        <section>
          <h3>{t('links.custom')}</h3>
          <div className="row">
            <input className="field" placeholder={t('links.customPlaceholder')} value={custom} onChange={(event) => setCustom(event.target.value)} />
            <IconButton tone="primary" label={t('links.open')} path={Glyphs.open} disabled={busy !== null || !custom.trim()} onClick={() => open(custom.trim())} />
          </div>
        </section>

        {device.platform === 'android' && (
          <section>
            <label className="toggle">
              <input type="checkbox" checked={forceOrbit} onChange={(event) => setForceOrbit(event.target.checked)} />
              {t('links.forceOrbit')}
            </label>
            <p className="muted small">{t('links.forceOrbitHint')}</p>
          </section>
        )}
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
