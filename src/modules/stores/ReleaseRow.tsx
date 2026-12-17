import { useState } from 'react';

import storesText from '../../../locales/en-US/stores.json';
import { createT } from '../../shared/i18n.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { type Offer, offers, type StoreAction } from './actions.ts';
import type { StoresAnswer, StoresSnapshot } from './api.ts';
import type { ReleaseState, StoreRelease } from './model.ts';
import { named, PromoteDialog, RaiseDialog, SubmitDialog, trackWords } from './ReleaseDialogs.tsx';

const t = createT(storesText);

type Store = StoresSnapshot['apps'][number]['stores'][number];

/** What a row can ask for: one confirmed change, or a rejection's message kept. */
export interface Doing {
  readonly busy: boolean;
  readonly onAct: (action: StoreAction) => Promise<boolean>;
  readonly onKept: (answer: StoresAnswer) => void;
}

const Tones: Partial<Record<ReleaseState, 'ok' | 'warn' | 'bad' | 'info'>> = {
  released: 'ok',
  rollingOut: 'ok',
  approved: 'ok',
  paused: 'warn',
  draft: 'warn',
  notSent: 'warn',
  queued: 'warn',
  waiting: 'warn',
  inReview: 'warn',
  processing: 'warn',
  rejected: 'bad',
  failed: 'bad',
  removed: 'bad',
  testing: 'info',
};

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function stageWords({ stage, where }: StoreRelease): string {
  if (where === 'testFlight') {
    return t('where.testFlight');
  }

  return stage === 'testing' ? trackWords(where) : t(`stages.${stage}`);
}

function subWords(release: StoreRelease): string {
  if (release.day !== undefined && release.percent !== undefined) {
    return t('sub.phased', { day: release.day, percent: release.percent });
  }

  if (release.percent !== undefined) {
    return t('sub.percent', { percent: release.percent });
  }

  if (release.where === 'testFlight') {
    return release.uploaded && release.expires ? t('sub.build', { uploaded: day(release.uploaded), expires: day(release.expires) }) : '';
  }

  return release.where === 'appStore' ? '' : t('sub.track', { track: release.where });
}

const Kinds = ['appStoreVersion', 'inAppPurchaseVersion', 'subscriptionVersion', 'appEvent', 'appCustomProductPageVersion'] as const;

/** A rejection: what was refused, and the store's message, which only its site has, so it is pasted once and kept with its build. */
function Rejection({ app, store, release, onKept }: { readonly app: string; readonly store: Store; readonly release: StoreRelease; readonly onKept: Doing['onKept'] }) {
  const build = release.build ?? release.version ?? '';
  const kept = store.messages?.[build];
  const submission = store.ok ? store.submission : undefined;
  const items = submission?.items.filter((item) => item.state === 'REJECTED') ?? [];
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const keep = async (value: string) => {
    try {
      onKept(await window.fluxon.stores.keepMessage(app, store.store, build, value));
      setText(null);
      setProblem(null);
    } catch (error) {
      setProblem(message(error));
    }
  };

  return (
    <div className="store-rejection">
      {submission?.submitted && <span className="muted">{t('rejection.submitted', { day: day(submission.submitted) })}</span>}
      {items.length > 0 && <span>{t('rejection.items', { items: items.map((item) => t(`kinds.${Kinds.find((each) => each === item.kind) ?? 'other'}`)).join(', ') })}</span>}
      {release.listingOnly && <span>{t('rejection.listingOnly')}</span>}
      {text === null ? (
        <>
          {kept && <pre>{kept}</pre>}
          <IconButton label={t(kept ? 'rejection.edit' : 'rejection.add')} hint={t('rejection.hint')} path={Glyphs.lines} showLabel onClick={() => setText(kept ?? '')} />
        </>
      ) : (
        <div className="store-field">
          <textarea className="field" rows={6} maxLength={20_000} value={text} aria-label={t('rejection.add')} autoFocus onChange={(event) => setText(event.target.value)} />
          <div className="store-actions">
            <IconButton label={t('rejection.keep')} path={Glyphs.save} tone="primary" showLabel onClick={() => void keep(text)} />
            <IconButton label={t('close')} path={Glyphs.close} onClick={() => setText(null)} />
          </div>
        </div>
      )}
      {problem && <span className="store-caution small">{problem}</span>}
    </div>
  );
}

