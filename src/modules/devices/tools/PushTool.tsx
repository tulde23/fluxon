import { useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** What a notification looks like before anything is chosen: an alert and a sound, APNs' own shape. */
const Sample = { aps: { alert: { title: 'Hello', body: 'Sent from Fluxon' }, sound: 'default' } };

const sampleText = (): string => JSON.stringify(Sample, null, 2);

/** The title and body an APNs payload's alert shows, for the preview; blank when it has none. */
function alertOf(payload: string): { readonly title: string; readonly body: string } | null {
  try {
    const value = JSON.parse(payload) as { aps?: { alert?: unknown } };
    const alert = value.aps?.alert;

    if (typeof alert === 'string') {
      return { title: '', body: alert };
    }

    if (alert && typeof alert === 'object') {
      const { title, body } = alert as { title?: unknown; body?: unknown };

      return { title: typeof title === 'string' ? title : '', body: typeof body === 'string' ? body : '' };
    }

    return { title: '', body: '' };
  } catch {
    return null;
  }
}

/**
 * A notification to an iOS simulator (2026-12-01 rebuild): one of the project's own, each
 * a payload file its fluxon.yaml names (`devices.pushes`), or a plain sample, as JSON to
 * edit before sending. Sent with `simctl push` to the tab's app, straight to the simulator
 * rather than through APNs, so it tests how the app presents a notification and where a
 * tap goes, not delivery. Android has no such door: only Google Play services may hand an
 * app a push, so the tab says so rather than pretend.
 *
 * It offered Orbit's ten event kinds, worded as Orbit's server words them, until then;
 * Orbit keeps them as files in its own repository.
 */
export function PushTool({ device, caps, config }: ToolProps) {
  const presets = config?.pushes ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const [payload, setPayload] = useState(sampleText);
  const { busy, error, status, run } = useAction();
  const alert = alertOf(payload);

  const choose = (name: string | null) =>
    void run('load', async () => {
      setChosen(name);
      setPayload(name === null ? sampleText() : await window.fluxon.devices.pushPreset(name));
    });

  const send = () =>
    void run('send', async () => {
      await window.fluxon.devices.push(device.id, payload);

      return t('push.sent', { title: alert?.title || alert?.body || '' });
    });

  return (
    <div className="tool push">
      <Gate device={device} caps={caps} need="push">
        <section>
          <h3>{t('push.what')}</h3>
          <div className="push-kinds">
            <button type="button" className={chosen === null ? 'push-kind active' : 'push-kind'} aria-pressed={chosen === null} onClick={() => choose(null)}>
              {t('push.sample')}
            </button>
            {presets.map((name) => (
              <button key={name} type="button" className={chosen === name ? 'push-kind active' : 'push-kind'} aria-pressed={chosen === name} onClick={() => choose(name)}>
                {name}
              </button>
            ))}
          </div>
          {presets.length === 0 ? <p className="muted small">{t('push.noPresets')}</p> : null}
        </section>

        <section>
          <h3>{t('push.preview')}</h3>
          <div className="push-preview">
            <div className="push-app">
              <span className="push-icon" aria-hidden="true" />
              <span className="push-app-name">{t('push.appName')}</span>
              <span className="muted small push-when">{t('push.now')}</span>
            </div>
            {alert ? (
              <>
                <div className="push-title">{alert.title}</div>
                <div className="push-body">{alert.body}</div>
              </>
            ) : (
              <div className="push-body warning">{t('push.badJson')}</div>
            )}
          </div>
        </section>

        <section>
          <h3>{t('push.payload')}</h3>
          <textarea className="field mono" rows={12} spellCheck={false} aria-label={t('push.payload')} value={payload} onChange={(event) => setPayload(event.target.value)} />
        </section>

        <div className="button-bar" role="toolbar" aria-label={t('push.send')}>
          <IconButton showLabel tone="primary" label={t('push.send')} hint={t('push.sendHint')} path={Glyphs.send} disabled={busy !== null || alert === null} onClick={send} />
        </div>
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
