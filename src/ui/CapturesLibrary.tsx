/**
 * The captures library (2026-12-10, engine/captures.ts): every screenshot, recording,
 * walkthrough and Diagnostics capture, by hand on Devices or by a test run, in one list both
 * tabs open. Filters down the left, the captures by day in the middle, the chosen one on the
 * right; a recording opens in the player (RecordingPlayer.tsx) in the library's place.
 *
 * Nothing here holds a path: every call names a capture by its id, and main finds the file
 * inside Fluxon's own folders.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import capturesText from '../../locales/en-US/captures.json';
import type { CaptureItem, RunRecording } from '../modules/tests/api.ts';
import { createT } from '../shared/i18n.ts';
import { isOlder } from '../modules/builds/api.ts';
import { AgeMenu } from './AgeMenu.tsx';
import { askConfirm } from './Confirm.tsx';
import { Glyphs } from './glyphs.ts';
import { IconButton } from './IconButton.tsx';
import { message } from './module.ts';
import { RecordingPlayer, type PlayerPart, type PlayerShot, type PlayerSibling, type PlayerStep } from './RecordingPlayer.tsx';
import { reportSteps, runShots } from './reportSteps.ts';
import { type MenuItem, useContextMenu } from './ContextMenu.tsx';
import { useAppEvent } from './useAppEvent.ts';
import { clock, groupByDay, type Day } from './walkthrough.ts';
import './captures.css';

const t = createT(capturesText);

/** The library's own `KeepDays` (engine/captures.ts), said in its words. */
const KeepDays = 14;

const Kinds = ['video', 'screenshot', 'walkthrough', 'folder'] as const;
const Sources = ['test', 'hand'] as const;

/** Two test recordings this close together, of the same flow on different devices, are one run batch. */
const BatchMs = 5 * 60_000;

