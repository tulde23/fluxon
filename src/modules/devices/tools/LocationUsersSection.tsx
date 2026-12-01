import { useState } from 'react';

import { clientLabel, type LocationClient, type LocationRequest, whoseClient } from '../../../engine/fusedLocation.ts';
import type { LocationUsers } from '../api.ts';
import { eventWords, requestWords, shortStamp, spanWords } from '../locationWords.ts';
import { t } from './shared.tsx';

/** The app's own or a watch's, marked; another app's, not. */
function Whose({ client, request, appId }: { client: LocationClient; request?: LocationRequest; appId?: string }) {
  const owner = whoseClient(client, request, appId);

  return owner === 'other' ? null : <span className={`badge ${owner}`}>{t(`locationUsers.whose.${owner}`)}</span>;
}

/**
 * Who has been asking this device for its location, from Play services' own record.
 *
 * Written after 2026-10-14, when six minutes of GPS at 05:23 on a phone sitting still
 * turned out, three dumps later, to be the watch's request run on the phone. The GPS
 * spans come first because "when did GPS run, and for whom" is the question; the
 * request log is beneath them, limited to the app, watches, high accuracy and the
 * engine unless every app is asked for. No position is ever read (see
 * `engine/fusedLocation.ts`).
 */
export function LocationUsersSection({ found, appId }: { found: LocationUsers | null; appId?: string }) {
  const [everyApp, setEveryApp] = useState(false);

  const since = found?.since;
  const now = found?.now;
  const handedOver = found?.events.filter((event) => event.kind === 'delegated').length ?? 0;
  const listed = (found?.events ?? [])
    .filter((event) => everyApp || !event.client || whoseClient(event.client, event.request, appId) !== 'other' || event.request?.priority === 'high')
    .slice()
    .reverse();

  return (
    <section>
        <p className="muted small">{t('locationUsers.lead')}</p>

        {found && (
          <>
            <p className="muted small">
              {t('locationUsers.since', { since: since ? shortStamp(since) : '', now: now ? shortStamp(now) : '' })}
            </p>

            <p className="lead">{t('locationUsers.gpsTitle')}</p>
            {found.gps.length === 0 && <p className="muted small">{t('locationUsers.noGps')}</p>}
            {handedOver > 0 && <p className="muted small">{t('locationUsers.delegatedGps', { count: handedOver })}</p>}
            {found.gps
              .slice()
              .reverse()
              .map((span) => {
                const apps = [...new Set(span.clients.map(clientLabel))].join(', ');

                return (
                  <div key={`${span.from ?? ''}-${span.to ?? ''}`} className="exit">
                    <strong>{spanWords(t, span, since, now)}</strong>
                    <p className="muted small">{apps ? t('locationUsers.gpsFor', { apps }) : t('locationUsers.gpsForNobody')}</p>
                  </div>
                );
              })}

            <p className="lead">{t('locationUsers.nowTitle')}</p>
            {found.source && <p className="small">{t('locationUsers.engine', { request: requestWords(t, found.source) })}</p>}
            {found.active.filter((entry) => entry.request.priority !== 'passive').length === 0 && (
              <p className="muted small">{t('locationUsers.noneNow')}</p>
            )}
            {found.active
              .filter((entry) => entry.request.priority !== 'passive')
              .map((entry) => (
                <div key={entry.client.key} className="location-user">
                  <Whose client={entry.client} request={entry.request} appId={appId} />
                  <span className="mono small">{clientLabel(entry.client)}</span>
                  <span className="muted small">
                    {requestWords(t, entry.request, entry.client.packageName)}
                    {entry.inactive && ` (${t('locationUsers.inactive')})`}
                  </span>
                </div>
              ))}

            <p className="lead">{t('locationUsers.highTitle')}</p>
            {found.highAccuracy.length === 0 && <p className="muted small">{t('locationUsers.noHigh')}</p>}
            {found.highAccuracy
              .slice()
              .reverse()
              .map((span) => (
                <div key={`${span.client.key}-${span.from ?? ''}`} className="location-user">
                  <Whose client={span.client} appId={appId} />
                  <span className="mono small">{clientLabel(span.client)}</span>
                  <span className="muted small">{spanWords(t, span, since, now)}</span>
                </div>
              ))}

            {found.wearNodes.length > 0 && (
              <>
                <p className="lead">{t('locationUsers.watchesTitle')}</p>
                {found.wearNodes.map((node) => (
                  <div key={node.id} className="location-user">
                    <span className="small">{t('locationUsers.node', { name: node.name, id: node.id })}</span>
                    <span className="muted small">
                      {node.request
                        ? t('locationUsers.nodeAsking', { request: requestWords(t, node.request) })
                        : t('locationUsers.nodeIdle')}
                      {!node.nearby && ` (${t('locationUsers.notNearby')})`}
                    </span>
                  </div>
                ))}
              </>
            )}

            <div className="row">
              <p className="lead grow">{t('locationUsers.timelineTitle')}</p>
              <label className="small">
                <input type="checkbox" checked={everyApp} onChange={(event) => setEveryApp(event.target.checked)} />{' '}
                {t('locationUsers.everyApp')}
              </label>
            </div>
            {listed.length === 0 && <p className="muted small">{t('locationUsers.noEvents')}</p>}
            <div className="location-events">
              {listed.map((event, index) => (
                <div key={`${event.at}-${index}`} className={`location-event ${event.kind}`}>
                  <span className="mono small muted">{shortStamp(event.at)}</span>
                  {event.client && <Whose client={event.client} request={event.request} appId={appId} />}
                  {event.client && <span className="mono small">{clientLabel(event.client)}</span>}
                  <span className="small">{eventWords(t, event)}</span>
                </div>
              ))}
            </div>
          </>
        )}
    </section>
  );
}
