import { useCallback, useEffect, useState } from 'react';

import storesText from '../../../locales/en-US/stores.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { openModule } from '../../ui/navigate.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { StoresAnswer, StoresSnapshot } from './api.ts';
import type { ReleaseState, StoreRelease } from './model.ts';
import './stores.css';

const t = createT(storesText);

type AppView = StoresSnapshot['apps'][number];
type Store = AppView['stores'][number];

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
const time = (iso: string): string => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const named = (release: StoreRelease): string => [release.version, release.build && `(${release.build})`].filter(Boolean).join(' ');

/** A test track by the name Play Console gives it; another (a closed track people name) by its own. */
function stageWords({ stage, where }: StoreRelease): string {
  if (where === 'testFlight') {
    return t('where.testFlight');
  }

  if (stage !== 'testing') {
    return t(`stages.${stage}`);
  }

  const track = where.replace(/^[^:]+:/, '');

  return track === 'internal' || track === 'alpha' || track === 'beta' ? t(`where.${track}`) : track;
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

/** The app's own page on the store's site, or its front page, saying what would make it the app's. */
function SiteLink({ store }: { readonly store: Store }) {
  const name = t(`sites.${store.store}`);

  return (
    <a href={store.site.url} target="_blank" rel="noreferrer" data-tip={store.site.exact ? t('site.exact', { site: name }) : t('site.front', { site: name })} {...(!store.site.exact ? { 'data-tip-hint': t(`site.${store.store}`) } : {})}>
      {name}
    </a>
  );
}

function Release({ release }: { readonly release: StoreRelease }) {
  const sub = subWords(release);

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
      </div>
    </li>
  );
}

function Shot({ app, watch, store }: { readonly app: string; readonly watch: boolean; readonly store: Store }) {
  const { shot } = store;

  if (!shot) {
    return (
      <button type="button" className="store-shot empty" onClick={() => openModule({ id: 'devices' })}>
        {t('shot.none')}
      </button>
    );
  }

  return (
    <figure className={watch ? 'store-shot watch' : 'store-shot'} data-tip={t('shot.tip', { device: shot.deviceName ?? t(`stores.${store.store}`) })} data-tip-hint={t('shot.hint')}>
      <img src={shot.url} alt={t('shot.alt', { app })} />
      <figcaption className="muted small">{day(shot.at)}</figcaption>
    </figure>
  );
}

function Card({ app, store, icon }: { readonly app: AppView; readonly store: Store; readonly icon?: string }) {
  return (
    <section className="store-card" aria-label={`${app.app}, ${t(`stores.${store.store}`)}`}>
      <header>
        {icon && <img className="store-logo" src={icon} alt="" />}
        <h3 className={store.store}>{t(`stores.${store.store}`)}</h3>
        <code>{store.id}</code>
        <SiteLink store={store} />
      </header>
      {store.staleSince && <p className="store-stale small">{t('stale', { at: time(store.staleSince), detail: store.detail ?? '' })}</p>}
      <div className="store-body">
        <Shot app={app.app} watch={app.watch} store={store} />
        {!store.ok ? (
          <div className="store-problem">
            <p>{t(`problems.${store.problem}`, { detail: store.detail ?? '' })}</p>
            {(store.problem === 'noKey' || store.problem === 'keyNotFound') && <IconButton label={t('openKeys')} path={Glyphs.open} showLabel onClick={() => openModule({ id: 'settings', view: 'keys' })} />}
          </div>
        ) : store.releases.length > 0 ? (
          <ul>
            {store.releases.map((release, index) => (
              <Release key={`${release.where}:${release.build ?? ''}:${index}`} release={release} />
            ))}
          </ul>
        ) : (
          <p className="muted">{t('none')}</p>
        )}
      </div>
    </section>
  );
}

/** What needs somebody: a rejection, whose reasons only the store's site gives. */
function Rejections({ apps }: { readonly apps: StoresSnapshot['apps'] }) {
  const found = apps.flatMap((app) => app.stores.flatMap((store) => (store.ok ? store.releases.filter((release) => release.state === 'rejected').map((release) => ({ app, store, release })) : [])));

  return (
    <>
      {found.map(({ app, store, release }) => (
        <div key={`${app.app}:${store.store}:${release.where}:${release.build ?? ''}`} className="store-alert">
          <span>
            <strong>{t('rejected', { store: t(`stores.${store.store}`), app: app.app, version: named(release) })}</strong> {t('rejectedWhy')}
          </span>
          <SiteLink store={store} />
        </div>
      ))}
    </>
  );
}

function Stores() {
  const [answer, setAnswer] = useState<StoresAnswer | null>(null);
  const [project, setProject] = useState<{ readonly name: string; readonly icon?: string }>({ name: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Opening the tab shows what was last read: asking may mean an identity check, so it waits for a press.
  const show = useCallback(() => {
    window.fluxon.stores.view().then(setAnswer, (error: unknown) => setProblem(message(error)));
    window.fluxon.settings.project().then(
      (found) => found && setProject(found),
      () => undefined,
    );
  }, []);

  useEffect(show, [show]);
  useAppEvent('captures.changed', show);
  useAppEvent('project.changed', show);

  const refresh = async () => {
    setBusy(true);
    setProblem(null);

    try {
      const next = await window.fluxon.stores.refresh();

      if (next.ok) {
        setAnswer(next);
      } else {
        setProblem(t(next.problem));
      }
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  const found = answer?.ok ? answer.value : null;

  return (
    <div className="stores">
      <header className="stores-header">
        <h1>{t('heading', { project: project.name })}</h1>
        {found?.at && <span className="muted small">{t('readAt', { at: time(found.at) })}</span>}
        <span className="grow" />
        {found?.at && <IconButton label={t('refresh')} hint={t('refreshHint')} path={Glyphs.refresh} spinning={busy} disabled={busy} showLabel onClick={() => void refresh()} />}
      </header>
      {busy && (
        <p className="stores-waiting muted" role="status">
          {t('waiting')}
        </p>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {answer && !answer.ok && <p className="problem">{t(answer.problem)}</p>}
      {found && !found.at && (
        <section className="stores-first">
          <h2>{t('first.title')}</h2>
          <p className="muted">{t('first.text')}</p>
          <IconButton label={t('first.read')} path={Glyphs.refresh} tone="primary" spinning={busy} disabled={busy} showLabel onClick={() => void refresh()} />
        </section>
      )}
      {found && <Rejections apps={found.apps} />}
      {found?.apps.map((app) => (
        <section key={app.app} className="stores-app">
          <h2>{app.app}</h2>
          <div className="stores-cards">
            {app.stores.map((store) => (
              <Card key={store.store} app={app} store={store} icon={project.icon} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** A shopping bag: the stores. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 9h16l-1 11H5zM8 9V7a4 4 0 0 1 8 0v2" />
  </svg>
);

export const storesView: ModuleView = { title: t('title'), icon: Icon, View: Stores };
