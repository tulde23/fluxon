/**
 * The words for who is using location, shared by Diagnostics and `orb dev
 * location-users`. Each passes in its own `t` over devices.json, so this file imports
 * the text's type and the pure engine and nothing else, and loads under Node's type
 * stripping.
 */
import type Devices from '../../../locales/en-US/devices.json';
import { type LocationEvent, type LocationRequest, type LocationSpan, spanMs } from '../../engine/fusedLocation.ts';
import type { Translate } from '../../shared/i18n.ts';

type T = Translate<typeof Devices>;

/** `10-14 05:23:01`: the dump's stamp to the second, which is as fine as anybody reads it. */
export const shortStamp = (stamp: string) => stamp.slice(0, 14);

/** "6m 7s", "15s", "1h 2m". */
export function durationWords(t: T, ms: number | undefined): string {
  if (ms === undefined) {
    return t('locationUsers.duration.unknown');
  }

  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  if (hours > 0) {
    return t('locationUsers.duration.hours', { hours, minutes });
  }

  return minutes > 0 ? t('locationUsers.duration.minutes', { minutes, seconds }) : t('locationUsers.duration.seconds', { seconds });
}

/** "high accuracy · every 2m · at most every 1m · for app.stayorbit". */
export function requestWords(t: T, request: LocationRequest, packageName?: string): string {
  const parts = [t(`locationUsers.priority.${request.priority}`)];

  if (request.interval) {
    parts.push(t('locationUsers.request.every', { interval: request.interval }));
  }

  if (request.minInterval) {
    parts.push(t('locationUsers.request.minInterval', { interval: request.minInterval }));
  }

  if (request.maxUpdateAge) {
    parts.push(t('locationUsers.request.maxAge', { age: request.maxUpdateAge }));
  }

  if (request.duration) {
    parts.push(t('locationUsers.request.duration', { duration: request.duration }));
  }

  // Who it is charged to, when that is somebody other than the asker: the engine
  // serving everybody, or Play services' geofencer working for an app.
  const others = request.workSource.filter((name) => name !== packageName);

  if (others.length > 0) {
    parts.push(t('locationUsers.request.for', { apps: request.workSource.join(', ') }));
  }

  return parts.join(' · ');
}

/** "10-14 05:23:01 – 10-14 05:29:08 (6m 7s)", with the open ends said as such. */
export function spanWords(t: T, span: LocationSpan, since: string | undefined, now: string | undefined): string {
  const from = span.from ? shortStamp(span.from) : t('locationUsers.beforeLog', { since: since ? shortStamp(since) : '' });
  const to = span.to ? shortStamp(span.to) : t('locationUsers.ongoing');

  return t('locationUsers.span', { from, to, duration: durationWords(t, spanMs(span, now)) });
}

/** What one entry in the event log says, without its time or its client. */
export function eventWords(t: T, event: LocationEvent): string {
  switch (event.kind) {
    case 'added':
    case 'changed':
      return t(`locationUsers.event.${event.kind}`, {
        request: event.request ? requestWords(t, event.request, event.client?.packageName) : '',
      });
    case 'removed':
      return t('locationUsers.event.removed');
    case 'engine': {
      const request = event.request ? requestWords(t, event.request) : '';

      return event.delayedBy
        ? t('locationUsers.event.engineDelayed', { delay: event.delayedBy, request })
        : t('locationUsers.event.engine', { request });
    }
    case 'gpsOn':
      return t('locationUsers.event.gpsOn', { interval: event.interval ?? '' });
    case 'gpsOff':
      return t('locationUsers.event.gpsOff');
    case 'delegated':
      return t('locationUsers.event.delegated', { node: event.node ?? '' });
  }
}
