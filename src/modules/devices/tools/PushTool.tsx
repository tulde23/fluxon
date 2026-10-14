import { useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/**
 * The server's notifications, as `ApnsPushNotifier.Payload` shapes them: `aps` with an
 * alert and sound, and the deep-link data (`eventId`, `loopId`, `type`) beside it, never
 * inside it. The `type` values are `EventType` names, which the app switches on.
 */
const Samples = {
  sos: 'Sos',
  checkIn: 'CheckIn',
  arrive: 'GeofenceEnter',
  leave: 'GeofenceExit',
  battery: 'LowBattery',
} as const;

type Sample = keyof typeof Samples;

function payloadFor(sample: Sample): string {
  return JSON.stringify(
    {
      aps: {
        alert: { title: t(`push.samples.${sample}.title`), body: t(`push.samples.${sample}.body`) },
        sound: 'default',
      },
      eventId: crypto.randomUUID(),
      loopId: crypto.randomUUID(),
      type: Samples[sample],
    },
    null,
    2,
  );
}

export function PushTool({ device, caps }: ToolProps) {
  const [payload, setPayload] = useState(() => payloadFor('checkIn'));
  const { busy, error, status, run } = useAction();

  const send = () =>
    void run('send', async () => {
      await window.orb.devices.push(device.id, payload);

      return t('push.sent');
    });

  return (
    <div className="tool">
      <Gate device={device} caps={caps} need="push">
        <p className="muted small">{t('push.intro')}</p>
        <section>
          <h3>{t('push.presets')}</h3>
          <div className="row wrap">
            {(Object.keys(Samples) as Sample[]).map((sample) => (
              <button key={sample} className="secondary" onClick={() => setPayload(payloadFor(sample))}>
                {t(`push.samples.${sample}.label`)}
              </button>
            ))}
          </div>
          <p className="muted small">{t('push.sampleNote')}</p>
        </section>
        <section>
          <h3>{t('push.payload')}</h3>
          <textarea className="field mono" rows={12} spellCheck={false} value={payload} onChange={(event) => setPayload(event.target.value)} />
          <IconButton tone="primary" label={t('push.send')} path={Glyphs.send} disabled={busy !== null} onClick={send} />
        </section>
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