const OfferGlyphs: Readonly<Record<Offer, string>> = {
  promote: Glyphs.upload,
  submit: Glyphs.upload,
  raise: Glyphs.upload,
  pause: Glyphs.stop,
  resume: Glyphs.run,
  finish: Glyphs.check,
  cancel: Glyphs.close,
  release: Glyphs.send,
};

type Direct = Exclude<Offer, 'promote' | 'raise' | 'submit'>;

/** An offer with nothing to fill in, as the action it is. */
function directAction(app: string, store: Store, release: StoreRelease, offer: Direct): StoreAction | undefined {
  if (store.store === 'play') {
    const change = ({ pause: 'halt', resume: 'resume', finish: 'complete' } as const)[offer as 'pause' | 'resume' | 'finish'];

    return change && { app, store: 'play', kind: 'rollout', track: release.where, code: Number(release.build), change };
  }

  if (offer === 'cancel') {
    return store.ok && store.submission ? { app, store: 'appStore', kind: 'cancel', submission: store.submission.id } : undefined;
  }

  const version = release.versionId ?? '';

  return offer === 'release'
    ? { app, store: 'appStore', kind: 'release', version }
    : { app, store: 'appStore', kind: 'phased', version, state: offer === 'pause' ? 'PAUSED' : offer === 'resume' ? 'ACTIVE' : 'COMPLETE' };
}

export function ReleaseRow({ app, store, release, busy, onAct, onKept }: { readonly app: string; readonly store: Store; readonly release: StoreRelease } & Doing) {
  const [dialog, setDialog] = useState<'promote' | 'raise' | 'submit' | null>(null);
  const sub = subWords(release);
  // An answer from an earlier read is not something to act on.
  const can = store.staleSince ? [] : offers(store, release);

  const press = async (offer: Offer) => {
    if (offer === 'promote' || offer === 'raise' || offer === 'submit') {
      setDialog(offer);

      return;
    }

    const action = directAction(app, store, release, offer);

    if (action && (await askConfirm(t(`confirm.${offer}`, { app, version: named(release), store: t(`stores.${store.store}`) }), { danger: offer === 'cancel' }))) {
      await onAct(action);
    }
  };

  const dialogProps = {
    app,
    release,
    onClose: () => setDialog(null),
    onAct: (action: StoreAction) => {
      setDialog(null);
      void onAct(action);
    },
  };

  return (
    <li className="store-release">
      <span className="muted">{stageWords(release)}</span>
      <div>
        <div className="store-release-head">
          <strong>{named(release)}</strong>
          <span className={`store-state ${Tones[release.state] ?? ''}`}>{release.state === 'other' && release.raw ? release.raw : t(`states.${release.state}`)}</span>
        </div>
        {sub && <span className="muted">{sub}</span>}
        {release.percent !== undefined && (
          <div className="store-share" role="img" aria-label={t('sub.percent', { percent: release.percent })}>
            <div style={{ width: `${release.percent}%` }} />
          </div>
        )}
        {release.state === 'rejected' && <Rejection app={app} store={store} release={release} onKept={onKept} />}
        {can.length > 0 && (
          <div className="store-actions">
            {can.map((offer) => (
              <IconButton key={offer} label={t(`offers.${offer}`)} path={OfferGlyphs[offer]} disabled={busy} showLabel {...(offer === 'cancel' ? { tone: 'danger' as const } : {})} onClick={() => void press(offer)} />
            ))}
          </div>
        )}
      </div>
      {dialog === 'promote' && <PromoteDialog {...dialogProps} store={store} />}
      {dialog === 'raise' && <RaiseDialog {...dialogProps} />}
      {dialog === 'submit' && <SubmitDialog {...dialogProps} store={store} />}
    </li>
  );
}
