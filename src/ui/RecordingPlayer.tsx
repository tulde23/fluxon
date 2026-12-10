/**
 * A recording beside its steps (2026-12-10): a test run's video with Maestro's steps, or a
 * recording made by hand on Devices with what was done through Fluxon's screen. Shared by the
 * Tests tab and the Captures library.
 *
 * A recording may be several files (Android's screenrecord stops every three minutes, so the
 * recorder starts a new part): they're one timeline here, from the first part's start, and a
 * step sits on it at its own time minus that start. Both are on the clock of the machine that
 * ran Maestro (runRecorder.ts), so they line up.
 *
 * WALKTHROUGHS
 *   Made here, in the window, from the same video: a canvas draws each frame and the step's
 *   caption, and MediaRecorder writes what the canvas shows (MP4 where Chromium can, else
 *   WebM), so nothing needs ffmpeg. It plays the chosen stretch through once, which takes as
 *   long as the walkthrough is; long waits can be cut down to a second either side. A
 *   step-by-step page is a picture per step and its caption, in one HTML file.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import capturesText from '../../locales/en-US/captures.json';
import { createT } from '../shared/i18n.ts';
import { Glyphs } from './glyphs.ts';
import { IconButton } from './IconButton.tsx';
import './player.css';

const t = createT(capturesText);

export interface PlayerPart {
  readonly url: string;
  readonly startedAt: number;
}

export interface PlayerStep {
  /** On the same clock as the parts' `startedAt`. */
  readonly at: number;
  readonly label: string;
  readonly status?: 'passed' | 'failed' | 'skipped' | 'warned' | 'other';

  /** The flow it belongs to, in a run of several. */
  readonly flow?: string;
}

export interface RecordingPlayerProps {
  readonly parts: readonly PlayerPart[];
  readonly steps: readonly PlayerStep[];

  /** What the recording is, for file names: `start-trip`, `Invite a member`. */
  readonly name: string;
  readonly onSaveFrame: (png: string, name: string) => Promise<string>;
  readonly onSaveWalkthrough: (bytes: Uint8Array, extension: 'mp4' | 'webm' | 'html', name: string) => Promise<string>;
  readonly onReveal?: (file: string) => void;
}

const Speeds = [0.5, 1, 2] as const;

/** A wait longer than this is cut to `KeepEitherSide` at each end when asked. */
const LongWaitMs = 2_000;
const KeepEitherSide = 1_000;

export const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** The stretches a walkthrough plays, in ms on the timeline: whole, or with each long wait cut. */
export function cutStretches(offsets: readonly number[], from: number, to: number, end: number, shorten: boolean): [number, number][] {
  const start = offsets[from] ?? 0;
  const stop = offsets[to + 1] ?? end;

  if (!shorten) {
    return [[start, stop]];
  }

  const marks = [...offsets.slice(from, to + 1), stop];
  const kept: [number, number][] = [];

  for (let index = 0; index < marks.length - 1; index += 1) {
    const a = marks[index]!;
    const b = marks[index + 1]!;

    if (b - a > LongWaitMs) {
      kept.push([a, a + KeepEitherSide], [b - KeepEitherSide, b]);
    } else {
      kept.push([a, b]);
    }
  }

  // Touching stretches become one, so the video doesn't stop to seek where it needn't.
  return kept.reduce<[number, number][]>((joined, each) => {
    const last = joined.at(-1);

    if (last && each[0] - last[1] < 50) {
      last[1] = each[1];
    } else {
      joined.push([...each]);
    }

    return joined;
  }, []);
}

/** A file name from a recording's name: nothing a path could misread. */
const fileName = (name: string) => name.replace(/[^A-Za-z0-9 ._-]+/g, '_').trim().slice(0, 60) || 'recording';

/** The part a timeline time falls in, and the time inside it. */
function locate(parts: readonly { readonly offset: number; readonly duration: number }[], ms: number): { index: number; seconds: number } {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;

    if (ms >= part.offset) {
      return { index, seconds: Math.min(part.duration, (ms - part.offset) / 1000) };
    }
  }

  return { index: 0, seconds: 0 };
}

const once = (target: EventTarget, event: string) => new Promise<void>((resolve) => target.addEventListener(event, () => resolve(), { once: true }));

/** Puts a video on a part at a time, loading the part first when it's another. */
async function seekVideo(video: HTMLVideoElement, url: string, seconds: number): Promise<void> {
  if (video.dataset['part'] !== url) {
    video.dataset['part'] = url;
    video.src = url;
    await once(video, 'loadedmetadata');
  }

  if (Math.abs(video.currentTime - seconds) > 0.02) {
    video.currentTime = seconds;
    await once(video, 'seeked');
  }
}

