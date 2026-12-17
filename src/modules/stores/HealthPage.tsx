import { useState } from 'react';

import storesText from '../../../locales/en-US/stores.json';
import { createT } from '../../shared/i18n.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { ReplyLimit, type StoreAction } from './actions.ts';
import type { MetricsSnapshot } from './api.ts';
import { type ListingMetrics, refused, type Review, type Tile, tiles } from './metrics.ts';

const t = createT(storesText);

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

type Act = (action: StoreAction) => Promise<boolean>;

function TileView({ tile }: { readonly tile: Tile }) {
  const label = t(`tiles.${tile.name}`);

  if ('value' in tile) {
    return (
      <div className="store-tile">
        <span className="muted small">{label}</span>
        <strong>{tile.value}</strong>
        <span className="muted small">{tile.sub ? t(`tileSub.${tile.sub.key}`, { count: tile.sub.count }) : ''}</span>
      </div>
    );
  }

  return (
    <div className="store-tile" {...(tile.detail ? { 'data-tip': label, 'data-tip-hint': tile.detail } : {})}>
      <span className="muted small">{label}</span>
      <strong className="muted">–</strong>
      <span className={tile.missing === 'notAllowed' || tile.missing === 'failed' ? 'store-caution small' : 'muted small'}>{t(`tileMissing.${tile.missing}`)}</span>
    </div>
  );
}

function ReviewView({ review, limit, busy, onReply }: { readonly review: Review; readonly limit: number; readonly busy: boolean; readonly onReply: (text: string) => void }) {
  const [text, setText] = useState<string | null>(null);

  return (
    <li className="store-review">
      <div className="store-release-head">
        <span role="img" aria-label={t('review.stars', { count: review.rating })}>
          {'★'.repeat(review.rating)}
          {'☆'.repeat(Math.max(0, 5 - review.rating))}
        </span>
        <span className="muted small">{[review.version, day(review.at)].filter(Boolean).join(' · ')}</span>
      </div>
      {review.title && <strong>{review.title}</strong>}
      {review.text && <p>{review.text}</p>}
      {review.reply && <p className="muted">{t('review.replied', { text: review.reply })}</p>}
      {text === null ? (
        <IconButton label={t(review.reply ? 'review.change' : 'review.reply')} path={Glyphs.send} disabled={busy} showLabel onClick={() => setText(review.reply ?? '')} />
      ) : (
        <div className="store-field">
          <textarea className="field" rows={3} maxLength={limit} value={text} aria-label={t('review.reply')} autoFocus onChange={(event) => setText(event.target.value)} />
          <div className="store-actions">
            <IconButton label={t('review.send')} path={Glyphs.send} tone="primary" disabled={busy || text.trim() === ''} showLabel onClick={() => onReply(text.trim())} />
            <IconButton label={t('close')} path={Glyphs.close} onClick={() => setText(null)} />
          </div>
        </div>
      )}
    </li>
  );
}

function Listing({ listing, busy, onAct }: { readonly listing: ListingMetrics; readonly busy: boolean; readonly onAct: Act }) {
  const { store, parts } = listing;
  const app = listing.apps[0] ?? '';
  const name = t(`stores.${store}`);
  const shown = tiles(listing);
  const issues = parts?.issues && !refused(parts.issues) ? parts.issues.issues : [];
  const reviews = parts?.reviews && !refused(parts.reviews) ? parts.reviews.reviews : [];
  const off = shown.some((tile) => 'missing' in tile && tile.missing === 'analytics');

  const turnOn = async () => {
    if (await askConfirm(t('analytics.confirm', { app }), { danger: false })) {
      await onAct({ app, store: 'appStore', kind: 'analytics' });
    }
  };

  const reply = async (review: string, text: string) => {
    if (await askConfirm(t('review.confirm', { store: name, text }), { danger: false })) {
      await onAct({ app, store, kind: 'reply', review, text });
    }
  };

  return (
    <section className="store-card" aria-label={`${listing.apps.join(', ')}, ${name}`}>
      <header>
        <h3 className={store}>{name}</h3>
        <code>{listing.id}</code>
      </header>
      {listing.problem ? (
        <p>{t(`problems.${listing.problem}`, { detail: listing.detail ?? '' })}</p>
      ) : (
        <>
          <div className="store-tiles">
            {shown.map((tile) => (
              <TileView key={tile.name} tile={tile} />
            ))}
          </div>
          {off && (
            <div className="store-ask">
              <span className="muted">{t('analytics.text')}</span>
              <IconButton label={t('analytics.on')} path={Glyphs.check} disabled={busy} showLabel onClick={() => void turnOn()} />
            </div>
          )}
          {issues.length > 0 && (
            <>
              <h4>{t('issues.title')}</h4>
              <ul className="store-issues">
                {issues.map((issue, index) => (
                  <li key={issue.url ?? index}>
                    <span>
                      <strong>{issue.cause || issue.type}</strong> <span className="muted">{issue.location}</span>
                    </span>
                    <span className="muted small">{t('issues.count', { reports: issue.reports ?? 0, users: issue.users ?? 0 })}</span>
                    {issue.url?.startsWith('https://play.google.com/') && (
                      <a href={issue.url} target="_blank" rel="noreferrer">
                        {t('issues.open')}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4>{t('review.title')}</h4>
          {reviews.length === 0 ? (
            <p className="muted small">{parts?.reviews && refused(parts.reviews) ? parts.reviews.error : t(`review.none.${store}`)}</p>
          ) : (
            <ul className="store-reviews">
              {reviews.map((review) => (
                <ReviewView key={review.id} review={review} limit={ReplyLimit[store]} busy={busy} onReply={(text) => void reply(review.id, text)} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** How the apps are doing: figures, the commonest crashes, and what people wrote. */
export function HealthPage({ metrics, busy, onAct }: { readonly metrics: MetricsSnapshot; readonly busy: boolean; readonly onAct: Act }) {
  return (
    <>
      {metrics.listings.map((listing) => (
        <section key={`${listing.store}:${listing.id}`} className="stores-app">
          <h2>{listing.apps.join(', ')}</h2>
          <Listing listing={listing} busy={busy} onAct={onAct} />
        </section>
      ))}
    </>
  );
}
