import { useCallback, useEffect, useState } from 'react';

import storesText from '../../../locales/en-US/stores.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { openModule } from '../../ui/navigate.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { ActionResult, StoreAction } from './actions.ts';
import type { MetricsAnswer, StoresAnswer, StoresProblem, StoresSnapshot } from './api.ts';
import { HealthPage } from './HealthPage.tsx';
import { named } from './ReleaseDialogs.tsx';
import { type Doing, ReleaseRow } from './ReleaseRow.tsx';
import './stores.css';

const t = createT(storesText);

type AppView = StoresSnapshot['apps'][number];
type Store = AppView['stores'][number];

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const time = (iso: string): string => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** The app's own page on the store's site, or its front page, saying what would make it the app's. */
function SiteLink({ store }: { readonly store: Store }) {
  const name = t(`sites.${store.store}`);

  return (
    <a href={store.site.url} target="_blank" rel="noreferrer" data-tip={store.site.exact ? t('site.exact', { site: name }) : t('site.front', { site: name })} {...(!store.site.exact ? { 'data-tip-hint': t(`site.${store.store}`) } : {})}>
      {name}
    </a>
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

function Card({ app, store, icon, ...doing }: { readonly app: AppView; readonly store: Store; readonly icon?: string } & Doing) {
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
              <ReleaseRow key={`${release.where}:${release.build ?? ''}:${index}`} app={app.app} store={store} release={release} {...doing} />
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
          {store.ok && store.submission && store.site.exact ? (
            <a href={`${store.site.url}/distribution/reviewsubmissions/details/${encodeURIComponent(store.submission.id)}`} target="_blank" rel="noreferrer">
              {t('rejection.read')}
            </a>
          ) : (
            <SiteLink store={store} />
          )}
        </div>
      ))}
    </>
  );
}

const Steps = Object.keys(storesText.steps) as (keyof typeof storesText.steps)[];

/** What an action did, a line for each step, and why it stopped when it did. */
function Outcome({ result, onClose }: { readonly result: ActionResult; readonly onClose: () => void }) {
  return (
    <section className={result.ok ? 'store-outcome' : 'store-outcome bad'} role="status">
      <div>
        <strong>{t(result.ok ? 'outcome.done' : result.steps.length > 0 ? 'outcome.partly' : 'outcome.nothing')}</strong>
        {result.steps.length > 0 && (
          <ul>
            {result.steps.map((each, index) => {
              const known = Steps.find((step) => step === each.step);

              return <li key={index}>{known ? t(`steps.${known}`, each.values) : each.step}</li>;
            })}
          </ul>
        )}
        {result.error && <p>{result.error}</p>}
      </div>
      <IconButton label={t('close')} path={Glyphs.close} onClick={onClose} />
    </section>
  );
}

type Refusal = { readonly ok: false; readonly problem: StoresProblem };

function Stores() {
  const [page, setPage] = useState<'releases' | 'health'>('releases');
  const [answer, setAnswer] = useState<StoresAnswer | null>(null);
  const [metrics, setMetrics] = useState<MetricsAnswer | null>(null);
  const [project, setProject] = useState<{ readonly name: string; readonly icon?: string }>({ name: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);

  // Opening the tab shows what was last read: asking may mean an identity check, so it waits for a press.
  const show = useCallback(() => {
    const failed = (error: unknown) => setProblem(message(error));

    window.fluxon.stores.view().then(setAnswer, failed);
    window.fluxon.stores.metrics().then(setMetrics, failed);
    window.fluxon.settings.project().then(
      (found) => found && setProject(found),
      () => undefined,
    );
  }, []);

  useEffect(show, [show]);
  useAppEvent('captures.changed', show);
  useAppEvent('project.changed', show);

  /** A call that may wait for an approval: its answer, or undefined once the problem is shown. */
  const asking = async <T extends { readonly ok: true }>(call: () => Promise<T | Refusal>): Promise<T | undefined> => {
    setBusy(true);
    setProblem(null);
    setResult(null);

    try {
      const next = await call();

      if (next.ok) {
        return next;
      }

      setProblem(t(next.problem));
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
    }

    return undefined;
  };

  const refresh = async () => {
    if (page === 'releases') {
      const next = await asking(() => window.fluxon.stores.refresh());

      if (next) {
        setAnswer(next);
      }
    } else {
      const next = await asking(() => window.fluxon.stores.refreshMetrics());

      if (next) {
        setMetrics(next);
      }
    }
  };

  const act = async (action: StoreAction): Promise<boolean> => {
    const next = await asking(() => window.fluxon.stores.act(action));

    if (next) {
      setAnswer({ ok: true, value: next.value });
      setResult(next.result);
    }

    return next?.result.ok ?? false;
  };

  const found = answer?.ok ? answer.value : null;
  const health = metrics?.ok ? metrics.value : null;
  const shown = page === 'releases' ? found : health;

  return (
    <div className="stores">
      <header className="stores-header">
        <h1>{t('heading', { project: project.name })}</h1>
        <div className="segmented" role="group" aria-label={t('pages.label')}>
          {(['releases', 'health'] as const).map((id) => (
            <button key={id} type="button" className={page === id ? 'active' : ''} aria-pressed={page === id} onClick={() => setPage(id)}>
              {t(`pages.${id}`)}
            </button>
          ))}
        </div>
        {shown?.at && <span className="muted small">{t('readAt', { at: time(shown.at) })}</span>}
        <span className="grow" />
        {shown?.at && <IconButton label={t('refresh')} hint={t('refreshHint')} path={Glyphs.refresh} spinning={busy} disabled={busy} showLabel onClick={() => void refresh()} />}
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
      {result && <Outcome result={result} onClose={() => setResult(null)} />}
      {answer && !answer.ok && <p className="problem">{t(answer.problem)}</p>}
      {shown && !shown.at && (
        <section className="stores-first">
          <h2>{t('first.title')}</h2>
          <p className="muted">{t(page === 'releases' ? 'first.text' : 'first.health')}</p>
          <IconButton label={t(page === 'releases' ? 'first.read' : 'first.readHealth')} path={Glyphs.refresh} tone="primary" spinning={busy} disabled={busy} showLabel onClick={() => void refresh()} />
        </section>
      )}
      {page === 'health' && health && <HealthPage metrics={health} busy={busy} onAct={act} />}
      {page === 'releases' && found && (
        <>
          <Rejections apps={found.apps} />
          {found.apps.map((app) => (
            <section key={app.app} className="stores-app">
              <h2>{app.app}</h2>
              <div className="stores-cards">
                {app.stores.map((store) => (
                  <Card key={store.store} app={app} store={store} icon={project.icon} busy={busy} onAct={act} onKept={setAnswer} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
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