export function RecordingPlayer({ parts, steps, name, onSaveFrame, onSaveWalkthrough, onReveal }: RecordingPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [durations, setDurations] = useState<readonly number[] | null>(null);
  const [part, setPart] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof Speeds)[number]>(1);
  const [captions, setCaptions] = useState(true);
  const [note, setNote] = useState<{ text: string; file?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const origin = parts[0]?.startedAt ?? 0;

  // Each part's length, read once from its metadata, so the timeline is whole from the start.
  useEffect(() => {
    let current = true;

    void Promise.all(
      parts.map(
        (each) =>
          new Promise<number>((resolve) => {
            const probe = document.createElement('video');

            probe.preload = 'metadata';
            probe.crossOrigin = 'anonymous';
            probe.onloadedmetadata = () => resolve(Number.isFinite(probe.duration) ? probe.duration * 1000 : 0);
            probe.onerror = () => resolve(0);
            probe.src = each.url;
          }),
      ),
    ).then((found) => current && setDurations(found));

    return () => {
      current = false;
    };
  }, [parts]);

  const layout = useMemo(() => parts.map((each, index) => ({ url: each.url, offset: each.startedAt - origin, duration: durations?.[index] ?? 0 })), [parts, durations, origin]);
  const total = layout.reduce((most, each) => Math.max(most, each.offset + each.duration), 0);
  const offsets = useMemo(() => steps.map((step) => Math.max(0, step.at - origin)), [steps, origin]);
  const currentStep = offsets.reduce((found, offset, index) => (offset <= now + 1 ? index : found), -1);

  const seek = useCallback(
    async (ms: number) => {
      const element = video.current;
      const target = locate(layout, Math.max(0, Math.min(total, ms)));
      const url = layout[target.index]?.url;

      if (!element || !url) {
        return;
      }

      const wasPlaying = !element.paused;

      setPart(target.index);
      await seekVideo(element, url, target.seconds);
      setNow((layout[target.index]?.offset ?? 0) + element.currentTime * 1000);

      if (wasPlaying) {
        void element.play();
      }
    },
    [layout, total],
  );

  // The first part, once the lengths are known.
  useEffect(() => {
    if (durations && video.current && layout[0]) {
      void seekVideo(video.current, layout[0].url, 0).catch(() => setFailed(true));
    }
  }, [durations]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (video.current) {
      video.current.playbackRate = speed;
    }
  }, [speed, part]);

  const onTime = () => {
    const element = video.current;

    if (element) {
      setNow((layout[part]?.offset ?? 0) + element.currentTime * 1000);
    }
  };

  // At a part's end, the next one plays on.
  const onEnded = () => {
    const next = layout[part + 1];

    if (next && video.current) {
      setPart(part + 1);
      void seekVideo(video.current, next.url, 0).then(() => video.current?.play());
    } else {
      setPlaying(false);
    }
  };

  const toggle = () => {
    const element = video.current;

    if (!element) {
      return;
    }

    if (element.paused) {
      void element.play();
    } else {
      element.pause();
    }
  };

  const saveFrame = async () => {
    const element = video.current;

    if (!element || element.videoWidth === 0) {
      return;
    }

    const canvas = document.createElement('canvas');

    canvas.width = element.videoWidth;
    canvas.height = element.videoHeight;
    canvas.getContext('2d')?.drawImage(element, 0, 0);

    const png = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
    const label = currentStep >= 0 ? `${fileName(name)}-step-${currentStep + 1}` : fileName(name);
    const file = await onSaveFrame(png, label);

    setNote({ text: t('player.savedFrame', { file: file.split(/[\\/]/).pop() ?? file }), file });
  };

  if (parts.length === 0 || failed) {
    return <p className="muted small">{t('player.noVideo')}</p>;
  }

  const caption = currentStep >= 0 ? steps[currentStep] : undefined;

  return (
    <div className="player">
      <div className="player-main">
        <div className="player-stage">
          <video
            ref={video}
            className="player-video"
            crossOrigin="anonymous"
            playsInline
            onTimeUpdate={onTime}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={onEnded}
            onError={() => setFailed(true)}
            onClick={toggle}
          />
          {captions && caption ? (
            <div className={`player-caption step-${caption.status ?? 'other'}`}>
              <strong>{t('player.stepAt', { number: currentStep + 1 })}</strong> · {caption.label}
            </div>
          ) : null}
        </div>

        <div className="player-steps">
          <div className="player-label">{t('player.steps')}</div>
          {steps.length === 0 ? (
            <p className="muted small">{t('player.noSteps')}</p>
          ) : (
            <ol>
              {steps.map((step, index) => (
                <li key={index}>
                  <button type="button" className={index === currentStep ? 'player-step current' : `player-step step-${step.status ?? 'other'}`} onClick={() => void seek(offsets[index] ?? 0)}>
                    <span className="mono player-step-at">{clock(offsets[index] ?? 0)}</span>
                    <span className="player-step-label">
                      {step.flow && (index === 0 || steps[index - 1]?.flow !== step.flow) ? <span className="player-step-flow">{step.flow}</span> : null}
                      {step.label}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          <p className="muted small">{t('player.jump')}</p>
        </div>
      </div>

      <div className="player-controls">
        <div
          className="player-timeline"
          role="slider"
          tabIndex={0}
          aria-label={t('player.timeline', { count: steps.length, time: clock(now) })}
          aria-valuemin={0}
          aria-valuemax={Math.round(total / 1000)}
          aria-valuenow={Math.round(now / 1000)}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();

            void seek(((event.clientX - box.left) / box.width) * total);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              void seek(now + (event.key === 'ArrowRight' ? 5_000 : -5_000));
            }
          }}
        >
          <div className="player-track" />
          <div className="player-done" style={{ width: total > 0 ? `${(now / total) * 100}%` : 0 }} />
          {offsets.map((offset, index) => (
            <span key={index} className={`player-mark step-${steps[index]?.status ?? 'other'}`} style={{ left: total > 0 ? `${(offset / total) * 100}%` : 0 }} />
          ))}
          <span className="player-head" style={{ left: total > 0 ? `${(now / total) * 100}%` : 0 }} />
        </div>
        <div className="player-buttons">
          <IconButton label={t('player.previous')} path={Glyphs.back} disabled={currentStep <= 0} onClick={() => void seek(offsets[Math.max(0, currentStep - 1)] ?? 0)} />
          <IconButton tone="primary" label={playing ? t('player.pause') : t('player.play')} path={playing ? Glyphs.stop : Glyphs.run} onClick={toggle} />
          <IconButton label={t('player.next')} path={Glyphs.follow} disabled={currentStep >= steps.length - 1} onClick={() => void seek(offsets[currentStep + 1] ?? total)} />
          <span className="mono small player-clock">
            {clock(now)} / {clock(total)}
          </span>
          <span className="spacer" />
          <label className="player-check small">
            <input type="checkbox" checked={captions} onChange={(event) => setCaptions(event.target.checked)} />
            {t('player.captions')}
          </label>
          <label className="player-check small">
            {t('player.speed')}
            <select className="field" value={speed} onChange={(event) => setSpeed(Number(event.target.value) as (typeof Speeds)[number])}>
              {Speeds.map((each) => (
                <option key={each} value={each}>
                  {each}×
                </option>
              ))}
            </select>
          </label>
          <IconButton label={t('player.saveFrame')} hint={t('player.saveFrameHint')} path={Glyphs.camera} onClick={() => void saveFrame().catch((error: Error) => setNote({ text: error.message }))} />
        </div>
        {note ? (
          <p className="small">
            {note.text}{' '}
            {note.file && onReveal ? (
              <button type="button" className="link" onClick={() => onReveal(note.file as string)}>
                {t('walkthrough.show')}
              </button>
            ) : null}
          </p>
        ) : null}
      </div>

      <Walkthrough layout={layout} total={total} steps={steps} offsets={offsets} name={name} save={onSaveWalkthrough} onReveal={onReveal} />
    </div>
  );
}

/** The recorder type Chromium can write here: MP4 where it can, else WebM. */
function recorderType(): { mime: string; extension: 'mp4' | 'webm' } {
  for (const [mime, extension] of [
    ['video/mp4;codecs=avc1', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9', 'webm'],
    ['video/webm', 'webm'],
  ] as const) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return { mime, extension };
    }
  }

  return { mime: 'video/webm', extension: 'webm' };
}