const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function dayHeading(day: Day): string {
  if (day.kind === 'today') {
    return t('library.today');
  }

  if (day.kind === 'yesterday' || !('date' in day)) {
    return t('library.yesterday');
  }

  const [year, month, date] = day.date.split('-').map(Number);

  return new Date(year ?? 0, (month ?? 1) - 1, date ?? 1).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

/** A capture's tag line, and the tone it's coloured in. */
function tagOf(item: CaptureItem): { text: string; tone: string } {
  const kept = item.kept ? ` · ${t('library.tags.kept')}` : '';

  if (item.kind === 'folder') {
    return { text: t('library.tags.holdsPositions'), tone: 'warn' };
  }

  if (item.source === 'test') {
    const result = item.result ?? 'passed';

    return { text: `${t('library.tags.test')} · ${t(`library.tags.${result}`)}${kept}`, tone: result === 'failed' ? 'danger' : result === 'flaky' ? 'warn' : 'ok' };
  }

  if (item.kind === 'walkthrough') {
    return { text: `${t('library.tags.walkthrough')}${kept}`, tone: item.kept ? 'primary' : 'muted' };
  }

  const steps = item.steps?.length ?? 0;

  return { text: `${t('library.tags.hand')}${item.kind === 'video' && steps > 0 ? ` · ${t('library.tags.steps', { count: steps })}` : ''}${kept}`, tone: item.kept ? 'primary' : 'muted' };
}

/** A hand recording's steps as the player takes them: its parts start at 0, so its steps are their own ms. */
const handSteps = (item: CaptureItem): PlayerStep[] =>
  (item.steps ?? []).map((step) => ({ at: step.ms, label: step.label, ...(step.status ? { status: step.status } : {}), ...(step.x !== undefined && step.y !== undefined ? { x: step.x, y: step.y } : {}) }));

/**
 * A capture's right-click menu (2026-12-11), here and on Devices' strip: open it, show its file
 * in the folder, or delete it after a confirm naming it (by `deleteCapture`'s own rule: only a
 * file inside the captures folders, never a test run's other files).
 */
export function captureMenu(item: CaptureItem, handlers: { onOpen?: () => void; onDeleted: () => void; onError: (error: string) => void }): MenuItem[] {
  const guarded = (work: () => Promise<unknown>) => () => void work().catch((failed: unknown) => handlers.onError(message(failed)));

  return [
    ...(handlers.onOpen ? [{ label: t('menu.open'), onSelect: handlers.onOpen }] : []),
    { label: t('library.reveal'), onSelect: guarded(() => window.fluxon.tests.revealCapture(item.id)) },
    {
      label: t('menu.delete'),
      danger: true,
      onSelect: guarded(async () => {
        if (await askConfirm(t('library.deleteConfirm', { name: item.name }), { danger: true })) {
          await window.fluxon.tests.deleteCapture(item.id);
          handlers.onDeleted();
        }
      }),
    },
  ];
}

/** The player's makings for a capture: its parts, steps and named screenshots, and what its run's app saves them to. */
interface Opened {
  readonly item: CaptureItem;
  readonly parts: readonly PlayerPart[];
  readonly steps: readonly PlayerStep[];
  readonly shots?: readonly PlayerShot[];
  readonly shotsFolder?: string;
}

async function openingOf(item: CaptureItem): Promise<Opened | null> {
  const media: RunRecording | null = await window.fluxon.tests.captureMedia(item.id);

  if (!media) {
    return null;
  }

  if (!item.run) {
    return { item, parts: media.parts, steps: handSteps(item) };
  }

  const [report, runs, suites] = await Promise.all([window.fluxon.tests.report(item.run), window.fluxon.tests.history().catch(() => []), window.fluxon.tests.suites().catch(() => [])]);
  const run = runs.find((each) => each.id === item.run);
  const flaky = run?.cases.filter((each) => each.flaky).map((each) => each.name) ?? [];
  const folder = suites.find((each) => each.app === run?.app)?.screenshots;

  return {
    item,
    parts: media.parts,
    steps: report ? reportSteps(report, flaky) : [],
    ...(report ? { shots: await runShots(item.run, report) } : {}),
    ...(folder !== undefined ? { shotsFolder: folder } : {}),
  };
}

export function CapturesLibrary({
  refreshKey = 0,
  device,
  onBack,
  backLabel,
}: {
  readonly refreshKey?: number;

  /** A device's name: the library opens showing that device's captures only. */
  readonly device?: string;
  readonly onBack?: () => void;
  readonly backLabel?: string;
}) {
  const [items, setItems] = useState<readonly CaptureItem[] | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<ReadonlySet<string>>(new Set(Kinds));
  const [sources, setSources] = useState<ReadonlySet<string>>(new Set(Sources));
  const [hiddenDevices, setHiddenDevices] = useState<ReadonlySet<string>>(new Set());
  const [keptOnly, setKeptOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [player, setPlayer] = useState<Opened | null>(null);

  // Deleting several (2026-12-11): ticked ones, or every one older than an age that nobody kept.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const load = useCallback(() => {
    window.fluxon.tests.captures().then(
      (found) => {
        setItems(found);
        setError(null);
      },
      (failed: unknown) => setError(message(failed)),
    );
    window.fluxon.tests.capturesProject().then(setProject, () => undefined);
  }, []);

  useEffect(load, [load, refreshKey]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && job.run?.kind === 'test' && load());
  // Added, renamed or deleted anywhere: this library, Devices' strip, another tab.
  useAppEvent('captures.changed', () => load());
  const menu = useContextMenu();

  const devices = useMemo(() => [...new Set((items ?? []).flatMap((item) => (item.deviceName ? [item.deviceName] : [])))].sort(), [items]);

  // Opened for one device: every other device starts unticked.
  useEffect(() => {
    if (device) {
      setHiddenDevices(new Set(devices.filter((each) => each !== device)));
    }
  }, [device, devices]);

  const words = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (item) =>
          kinds.has(item.kind) &&
          sources.has(item.source) &&
          (!item.deviceName || !hiddenDevices.has(item.deviceName)) &&
          (!keptOnly || item.kept) &&
          (!words || [item.name, item.deviceName ?? '', item.run ?? ''].some((text) => text.toLowerCase().includes(words))),
      ),
    [items, kinds, sources, hiddenDevices, keptOnly, words],
  );
  const days = useMemo(() => groupByDay(shown), [shown]);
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

  const tickedShown = shown.filter((item) => ticked.has(item.id));
  const olderOf = (age: Parameters<typeof isOlder>[1]) => (items ?? []).filter((item) => !item.kept && isOlder(item.at, age, Date.now()));

  const removeMany = async (chosen: readonly CaptureItem[], question: string) => {
    if (chosen.length === 0 || !(await askConfirm(question, { danger: true }))) {
      return;
    }

    setDeleting(true);

    try {
      const done = await window.fluxon.tests.deleteCaptures(chosen.map((item) => item.id));

      setTicked(new Set());
      setChosen(null);
      setSaid(done.failed.length > 0 ? t('library.deleteMany.partly', { count: done.deleted, failed: done.failed.length }) : t('library.deleteMany.done', { count: done.deleted }));
      setError(null);
      load();
    } catch (failed) {
      setError(message(failed));
    } finally {
      setDeleting(false);
    }
  };

  const open = (item: CaptureItem) =>
    void act(async () => {
      const opened = await openingOf(item);

      if (!opened) {
        throw new Error(t('player.noVideo'));
      }

      setPlayer(opened);
    });

  if (player) {
    return <LibraryPlayer opened={player} items={items ?? []} onBack={() => setPlayer(null)} onOpen={setPlayer} act={act} />;
  }

  const toggle = (set: ReadonlySet<string>, value: string, on: boolean) => {
    const next = new Set(set);

    if (on) {
      next.add(value);
    } else {
      next.delete(value);
    }

    return next;
  };

  return (
    <div className="captures-page">
      {menu.menu}
      <header className="captures-head">
        {onBack ? (
          <button type="button" className="link small" onClick={onBack}>
            ← {backLabel ?? t('library.back')}
          </button>
        ) : null}
        <h2>{t('library.title')}</h2>
        {items ? <span className="muted small">{[project, t('library.count', { count: items.length }), t('library.onThisPc', { size: size(total) })].filter(Boolean).join(' · ')}</span> : null}
        <span className="spacer" />
        {tickedShown.length > 0 ? (
          <>
            <button type="button" className="link small" onClick={() => setTicked(new Set())}>
              {t('library.deleteMany.untick')}
            </button>
            <IconButton
              showLabel
              tone="danger"
              label={t('library.deleteMany.button', { count: tickedShown.length })}
              hint={t('library.deleteMany.hint')}
              path={Glyphs.trash}
              spinning={deleting}
              disabled={deleting}
              onClick={() => void removeMany(tickedShown, t('library.deleteMany.ask', { count: tickedShown.length }))}
            />
          </>
        ) : null}
        <AgeMenu
          label={t('library.clear.button')}
          hint={t('library.clear.hint')}
          ageLabel={(age) => t(`library.clear.ages.${age}`)}
          countOf={(age) => olderOf(age).length}
          countWords={(count) => t('library.count', { count })}
          busy={deleting}
          disabled={(items ?? []).length === 0}
          onPick={(age) => void removeMany(olderOf(age), t('library.clear.ask', { count: olderOf(age).length, age: t(`library.clear.ages.${age}`).toLowerCase() }))}
        />
        <label className="captures-find small">
          {t('library.find')}
          <input className="field" type="search" placeholder={t('library.findPlaceholder')} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </header>

      <div className="captures">
        <aside className="captures-filters" aria-label={t('library.filters')}>
          <fieldset>
            <legend className="player-label">{t('library.kind')}</legend>
            {Kinds.map((kind) => (
              <label key={kind} className="captures-check">
                <input type="checkbox" checked={kinds.has(kind)} onChange={(event) => setKinds(toggle(kinds, kind, event.target.checked))} />
                {t(`library.kinds.${kind}`)}
                <span className="muted small">{(items ?? []).filter((item) => item.kind === kind).length}</span>
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend className="player-label">{t('library.from')}</legend>
            {Sources.map((source) => (
              <label key={source} className="captures-check">
                <input type="checkbox" checked={sources.has(source)} onChange={(event) => setSources(toggle(sources, source, event.target.checked))} />
                {t(`library.sources.${source}`)}
              </label>
            ))}
          </fieldset>
          {devices.length > 0 ? (
            <fieldset>
              <legend className="player-label">{t('library.device')}</legend>
              {devices.map((name) => (
                <label key={name} className="captures-check">
                  <input type="checkbox" checked={!hiddenDevices.has(name)} onChange={(event) => setHiddenDevices(toggle(hiddenDevices, name, !event.target.checked))} />
                  {name}
                </label>
              ))}
            </fieldset>
          ) : null}
          <label className="captures-check">
            <input type="checkbox" checked={keptOnly} onChange={(event) => setKeptOnly(event.target.checked)} />
            {t('library.keptOnly')}
          </label>
          <p className="muted small captures-where">{t('library.where', { days: KeepDays })}</p>
        </aside>

        <div className="captures-list">
          {error ? <p className="problem small">{error}</p> : null}
          {said ? <p className="muted small">{said}</p> : null}
          {items === null ? null : items.length === 0 ? (
            <p className="muted small">{t('library.empty')}</p>
          ) : shown.length === 0 ? (
            <p className="muted small">{t('library.noMatch')}</p>
          ) : (
            days.map((group) => (
              <section key={group.key} className="captures-day">
                <h3>{dayHeading(group.day)}</h3>
                <ul className="captures-grid">
                  {group.items.map((item) => (
                    <li key={item.id} className={ticked.has(item.id) ? 'capture-cell ticked' : 'capture-cell'}>
                      <Card
                        item={item}
                        chosen={item.id === chosen}
                        onChoose={() => setChosen(item.id)}
                        onOpen={() => item.videoUrl && open(item)}
                        onMenu={(event) =>
                          menu.open(
                            event,
                            captureMenu(item, {
                              onOpen: () => (item.videoUrl ? open(item) : setChosen(item.id)),
                              onDeleted: () => {
                                setChosen(null);
                                load();
                              },
                              onError: setError,
                            }),
                          )
                        }
                      />
                      <input
                        type="checkbox"
                        className="capture-tick"
                        aria-label={t('library.deleteMany.tick', { name: item.name })}
                        data-tip={t('library.deleteMany.tick', { name: item.name })}
                        checked={ticked.has(item.id)}
                        onChange={() =>
                          setTicked((before) => {
                            const next = new Set(before);

                            if (next.has(item.id)) {
                              next.delete(item.id);
                            } else {
                              next.add(item.id);
                            }

                            return next;
                          })
                        }
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>

        {selected ? (
          <CaptureDetail key={selected.id} item={selected} act={act} remove={remove} open={open} />
        ) : (
          <aside className="capture-detail empty">
            <p className="muted small">{t('library.choose')}</p>
          </aside>
        )}
      </div>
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

/** A capture's picture: the picture itself, a video's frame half a second in, or its kind's shape. */
function Thumb({ item, onLength }: { readonly item: CaptureItem; readonly onLength?: (ms: number) => void }) {
  if (item.url) {
    return <img src={item.url} alt="" loading="lazy" />;
  }

  if (item.videoUrl) {
    return <video src={`${item.videoUrl}#t=0.5`} preload="metadata" muted playsInline crossOrigin="anonymous" onLoadedMetadata={(event) => onLength?.(event.currentTarget.duration * 1000)} />;
  }

  return <CaptureGlyph kind={item.kind} />;
}

function Card({
  item,
  chosen,
  onChoose,
  onOpen,
  onMenu,
}: {
  readonly item: CaptureItem;
  readonly chosen: boolean;
  readonly onChoose: () => void;
  readonly onOpen: () => void;
  readonly onMenu: (event: React.MouseEvent) => void;
}) {
  const [length, setLength] = useState<number | null>(null);
  const tag = tagOf(item);
  const badge = length !== null && Number.isFinite(length) ? clock(length) : item.kind === 'folder' ? t('library.files', { count: item.files ?? 0 }) : item.kind === 'video' ? null : (item.format ?? null);

  return (
    <button type="button" className={chosen ? 'capture-card chosen' : 'capture-card'} aria-pressed={chosen} onClick={onChoose} onDoubleClick={onOpen} onContextMenu={onMenu}>
      <span className={`capture-thumb kind-${item.kind}`}>
        <Thumb item={item} onLength={setLength} />
        {badge ? <span className="capture-badge mono">{badge}</span> : null}
      </span>
      <span className="capture-card-text">
        <span className="capture-name">{item.name}</span>
        <span className="muted">{[item.deviceName, time(item.at)].filter(Boolean).join(' · ')}</span>
        <span className={`capture-tag tone-${tag.tone}`}>{tag.text}</span>
      </span>
    </button>
  );
}

function CaptureDetail({
  item,
  act,
  remove,
  open,
}: {
  readonly item: CaptureItem;
  readonly act: (work: () => Promise<unknown>) => Promise<void>;
  readonly remove: (item: CaptureItem) => void;
  readonly open: (item: CaptureItem) => void;
}) {
  const [name, setName] = useState(item.name);
  const [length, setLength] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const isVideo = item.videoUrl !== undefined;
  const steps = item.steps ?? [];

  const rename = () => {
    const wanted = name.trim();

    if (wanted && wanted !== item.name) {
      void act(() => window.fluxon.tests.updateCapture(item.id, { name: wanted }));
    } else {
      setName(item.name);
    }
  };

  const copy = () =>
    void act(async () => {
      if (item.url) {
        await window.fluxon.tests.copyImage(item.id);
      } else if (video && video.videoWidth > 0) {
        const canvas = document.createElement('canvas');

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d')?.drawImage(video, 0, 0);
        await window.fluxon.tests.copyImage(canvas.toDataURL('image/png'));
      }

      setNote(t('library.copied'));
    });

  const meta = [
    t(`library.sources.${item.source}`),
    item.deviceName,
    when(item.at),
    length !== null && Number.isFinite(length) ? clock(length) : undefined,
    item.kind === 'video' && item.source === 'hand' && steps.length > 0 ? t('library.steps', { count: steps.length }) : undefined,
    item.kind === 'folder' ? t('library.files', { count: item.files ?? 0 }) : undefined,
    size(item.size),
  ].filter(Boolean);

  return (
    <aside className="capture-detail" aria-label={item.name}>
      <div className="capture-preview">
        {item.url ? (
          <img src={item.url} alt={item.name} />
        ) : isVideo ? (
          <>
            <video
              ref={setVideo}
              src={item.videoUrl}
              preload="metadata"
              crossOrigin="anonymous"
              playsInline
              controls={playing}
              onLoadedMetadata={(event) => setLength(event.currentTarget.duration * 1000)}
              onPause={() => setPlaying(false)}
            />
            {!playing ? (
              <button
                type="button"
                className="capture-play"
                aria-label={t('player.play')}
                data-tip={t('player.play')}
                onClick={() => {
                  setPlaying(true);
                  void video?.play();
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d={Glyphs.run} />
                </svg>
              </button>
            ) : null}
          </>
        ) : (
          <CaptureGlyph kind={item.kind} />
        )}
      </div>
      <div>
        <h3>{item.name}</h3>
        <p className="muted small">{meta.join(' · ')}</p>
      </div>
      <label className="capture-field small">
        {t('library.name')}
        <input
          className="field"
          value={name}
          disabled={item.source === 'test'}
          data-tip={item.source === 'test' ? t('library.name') : undefined}
          data-tip-hint={item.source === 'test' ? t('library.nameTest') : undefined}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              setName(item.name);
            }
          }}
        />
      </label>
      {item.kind === 'video' ? (
        <div className="capture-steps small">
          <div className="player-label">{t('library.stepsTitle')}</div>
          {item.source === 'test' ? (
            <p className="muted">{t('library.stepsTest')}</p>
          ) : steps.length > 0 ? (
            <p className="muted">
              {t('library.stepsHand')}{' '}
              {steps.slice(0, 2).map((step, index) => (
                <span key={index}>
                  <span className="capture-step-word">{step.label}</span>
                  {index === 0 && steps.length > 1 ? ', ' : ''}
                </span>
              ))}
              {steps.length > 2 ? '…' : ''}
            </p>
          ) : (
            <p className="muted">{t('library.stepsNone')}</p>
          )}
        </div>
      ) : item.kind === 'folder' ? (
        <p className="muted small">{t('library.folderNote')}</p>
      ) : null}
      <div className="capture-actions">
        {isVideo && item.kind === 'video' ? (
          <IconButton showLabel tone="primary" label={t('library.open')} path={Glyphs.run} onClick={() => open(item)} />
        ) : (
          <IconButton showLabel tone="primary" label={t('library.openFile')} path={Glyphs.open} onClick={() => void act(() => window.fluxon.tests.openCapture(item.id))} />
        )}
        <div className="capture-row">
          <IconButton
            showLabel
            label={item.kept ? t('library.unkeep') : t('library.keep')}
            hint={t('library.keepHint', { days: KeepDays })}
            path={Glyphs.pushpin}
            pressed={item.kept === true}
            onClick={() => void act(() => window.fluxon.tests.updateCapture(item.id, { kept: !item.kept }))}
          />
          <IconButton showLabel label={t('library.reveal')} path={Glyphs.folder} onClick={() => void act(() => window.fluxon.tests.revealCapture(item.id))} />
          <IconButton showLabel label={t('library.copy')} hint={t('library.copyHint')} path={Glyphs.copy} disabled={!item.url && !isVideo} onClick={copy} />
          <span className="spacer" />
          <IconButton showLabel tone="danger" label={t('library.delete')} path={Glyphs.trash} onClick={() => remove(item)} />
        </div>
        {note ? <p className="small">{note}</p> : null}
      </div>
    </aside>
  );
}

/** A recording opened from the library: the player in the library's place, with its run batch's other devices. */
function LibraryPlayer({
  opened,
  items,
  onBack,
  onOpen,
  act,
}: {
  readonly opened: Opened;
  readonly items: readonly CaptureItem[];
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
  readonly act: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const { item } = opened;
  const [batch, setBatch] = useState<readonly Opened[]>([]);
  const [kept, setKept] = useState(item.kept === true);

  // The same flow, recorded on the other devices of its run batch.
  const others = useMemo(
    () =>
      item.source === 'test'
        ? items.filter((other) => other.id !== item.id && other.source === 'test' && other.name === item.name && other.deviceName !== item.deviceName && Math.abs(Date.parse(other.at) - Date.parse(item.at)) < BatchMs)
        : [],
    [items, item],
  );

  useEffect(() => {
    let current = true;

    void Promise.all(others.map((other) => openingOf(other).catch(() => null))).then((found) => current && setBatch(found.filter((each): each is Opened => each !== null)));

    return () => {
      current = false;
    };
  }, [others]);

  const siblings: PlayerSibling[] | undefined =
    batch.length > 0
      ? [
          { label: item.deviceName ?? item.name, current: true, load: () => undefined, parts: opened.parts, steps: opened.steps, ...(opened.shots ? { shots: opened.shots } : {}) },
          ...batch.map((other) => ({
            label: other.item.deviceName ?? other.item.name,
            load: () => onOpen(other),
            parts: other.parts,
            steps: other.steps,
            ...(other.shots ? { shots: other.shots } : {}),
          })),
        ]
      : undefined;

  return (
    <div className="captures-player">
      <RecordingPlayer
        key={item.id}
        parts={opened.parts}
        steps={opened.steps}
        name={item.name}
        back={{ label: t('library.title'), onClick: onBack }}
        {...(siblings ? { siblings } : {})}
        {...(opened.shots ? { shots: opened.shots } : {})}
        {...(opened.shotsFolder !== undefined ? { shotsFolder: opened.shotsFolder } : {})}
        {...(item.run ? { onSaveShots: (choose: boolean) => void act(() => window.fluxon.tests.saveShots(item.run as string, choose)) } : {})}
        kept={kept}
        onKeep={(next) =>
          void act(async () => {
            await window.fluxon.tests.updateCapture(item.id, { kept: next });
            setKept(next);
          })
        }
        onSaveFrame={(png, label) => window.fluxon.tests.saveFrame(png, label, item.deviceName)}
        onSaveWalkthrough={(bytes, extension, label) => window.fluxon.tests.saveWalkthrough(bytes, extension, label, item.deviceName)}
        onReveal={(file) => void window.fluxon.tests.revealCapture(file)}
      />
    </div>
  );
}
