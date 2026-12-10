/**
 * The captures library (2026-12-10, engine/captures.ts): every screenshot, recording and
 * walkthrough, by hand on Devices or by a test run, grouped by day, with the chosen one shown
 * beside the list. Tests shows it as a view; Devices opens it from its recent-captures strip.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import capturesText from '../../locales/en-US/captures.json';
import type { CaptureItem, RunRecording } from '../modules/tests/api.ts';
import { useAppEvent } from './useAppEvent.ts';
import { createT } from '../shared/i18n.ts';
import { askConfirm } from './Confirm.tsx';
import { Glyphs } from './glyphs.ts';
import { IconButton } from './IconButton.tsx';
import { message } from './module.ts';
import { RecordingPlayer } from './RecordingPlayer.tsx';
import { reportSteps } from './reportSteps.ts';
import './captures.css';

const t = createT(capturesText);

/** The library's own `KeepDays` (engine/captures.ts), said in its words. */
const KeepDays = 14;

const Kinds = ['video', 'screenshot', 'walkthrough', 'folder'] as const;

const megabytes = (bytes: number) => (bytes >= 1024 * 1024 * 1024 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`);

function dayOf(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);

  if (date.toDateString() === today.toDateString()) {
    return t('library.today');
  }

  if (date.toDateString() === yesterday.toDateString()) {
    return t('library.yesterday');
  }

  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export function CapturesLibrary({ refreshKey = 0 }: { readonly refreshKey?: number }) {
  const [items, setItems] = useState<readonly CaptureItem[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<ReadonlySet<string>>(new Set(Kinds));
  const [source, setSource] = useState<'all' | 'test' | 'hand'>('all');
  const [keptOnly, setKeptOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    window.fluxon.tests.captures().then(
      (found) => {
        setItems(found);
        setError(null);
      },
      (failed: unknown) => setError(message(failed)),
    );
  }, []);

  useEffect(load, [load, refreshKey]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && job.run?.kind === 'test' && load());

  const words = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (item) =>
          kinds.has(item.kind) &&
          (source === 'all' || item.source === source) &&
          (!keptOnly || item.kept) &&
          (!words || [item.name, item.deviceName ?? ''].some((text) => text.toLowerCase().includes(words))),
      ),
    [items, kinds, source, keptOnly, words],
  );
  const days = useMemo(() => {
    const grouped = new Map<string, CaptureItem[]>();

    for (const item of shown) {
      const day = dayOf(item.at);

      grouped.set(day, [...(grouped.get(day) ?? []), item]);
    }

    return [...grouped.entries()];
  }, [shown]);
  const selected = (items ?? []).find((item) => item.id === chosen) ?? null;
  const total = (items ?? []).reduce((sum, item) => sum + item.size, 0);

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      setError(null);
      load();
    } catch (failed) {
      setError(message(failed));
    }
  };

  const remove = (item: CaptureItem) =>
    void act(async () => {
      if (await askConfirm(t('library.deleteConfirm', { name: item.name }), { danger: true })) {
        await window.fluxon.tests.deleteCapture(item.id);
        setChosen(null);
      }
    });

  return (
    <div className="captures">
      <aside className="captures-filters">
        <div>
          <h3>{t('library.title')}</h3>
          <p className="muted small">{t('library.intro')}</p>
          {items ? <p className="small">{t('library.count', { count: items.length, size: megabytes(total) })}</p> : null}
        </div>
        <label className="captures-field">
          <span className="player-label">{t('library.find')}</span>
          <input className="field" type="search" placeholder={t('library.findPlaceholder')} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <fieldset>
          <legend className="player-label">{t('library.kind')}</legend>
          {Kinds.map((kind) => (
            <label key={kind} className="player-check small">
              <input
                type="checkbox"
                checked={kinds.has(kind)}
                onChange={(event) => {
                  const next = new Set(kinds);

                  if (event.target.checked) {
                    next.add(kind);
                  } else {
                    next.delete(kind);
                  }

                  setKinds(next);
                }}
              />
              {t(`library.kinds.${kind}`)}
              <span className="muted">{(items ?? []).filter((item) => item.kind === kind).length}</span>
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend className="player-label">{t('library.from')}</legend>
          <div className="segmented" role="radiogroup" aria-label={t('library.from')}>
            {(['all', 'test', 'hand'] as const).map((each) => (
              <button key={each} type="button" role="radio" aria-checked={source === each} className={source === each ? 'active' : undefined} onClick={() => setSource(each)}>
                {t(`library.sources.${each}`)}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="player-check small">
          <input type="checkbox" checked={keptOnly} onChange={(event) => setKeptOnly(event.target.checked)} />
          {t('library.keptOnly')}
        </label>
        <p className="muted small">{t('library.where', { days: KeepDays })}</p>
      </aside>

      <div className="captures-list">
        {error ? <p className="problem small">{error}</p> : null}
        {items === null ? null : items.length === 0 ? (
          <p className="muted small">{t('library.empty')}</p>
        ) : shown.length === 0 ? (
          <p className="muted small">{t('library.noMatch')}</p>
        ) : (
          days.map(([day, list]) => (
            <section key={day}>
              <h4 className="player-label">{day}</h4>
              <ul className="captures-grid">
                {list.map((item) => (
                  <li key={item.id}>
                    <button type="button" className={item.id === chosen ? 'capture-card chosen' : 'capture-card'} onClick={() => setChosen(item.id)}>
                      <span className={`capture-thumb kind-${item.kind}`}>
                        {item.url ? <img src={item.url} alt="" /> : <CaptureGlyph kind={item.kind} />}
                      </span>
                      <span className="capture-name">{item.name}</span>
                      <span className="muted small">
                        {[item.deviceName, time(item.at), megabytes(item.size)].filter(Boolean).join(' · ')}
                      </span>
                      <span className="capture-tags">
                        <span className={`chip source-${item.source}`}>{t(`library.tags.${item.source}`)}</span>
                        {item.kept ? <span className="chip">{t('library.tags.kept')}</span> : null}
                        {item.kind === 'folder' ? <span className="chip warn">{t('library.tags.holdsPositions')}</span> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      {selected ? (
        <CaptureDetail key={selected.id} item={selected} onClose={() => setChosen(null)} act={act} remove={remove} />
      ) : (
        <p className="muted small captures-none">{t('library.choose')}</p>
      )}
    </div>
  );
}

function CaptureGlyph({ kind }: { readonly kind: CaptureItem['kind'] }) {
  const path = kind === 'video' ? Glyphs.record : kind === 'walkthrough' ? Glyphs.lines : kind === 'folder' ? Glyphs.folder : Glyphs.camera;

  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function CaptureDetail({
  item,
  onClose,
  act,
  remove,
}: {
  readonly item: CaptureItem;
  readonly onClose: () => void;
  readonly act: (work: () => Promise<unknown>) => Promise<void>;
  readonly remove: (item: CaptureItem) => void;
}) {
  const [media, setMedia] = useState<RunRecording | null | undefined>(undefined);
  const [runSteps, setRunSteps] = useState<ReturnType<typeof reportSteps>>([]);
  const [name, setName] = useState(item.name);

  // A test run's recording carries its report's steps, on the same clock as the video.
  useEffect(() => {
    if (!item.run) {
      return;
    }

    let current = true;

    window.fluxon.tests.report(item.run).then(
      (found) => current && found && setRunSteps(reportSteps(found)),
      () => undefined,
    );

    return () => {
      current = false;
    };
  }, [item.run]);

  useEffect(() => {
    if (item.kind !== 'video') {
      return;
    }

    let current = true;

    window.fluxon.tests.captureMedia(item.id).then(
      (found) => current && setMedia(found),
      () => current && setMedia(null),
    );

    return () => {
      current = false;
    };
  }, [item.id, item.kind]);

  const steps = item.run ? runSteps : (item.steps ?? []).map((step) => ({ at: step.ms, label: step.label, ...(step.status ? { status: step.status } : {}) }));

  return (
    <section className="capture-detail" aria-label={item.name}>
      <div className="capture-detail-head">
        <IconButton label={t('library.close')} path={Glyphs.back} onClick={onClose} />
        <input
          className="field capture-rename"
          aria-label={t('library.name')}
          value={name}
          disabled={item.source === 'test'}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => name.trim() && name !== item.name && void act(() => window.fluxon.tests.updateCapture(item.id, { name }))}
        />
        <span className="spacer" />
        <IconButton
          label={item.kept ? t('library.unkeep') : t('library.keep')}
          path={Glyphs.pushpin}
          pressed={item.kept === true}
          onClick={() => void act(() => window.fluxon.tests.updateCapture(item.id, { kept: !item.kept }))}
        />
        <IconButton label={t('library.reveal')} path={Glyphs.folder} onClick={() => void act(() => window.fluxon.tests.revealCapture(item.id))} />
        <IconButton tone="danger" label={t('library.delete')} path={Glyphs.trash} onClick={() => remove(item)} />
      </div>
      <p className="muted small">
        {[item.deviceName, new Date(item.at).toLocaleString('en-US'), item.steps && item.source === 'hand' && item.steps.length > 0 ? t('library.steps', { count: item.steps.length }) : undefined]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {item.kind === 'screenshot' && item.url ? (
        <img className="capture-picture" src={item.url} alt={item.name} />
      ) : item.kind === 'video' ? (
        media === undefined ? null : media === null ? (
          <p className="muted small">{t('player.noVideo')}</p>
        ) : (
          <RecordingPlayer
            parts={media.parts}
            steps={steps}
            name={item.name}
            onSaveFrame={(png, label) => window.fluxon.tests.saveFrame(png, label, item.deviceName)}
            onSaveWalkthrough={(bytes, extension, label) => window.fluxon.tests.saveWalkthrough(bytes, extension, label, item.deviceName)}
            onReveal={(file) => void window.fluxon.tests.revealCapture(file)}
          />
        )
      ) : (
        <IconButton showLabel tone="primary" label={t('library.reveal')} path={Glyphs.folder} onClick={() => void act(() => window.fluxon.tests.revealCapture(item.id))} />
      )}
    </section>
  );
}