/** A caption drawn across the frame's top, as the player shows it. */
function drawCaption(context: CanvasRenderingContext2D, width: number, text: string) {
  const size = Math.max(14, Math.round(width / 28));
  const pad = Math.round(size * 0.7);

  context.font = `600 ${size}px Inter, system-ui, sans-serif`;
  context.fillStyle = 'rgba(4, 16, 21, 0.86)';
  context.fillRect(pad, pad, width - pad * 2, size + pad * 1.4);
  context.fillStyle = '#e6f6fa';
  context.textBaseline = 'middle';
  context.fillText(text, pad * 1.6, pad + (size + pad * 1.4) / 2, width - pad * 3.2);
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (found) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[found] ?? found);

function Walkthrough({
  layout,
  total,
  steps,
  offsets,
  name,
  save,
  onReveal,
}: {
  readonly layout: readonly { readonly url: string; readonly offset: number; readonly duration: number }[];
  readonly total: number;
  readonly steps: readonly PlayerStep[];
  readonly offsets: readonly number[];
  readonly name: string;
  readonly save: RecordingPlayerProps['onSaveWalkthrough'];
  readonly onReveal?: (file: string) => void;
}) {
  const [format, setFormat] = useState<'video' | 'page'>('video');
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(Math.max(0, steps.length - 1));
  const [shorten, setShorten] = useState(true);
  const [captions, setCaptions] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [made, setMade] = useState<{ text: string; file?: string } | null>(null);
  const stop = useRef(false);

  useEffect(() => setTo(Math.max(0, steps.length - 1)), [steps.length]);

  const stretches = steps.length > 0 ? cutStretches(offsets, from, to, total, shorten) : [[0, total] as [number, number]];
  const length = stretches.reduce((sum, [a, b]) => sum + (b - a), 0);
  const whole = steps.length > 0 ? (offsets[to + 1] ?? total) - (offsets[from] ?? 0) : total;
  const captionAt = (ms: number) => {
    const index = offsets.reduce((found, offset, at) => (offset <= ms + 1 ? at : found), -1);

    return index >= 0 ? `${t('player.stepAt', { number: index + 1 })} · ${steps[index]?.label ?? ''}` : '';
  };

  const makeVideo = async () => {
    const source = document.createElement('video');

    source.crossOrigin = 'anonymous';
    source.muted = true;

    const first = layout[0];

    if (!first) {
      return;
    }

    await seekVideo(source, first.url, 0);

    const scale = Math.min(1, 1280 / Math.max(source.videoWidth, source.videoHeight));
    const canvas = document.createElement('canvas');

    canvas.width = Math.round(source.videoWidth * scale);
    canvas.height = Math.round(source.videoHeight * scale);

    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('This window cannot draw a video');
    }

    const { mime, extension } = recorderType();
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 4_000_000 });
    const chunks: Blob[] = [];

    recorder.ondataavailable = (event) => event.data.size > 0 && chunks.push(event.data);

    const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    let drawn = 0;

    recorder.start(500);
    recorder.pause();

    for (const [start, end] of stretches) {
      if (stop.current) {
        break;
      }

      let at = start;

      while (at < end && !stop.current) {
        const place = locate(layout, at);
        const part = layout[place.index]!;

        await seekVideo(source, part.url, place.seconds);
        recorder.resume();
        await source.play();

        const partEnd = Math.min(end, part.offset + part.duration);

        await new Promise<void>((resolve) => {
          const frame = () => {
            const time = part.offset + source.currentTime * 1000;

            context.drawImage(source, 0, 0, canvas.width, canvas.height);

            if (captions) {
              const text = captionAt(time);

              if (text) {
                drawCaption(context, canvas.width, text);
              }
            }

            setProgress(Math.min(99, Math.round(((drawn + (time - start)) / length) * 100)));

            if (time >= partEnd - 30 || source.ended || stop.current) {
              resolve();
            } else {
              requestAnimationFrame(frame);
            }
          };

          requestAnimationFrame(frame);
        });

        source.pause();
        recorder.pause();
        at = partEnd + 1;
      }

      drawn += end - start;
    }

    recorder.resume();
    recorder.stop();
    await done;

    if (stop.current) {
      return;
    }

    const bytes = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer());
    const file = await save(bytes, extension, `${fileName(name)}-walkthrough`);

    setMade({ text: t('walkthrough.made', { file: file.split(/[\\/]/).pop() ?? file }), file });
  };

  const makePage = async () => {
    const source = document.createElement('video');

    source.crossOrigin = 'anonymous';
    source.muted = true;

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const sections: string[] = [];
    const chosen = steps.slice(from, to + 1);

    for (const [index, step] of chosen.entries()) {
      if (stop.current || !context) {
        break;
      }

      const at = from + index;
      // The screen once the step has had its effect: just before the next one, at most a second and a half on.
      const when = Math.min((offsets[at + 1] ?? total) - 200, (offsets[at] ?? 0) + 1_500);
      const place = locate(layout, Math.max(0, when));
      const part = layout[place.index]!;

      await seekVideo(source, part.url, place.seconds);

      const scale = Math.min(1, 900 / Math.max(source.videoWidth, source.videoHeight));

      canvas.width = Math.round(source.videoWidth * scale);
      canvas.height = Math.round(source.videoHeight * scale);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      sections.push(
        `<section><img src="${canvas.toDataURL('image/jpeg', 0.85)}" alt=""><div><p class="n">${escapeHtml(t('player.stepAt', { number: at + 1 }))}</p><p>${escapeHtml(step.label)}</p></div></section>`,
      );
      setProgress(Math.round(((index + 1) / chosen.length) * 100));
    }

    if (stop.current) {
      return;
    }

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(name)}</title><style>body{margin:0;padding:32px;font-family:system-ui,sans-serif;background:#f6f8f9;color:#111}h1{font-size:22px}section{display:flex;gap:24px;align-items:flex-start;padding:16px 0;border-top:1px solid #dde3e6}img{width:240px;border-radius:12px;border:1px solid #ccd5d9}.n{color:#5b6b72;font-size:13px;margin:0 0 4px}p{margin:0;font-size:16px}</style></head><body><h1>${escapeHtml(name)}</h1>${sections.join('')}</body></html>`;
    const file = await save(new TextEncoder().encode(html), 'html', `${fileName(name)}-steps`);

    setMade({ text: t('walkthrough.made', { file: file.split(/[\\/]/).pop() ?? file }), file });
  };

  const make = async () => {
    stop.current = false;
    setMade(null);
    setProgress(0);

    try {
      await (format === 'video' ? makeVideo() : makePage());
    } catch (error) {
      setMade({ text: (error as Error).message });
    } finally {
      setProgress(null);
    }
  };

  return (
    <section className="walkthrough" aria-label={t('walkthrough.title')}>
      <div>
        <h3>{t('walkthrough.title')}</h3>
        <p className="muted small">{t('walkthrough.intro')}</p>
      </div>
      <fieldset>
        <legend className="player-label">{t('walkthrough.as')}</legend>
        {(['video', 'page'] as const).map((each) => (
          <label key={each} className="walkthrough-choice">
            <input type="radio" name="walkthrough-format" checked={format === each} onChange={() => setFormat(each)} />
            <span>
              {t(`walkthrough.${each}`)}
              <span className="muted small">{t(`walkthrough.${each}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {steps.length > 0 ? (
        <fieldset>
          <legend className="player-label">{t('walkthrough.cut')}</legend>
          <div className="walkthrough-cut">
            <label className="small">
              {t('walkthrough.from')}
              <select className="field" value={from} onChange={(event) => setFrom(Math.min(Number(event.target.value), to))}>
                {steps.map((step, index) => (
                  <option key={index} value={index}>
                    {index + 1} · {step.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="small">
              {t('walkthrough.to')}
              <select className="field" value={to} onChange={(event) => setTo(Math.max(Number(event.target.value), from))}>
                {steps.map((step, index) => (
                  <option key={index} value={index}>
                    {index + 1} · {step.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {format === 'video' ? (
            <>
              <label className="player-check">
                <input type="checkbox" checked={shorten} onChange={(event) => setShorten(event.target.checked)} />
                {t('walkthrough.shorten')}
              </label>
              <label className="player-check">
                <input type="checkbox" checked={captions} onChange={(event) => setCaptions(event.target.checked)} />
                {t('walkthrough.captions')}
              </label>
            </>
          ) : null}
        </fieldset>
      ) : null}
      {format === 'video' ? <p className="walkthrough-length small">{t('walkthrough.length', { from: clock(whole), to: clock(length) })}</p> : null}
      {progress === null ? (
        <IconButton showLabel tone="primary" label={t('walkthrough.make')} hint={format === 'video' ? t('walkthrough.realTime') : undefined} path={Glyphs.run} disabled={total === 0} onClick={() => void make()} />
      ) : (
        <div className="walkthrough-busy">
          <span className="small">{t('walkthrough.making', { percent: progress })}</span>
          <IconButton label={t('walkthrough.cancel')} path={Glyphs.stop} onClick={() => (stop.current = true)} />
        </div>
      )}
      {made ? (
        <p className="small">
          {made.text}{' '}
          {made.file && onReveal ? (
            <button type="button" className="link" onClick={() => onReveal(made.file as string)}>
              {t('walkthrough.show')}
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
