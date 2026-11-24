import { useMemo, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Gate, Outcome, t, type ToolProps, useAction } from './shared.tsx';

/** The tier a push goes out on (`EventService.UrgencyFor`), drawn as its colour. */
type Tier = 'alert' | 'checkIn' | 'activity';

/**
 * Every notification the server sends a loop, by its `EventType` name (the payload's
 * `type`, which the app switches on, so it stays in code) and its tier. The words are
 * the server's own (`EventService.Wording`), in the locale file with `{{name}}` and
 * `{{place}}` where the server puts the person and the place (2026-10-14 rebuild).
 */
const Kinds = {
  help: { type: 'Sos', tier: 'alert' },
  lowBattery: { type: 'LowBattery', tier: 'alert' },
  checkIn: { type: 'CheckIn', tier: 'checkIn' },
  speed: { type: 'SpeedAlert', tier: 'checkIn' },
  signedOut: { type: 'SignedOut', tier: 'checkIn' },
  childPhone: { type: 'ChildPhoneSignIn', tier: 'checkIn' },
  arrive: { type: 'GeofenceEnter', tier: 'activity' },
  leave: { type: 'GeofenceExit', tier: 'activity' },
  offline: { type: 'DeviceOffline', tier: 'activity' },
  appClosed: { type: 'AppClosed', tier: 'activity' },
} as const satisfies Record<string, { type: string; tier: Tier }>;

type Kind = keyof typeof Kinds;

/** Kinds that name a place, so the place field is offered only for them. */
const WithPlace: readonly Kind[] = ['arrive', 'leave'];

/**
 * The payload `ApnsPushNotifier.Payload` shapes: `aps` with an alert and sound, and the
 * deep-link data (`eventId`, `loopId`, `type`) beside it, never inside it.
 */
function payloadFor(kind: Kind, title: string, body: string): string {
  return JSON.stringify(
    {
      aps: { alert: { title, body }, sound: 'default' },
      eventId: crypto.randomUUID(),
      loopId: crypto.randomUUID(),
      type: Kinds[kind].type,
    },
    null,
    2,
  );
}

/**
 * A notification to an iOS simulator, as the server would send it (2026-10-14 rebuild).
 *
 * Pick what happened, name who and where, and the title and body are the server's own
 * sentence for it, previewed as the phone will draw it. Sent with `simctl push`,
 * straight to the simulator rather than through APNs, so it tests how Orbit presents
 * a notification and where a tap goes, not delivery. Android has no such door: only
 * Google Play services may hand Orbit a push, so the tab says so rather than pretend.
 */
export function PushTool({ device, caps }: ToolProps) {
  const [kind, setKind] = useState<Kind>('checkIn');
  const [name, setName] = useState('Dana');
  const [place, setPlace] = useState('School');
  const [raw, setRaw] = useState<string | null>(null);
  const { busy, error, status, run } = useAction();

  const words = { name: name.trim() || 'Dana', place: place.trim() || 'School' };
  const title = t(`push.kinds.${kind}.title`, words);
  const body = t(`push.kinds.${kind}.body`, words);
  const payload = useMemo(() => payloadFor(kind, title, body), [kind, title, body]);

  const choose = (next: Kind) => {
    setKind(next);
    setRaw(null);
  };

  const send = () =>
    void run('send', async () => {
      await window.fluxon.devices.push(device.id, raw ?? payload);

      return t('push.sent', { title });
    });

  const tier = Kinds[kind].tier;

  return (
    <div className="tool push">
      <Gate device={device} caps={caps} need="push">
        <section>
          <h3>{t('push.what')}</h3>
          <div className="push-kinds">
            {(Object.keys(Kinds) as Kind[]).map((each) => (
              <button
                key={each}
                type="button"
                className={each === kind ? `push-kind tier-${Kinds[each].tier} active` : `push-kind tier-${Kinds[each].tier}`}
                aria-pressed={each === kind}
                data-tip={t(`push.tiers.${Kinds[each].tier}`)}
                data-tip-hint={t(`push.tierHints.${Kinds[each].tier}`)}
                onClick={() => choose(each)}
              >
                {t(`push.kinds.${each}.label`)}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3>{t('push.who')}</h3>
          <div className="row">
            <input className="field grow" aria-label={t('push.name')} placeholder={t('push.name')} value={name} onChange={(event) => (setName(event.target.value), setRaw(null))} />
            {WithPlace.includes(kind) && (
              <input className="field grow" aria-label={t('push.place')} placeholder={t('push.place')} value={place} onChange={(event) => (setPlace(event.target.value), setRaw(null))} />
            )}
          </div>
        </section>

        <section>
          <h3>{t('push.preview')}</h3>
          <div className={`push-preview tier-${tier}`}>
            <div className="push-app">
              <span className="push-icon" aria-hidden="true" />
              <span className="push-app-name">{t('push.appName')}</span>
              <span className={`badge push-tier tier-${tier}`}>{t(`push.tiers.${tier}`)}</span>
              <span className="muted small push-when">{t('push.now')}</span>
            </div>
            <div className="push-title">{title}</div>
            <div className="push-body">{body}</div>
          </div>
          <p className="muted small">{t(`push.tierHints.${tier}`)}</p>
        </section>

        <div className="button-bar" role="toolbar" aria-label={t('push.send')}>
          <IconButton showLabel tone="primary" label={t('push.send')} hint={t('push.sendHint')} path={Glyphs.send} disabled={busy !== null} onClick={send} />
          <IconButton
            showLabel
            label={raw === null ? t('push.editJson') : t('push.useFields')}
            hint={t('push.editJsonHint')}
            pressed={raw !== null}
            path={Glyphs.code}
            onClick={() => setRaw(raw === null ? payload : null)}
          />
        </div>

        {raw !== null && (
          <textarea className="field mono" rows={12} spellCheck={false} aria-label={t('push.payload')} value={raw} onChange={(event) => setRaw(event.target.value)} />
        )}
        <p className="muted small">{t('push.sampleNote')}</p>
      </Gate>
      <Outcome error={error} status={status} />
    </div>
  );
}
