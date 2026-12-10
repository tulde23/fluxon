/**
 * A recording beside its steps (2026-12-10): a test run's video with Maestro's steps, or a
 * recording made by hand on Devices with what was done through Fluxon's screen. Shared by the
 * Tests tab and the Captures library, as a page of its own: the device framed with the step's
 * caption over it, the steps beside it, the timeline, the screenshots, and Make a walkthrough.
 *
 * A recording may be several files (Android's screenrecord stops every three minutes, so the
 * recorder starts a new part): they're one timeline here, from the first part's start, and a
 * step sits on it at its own time minus that start. Both are on the clock of the machine that
 * ran Maestro (runRecorder.ts), so they line up.
 *
 * WALKTHROUGHS
 *   Made here, in the window, from the same video: a canvas draws each frame, the step's
 *   caption and any tap, and MediaRecorder writes what the canvas shows (MP4 where Chromium
 *   can, else WebM), so nothing needs ffmpeg. That plays the chosen stretch through once, in
 *   real time. A GIF is drawn a frame at a time by seeking, ten a second, through gif.ts. A
 *   step-by-step page is a picture per step and its caption, in one HTML file. With another
 *   device's recording of the same flow, the devices can play side by side, each through its
 *   own steps.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import capturesText from '../../locales/en-US/captures.json';
import { createT } from '../shared/i18n.ts';
import { GifWriter } from './gif.ts';
import { Glyphs } from './glyphs.ts';
import { IconButton } from './IconButton.tsx';
import { clock, cutStretches, playLength, positionAt, sampleTimes, stepPictureAt } from './walkthrough.ts';
import './player.css';

export { clock, cutStretches } from './walkthrough.ts';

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

  /** The named screenshot it took (`takeScreenshot`). */
  readonly shot?: string;

  /** A failed step whose flow passed on its retry: amber on the timeline, and a walkthrough can leave it out. */
  readonly retried?: boolean;

  /** Where a tap landed, in the device's screen pixels (a recording made by hand): a ring is drawn there. */
  readonly x?: number;
  readonly y?: number;
}

/** A picture the Screenshots section shows: a named screenshot, a step's frame, another device's. */
export interface PlayerShot {
  readonly name: string;
  readonly url: string;

  /** When it was taken, on the steps' clock. */
  readonly at?: number;

  /** Another device's, in Every device. */
  readonly device?: string;
}

/** The same flow recorded on another device in the same run batch. */
export interface PlayerSibling {
  readonly label: string;

  /** This one: the device shown now. */
  readonly current?: boolean;

  /** Shows that device's recording instead. */
  readonly load: () => void;

  /** Its recording and steps, for a walkthrough with the devices side by side. */
  readonly parts?: readonly PlayerPart[];
  readonly steps?: readonly PlayerStep[];

  /** Its named screenshots, for Every device. */
  readonly shots?: readonly PlayerShot[];
}

export interface RecordingPlayerProps {
  readonly parts: readonly PlayerPart[];
  readonly steps: readonly PlayerStep[];

  /** What the recording is, for file names: `start-trip`, `Invite a member`. */
  readonly name: string;
  readonly onSaveFrame: (png: string, name: string) => Promise<string>;
  readonly onSaveWalkthrough: (bytes: Uint8Array, extension: 'mp4' | 'webm' | 'html' | 'gif', name: string) => Promise<string>;
  readonly onReveal?: (file: string) => void;

  /** The heading, before "· recording"; the name when not given. */
  readonly title?: string;

  /** "← Run 10:14": where the page was opened from. */
  readonly back?: { readonly label: string; readonly onClick: () => void };

  /** "All captures →". */
  readonly onOpenCaptures?: () => void;

  /** The same flow on the other devices of the run batch, this one included (`current`). */
  readonly siblings?: readonly PlayerSibling[];

  /** The flow's named screenshots (reportSteps.ts `runShots`). */
  readonly shots?: readonly PlayerShot[];

  /** A screenshot of every step, when the run took them; otherwise frames are cut from the video. */
  readonly stepShots?: readonly PlayerShot[];

  /** The app's `screenshots:` folder, for "Save to <folder>"; with none, Save asks for a folder. */
  readonly shotsFolder?: string;

  /** Saves the named screenshots into the project (`choose` asks for a folder). */
  readonly onSaveShots?: (choose: boolean) => void;

  /** Whether the recording is kept past the days it would otherwise stay, and the call that changes it. */
  readonly kept?: boolean;
  readonly onKeep?: (kept: boolean) => void;
}

const Speeds = [1, 2, 0.5] as const;

/** The player's own shapes: a step back, a step on, and pause (glyphs.ts has run and stop). */
const Shapes = {
  previous: 'M6 5v14M19 5v14L9 12z',
  next: 'M18 5v14M5 5v14l10-7z',
  pause: 'M8 5v14M16 5v14',
} as const;

/** A tap's ring shows this long from the tap. */
const TapMs = 700;

/** How long a test recording stays unless kept (engine/captures.ts `KeepDays`). */
const KeepDays = 14;

/** A GIF's frames: ten a second, and no longer than this. */
const GifFrameMs = 100;
const GifMaxMs = 120_000;

/** A file name from a recording's name: nothing a path could misread. */
const fileName = (name: string) => name.replace(/[^A-Za-z0-9 ._-]+/g, '_').trim().slice(0, 60) || 'recording';

const shortName = (file: string) => file.split(/[\\/]/).pop() ?? file;

interface Laid {
  readonly url: string;
  readonly offset: number;
  readonly duration: number;
}

/** The part a timeline time falls in, and the time inside it. */
function locate(parts: readonly Laid[], ms: number): { index: number; seconds: number } {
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

/** Each part's length, from its metadata. */
function probeDurations(parts: readonly PlayerPart[]): Promise<number[]> {
  return Promise.all(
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
  );
}

const layOut = (parts: readonly PlayerPart[], durations: readonly number[]): Laid[] => {
  const origin = parts[0]?.startedAt ?? 0;

  return parts.map((each, index) => ({ url: each.url, offset: each.startedAt - origin, duration: durations[index] ?? 0 }));
};

const offsetsOf = (parts: readonly PlayerPart[], steps: readonly PlayerStep[]) => {
  const origin = parts[0]?.startedAt ?? 0;

  return steps.map((step) => Math.max(0, step.at - origin));
};

/** The step a timeline time is in, or -1 before the first. */
const stepAt = (offsets: readonly number[], ms: number) => offsets.reduce((found, offset, index) => (offset <= ms + 1 ? index : found), -1);

/** A fresh video element for drawing from: muted, CORS-readable so a canvas stays saveable. */
function sourceVideo(): HTMLVideoElement {
  const video = document.createElement('video');

  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.playsInline = true;

  return video;
}

/** A picture as a PNG data URL, at its own size: an image by its URL, or a frame of a video. */
async function pngOf(source: string | HTMLVideoElement): Promise<string> {
  let drawable: CanvasImageSource;
  let width: number;
  let height: number;

  if (typeof source === 'string') {
    const image = new Image();

    image.crossOrigin = 'anonymous';
    image.src = source;
    await image.decode();
    drawable = image;
    width = image.naturalWidth;
    height = image.naturalHeight;
  } else {
    drawable = source;
    width = source.videoWidth;
    height = source.videoHeight;
  }

  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')?.drawImage(drawable, 0, 0);

  return canvas.toDataURL('image/png');
}

/** A colour token of styles.css' `:root`, for what a canvas draws (a canvas can't take var()). */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'gray';

/** A step's caption drawn across the top of a frame, as the player shows it. */
function drawCaption(context: CanvasRenderingContext2D, x: number, width: number, text: string) {
  const size = Math.max(12, Math.round(width / 26));
  const pad = Math.round(size * 0.7);

  context.font = `600 ${size}px Inter, system-ui, sans-serif`;
  context.globalAlpha = 0.88;
  context.fillStyle = token('--console-bg');
  context.fillRect(x + pad, pad, width - pad * 2, size + pad * 1.4);
  context.globalAlpha = 1;
  context.fillStyle = token('--text');
  context.textBaseline = 'middle';
  context.fillText(text, x + pad * 1.6, pad + (size + pad * 1.4) / 2, width - pad * 3.2);
}

/** A tap's ring, in the accent colour the player draws it in. */
function drawTap(context: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  context.strokeStyle = token('--accent');
  context.lineWidth = Math.max(3, 6 * scale);
  context.beginPath();
  context.arc(x, y, Math.max(14, 44 * scale), 0, Math.PI * 2);
  context.stroke();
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

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (found) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[found] ?? found);

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function RecordingPlayer(props: RecordingPlayerProps) {
  const { parts, steps, name, onSaveFrame, onReveal, title, back, onOpenCaptures, siblings, shots, kept, onKeep } = props;
  const video = useRef<HTMLVideoElement>(null);
  const [durations, setDurations] = useState<readonly number[] | null>(null);
  const [part, setPart] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof Speeds)[number]>(1);
  const [captions, setCaptions] = useState(true);
  const [taps, setTaps] = useState(true);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [note, setNote] = useState<{ text: string; file?: string; problem?: boolean } | null>(null);
  const [failed, setFailed] = useState(false);

  // Each part's length, read once from its metadata, so the timeline is whole from the start.
  useEffect(() => {
    let current = true;

    setDurations(null);
    void probeDurations(parts).then((found) => current && setDurations(found));

    return () => {
      current = false;
    };
  }, [parts]);

  const layout = useMemo(() => layOut(parts, durations ?? []), [parts, durations]);
  const total = layout.reduce((most, each) => Math.max(most, each.offset + each.duration), 0);
  const offsets = useMemo(() => offsetsOf(parts, steps), [parts, steps]);
  const currentStep = stepAt(offsets, now);
  const hasTaps = steps.some((step) => step.x !== undefined && step.y !== undefined);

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
      setPart(0);
      setNow(0);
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

  const say = async (work: () => Promise<{ text: string; file?: string } | void>) => {
    try {
      const said = await work();

      setNote(said ?? null);
    } catch (error) {
      setNote({ text: (error as Error).message, problem: true });
    }
  };

  const saveFrame = () =>
    say(async () => {
      const element = video.current;

      if (!element || element.videoWidth === 0) {
        return;
      }

      const png = (await pngOf(element)).replace(/^data:image\/png;base64,/, '');
      const label = currentStep >= 0 ? `${fileName(name)}-step-${currentStep + 1}` : fileName(name);
      const file = await onSaveFrame(png, label);

      return { text: t('player.savedFrame', { file: shortName(file) }), file };
    });

  if (parts.length === 0 || failed) {
    return <p className="muted small">{t('player.noVideo')}</p>;
  }

  const caption = currentStep >= 0 ? steps[currentStep] : undefined;
  const tap = taps && caption && caption.x !== undefined && caption.y !== undefined && now - (offsets[currentStep] ?? 0) < TapMs && size ? caption : undefined;
  const named = shots ?? [];
  const otherDevices = (siblings ?? []).filter((each) => !each.current);
  const meta = [
    total > 0 ? clock(total) : undefined,
    size ? `${size.width}×${size.height}` : undefined,
    t('player.stepsCount', { count: steps.length }),
    shots ? t('player.namedCount', { count: named.length }) : undefined,
  ].filter(Boolean);

  return (
    <div className="player-page">
      <header className="player-head">
        {back ? (
          <button type="button" className="link small" onClick={back.onClick}>
            ← {back.label}
          </button>
        ) : null}
        <h2>{t('player.heading', { name: title ?? name })}</h2>
        {siblings && siblings.length > 1 ? (
          <div className="fx-seg" role="group" aria-label={t('player.device')}>
            {siblings.map((each) => (
              <button key={each.label} type="button" aria-pressed={each.current === true} className={each.current ? 'active' : undefined} onClick={() => !each.current && each.load()}>
                {each.label}
              </button>
            ))}
          </div>
        ) : null}
        <span className="muted small">{meta.join(' · ')}</span>
        <span className="spacer" />
        {onOpenCaptures ? (
          <button type="button" className="link small" onClick={onOpenCaptures}>
            {t('player.allCaptures')} →
          </button>
        ) : null}
      </header>

      <div className="player">
        <section className="player-left" aria-label={t('player.title')}>
          <div className="player-main">
            <div className="player-phone">
              <span className="player-screen">
                <video
                  ref={video}
                  className="player-video"
                  crossOrigin="anonymous"
                  playsInline
                  onTimeUpdate={onTime}
                  onLoadedMetadata={(event) => setSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={onEnded}
                  onError={() => setFailed(true)}
                  onClick={toggle}
                />
                {tap && size ? <span className="player-tap" style={{ left: `${((tap.x ?? 0) / size.width) * 100}%`, top: `${((tap.y ?? 0) / size.height) * 100}%` }} /> : null}
                {captions && caption ? (
                  <span className={`player-caption step-${caption.retried ? 'retried' : (caption.status ?? 'other')}`}>
                    <strong>{t('player.stepAt', { number: currentStep + 1 })}</strong> · {caption.label}
                  </span>
                ) : null}
              </span>
            </div>

            <div className="player-steps">
              <div className="player-label">{t('player.steps')}</div>
              {steps.length === 0 ? (
                <p className="muted small">{t('player.noSteps')}</p>
              ) : (
                <ol>
                  {steps.map((step, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className={['player-step', index === currentStep ? 'current' : undefined, step.retried ? 'step-retried' : `step-${step.status ?? 'other'}`].filter(Boolean).join(' ')}
                        onClick={() => void seek(offsets[index] ?? 0)}
                      >
                        <span className="mono player-step-at">{clock(offsets[index] ?? 0)}</span>
                        <span className="player-step-label">
                          {step.flow && (index === 0 || steps[index - 1]?.flow !== step.flow) && new Set(steps.map((each) => each.flow)).size > 1 ? <span className="player-step-flow">{step.flow}</span> : null}
                          {step.label}
                          {step.retried ? ` · ${t('player.retried')}` : ''}
                        </span>
                        {step.shot ? <span className="player-step-shot">{t('player.screenshotMark')}</span> : null}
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
                <span
                  key={index}
                  className={`player-mark step-${steps[index]?.retried ? 'retried' : (steps[index]?.status ?? 'other')}`}
                  style={{ left: total > 0 ? `${(offset / total) * 100}%` : 0 }}
                />
              ))}
              <span className="player-head-dot" style={{ left: total > 0 ? `${(now / total) * 100}%` : 0 }} />
            </div>
            <div className="player-buttons">
              <IconButton label={t('player.previous')} path={Shapes.previous} disabled={currentStep <= 0} onClick={() => void seek(offsets[Math.max(0, currentStep - 1)] ?? 0)} />
              <IconButton tone="primary" label={playing ? t('player.pause') : t('player.play')} path={playing ? Shapes.pause : Glyphs.run} onClick={toggle} />
              <IconButton label={t('player.next')} path={Shapes.next} disabled={currentStep >= steps.length - 1} onClick={() => void seek(offsets[currentStep + 1] ?? total)} />
              <span className="mono small player-clock">
                {clock(now)} / {clock(total)}
              </span>
              <span className="spacer" />
              <label className="player-check small">
                <input type="checkbox" checked={captions} onChange={(event) => setCaptions(event.target.checked)} />
                {t('player.captions')}
              </label>
              <label className="player-check small" data-tip={t('player.taps')} data-tip-hint={hasTaps ? undefined : t('player.tapsNone')}>
                <input type="checkbox" checked={taps && hasTaps} disabled={!hasTaps} onChange={(event) => setTaps(event.target.checked)} />
                {t('player.taps')}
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
              <IconButton label={t('player.saveFrame')} hint={t('player.saveFrameHint')} path={Glyphs.camera} onClick={() => void saveFrame()} />
            </div>
            {note ? <Said note={note} onReveal={onReveal} /> : null}
          </div>

          <Screenshots {...props} layout={layout} total={total} offsets={offsets} otherDevices={otherDevices} />
        </section>

        <Walkthrough {...props} layout={layout} total={total} offsets={offsets} otherDevices={otherDevices} kept={kept} onKeep={onKeep} />
      </div>
    </div>
  );
}

function Said({ note, onReveal }: { readonly note: { text: string; file?: string; problem?: boolean }; readonly onReveal?: ((file: string) => void) | undefined }) {
  return (
    <p className={note.problem ? 'problem small' : 'small'}>
      {note.text}{' '}
      {note.file && onReveal ? (
        <button type="button" className="link" onClick={() => onReveal(note.file as string)}>
          {t('walkthrough.show')}
        </button>
      ) : null}
    </p>
  );
}

interface Inner {
  readonly layout: readonly Laid[];
  readonly total: number;
  readonly offsets: readonly number[];
  readonly otherDevices: readonly PlayerSibling[];
}

type ShotsView = 'named' | 'steps' | 'devices';

/** A shot from a step's frame: its thumbnail, and where on the timeline it was cut, for the full-size copy. */
interface Frame extends PlayerShot {
  readonly frameAt?: number;
}

function Screenshots({ steps, name, shots, stepShots, shotsFolder, onSaveShots, onSaveFrame, onReveal, layout, total, offsets, otherDevices }: RecordingPlayerProps & Inner) {
  const named = shots ?? [];
  const deviceShots = otherDevices.flatMap((each) => (each.shots ?? []).map((shot) => ({ ...shot, device: shot.device ?? each.label })));
  const [view, setView] = useState<ShotsView>(named.length > 0 ? 'named' : 'steps');
  const [frames, setFrames] = useState<readonly Frame[] | null>(stepShots ?? null);
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; file?: string; problem?: boolean } | null>(null);

  useEffect(() => setFrames(stepShots ?? null), [stepShots, layout]);

  // A step's frame, cut from the video once Every step is asked for: a thumbnail each, the full size on Copy or Save.
  useEffect(() => {
    if (view !== 'steps' || frames !== null || total === 0 || steps.length === 0) {
      return;
    }

    let current = true;

    void (async () => {
      const source = sourceVideo();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      const cut: Frame[] = [];

      for (let index = 0; index < steps.length && current && context; index += 1) {
        const at = stepPictureAt(offsets, index, total);
        const place = locate(layout, at);
        const laid = layout[place.index];

        if (!laid) {
          continue;
        }

        await seekVideo(source, laid.url, place.seconds);

        const scale = Math.min(1, 400 / Math.max(1, source.videoHeight));

        canvas.width = Math.round(source.videoWidth * scale);
        canvas.height = Math.round(source.videoHeight * scale);
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        cut.push({ name: `${String(index + 1).padStart(2, '0')}-${fileName(steps[index]?.label ?? '')}`.slice(0, 60), url: canvas.toDataURL('image/jpeg', 0.8), at: steps[index]?.at, frameAt: at });
      }

      if (current) {
        setFrames(cut);
      }
    })().catch(() => current && setFrames([]));

    return () => {
      current = false;
    };
  }, [view, frames, layout, total, offsets, steps]);

  const list: readonly Frame[] = view === 'named' ? named : view === 'steps' ? (frames ?? []) : deviceShots;
  const picked = list[chosen] ?? list[0];

  /** The full-size PNG of a shot: its file, or its frame cut again from the video at full size. */
  const fullPng = async (shot: Frame): Promise<string> => {
    if (shot.frameAt === undefined) {
      return pngOf(shot.url);
    }

    const source = sourceVideo();
    const place = locate(layout, shot.frameAt);

    await seekVideo(source, layout[place.index]!.url, place.seconds);

    return pngOf(source);
  };

  const act = async (work: () => Promise<{ text: string; file?: string } | void>) => {
    setBusy(true);

    try {
      setNote((await work()) ?? null);
    } catch (error) {
      setNote({ text: (error as Error).message, problem: true });
    } finally {
      setBusy(false);
    }
  };

  const copy = () =>
    act(async () => {
      if (!picked) {
        return;
      }

      await window.fluxon.tests.copyImage(await fullPng(picked));

      return { text: t('shots.copied', { name: picked.name }) };
    });

  const saveSteps = () =>
    act(async () => {
      let last = '';

      for (const shot of frames ?? []) {
        last = await onSaveFrame((await fullPng(shot)).replace(/^data:image\/png;base64,/, ''), `${fileName(name)}-${shot.name}`);
      }

      return last ? { text: t('shots.savedSteps', { count: frames?.length ?? 0 }), file: last } : undefined;
    });

  const stepOf = (shot: Frame) => {
    const index = shot.at !== undefined ? steps.findIndex((step) => step.at === shot.at) : steps.findIndex((step) => step.shot === shot.name);

    return index;
  };

  return (
    <section className="player-shots" aria-label={t('shots.title')}>
      <div className="player-shots-head">
        <h3>{t('shots.title')}</h3>
        <div className="fx-seg" role="group" aria-label={t('shots.which')}>
          <button type="button" aria-pressed={view === 'named'} className={view === 'named' ? 'active' : undefined} disabled={named.length === 0} onClick={() => setView('named')}>
            {t('shots.named', { count: named.length })}
          </button>
          <button type="button" aria-pressed={view === 'steps'} className={view === 'steps' ? 'active' : undefined} disabled={steps.length === 0} onClick={() => setView('steps')}>
            {t('shots.steps', { count: stepShots?.length ?? steps.length })}
          </button>
          {otherDevices.length > 0 ? (
            <button type="button" aria-pressed={view === 'devices'} className={view === 'devices' ? 'active' : undefined} onClick={() => setView('devices')}>
              {t('shots.devices', { count: named.length + deviceShots.length })}
            </button>
          ) : null}
        </div>
        <span className="spacer" />
        <IconButton showLabel label={t('shots.copy')} hint={t('shots.copyHint')} path={Glyphs.copy} disabled={!picked || busy} onClick={() => void copy()} />
        {view === 'steps' ? (
          <IconButton showLabel tone="primary" label={t('shots.saveSteps')} hint={t('shots.saveStepsHint')} path={Glyphs.save} disabled={!frames?.length || busy} spinning={busy} onClick={() => void saveSteps()} />
        ) : onSaveShots ? (
          <IconButton
            showLabel
            tone="primary"
            label={shotsFolder !== undefined ? t('shots.saveTo', { folder: shotsFolder }) : t('shots.saveToChosen')}
            hint={t('shots.saveHint')}
            path={Glyphs.save}
            disabled={named.length === 0}
            onClick={() => onSaveShots(shotsFolder === undefined)}
          />
        ) : null}
      </div>
      {view === 'steps' && frames === null ? (
        <p className="muted small">{t('shots.cutting')}</p>
      ) : list.length === 0 ? (
        <p className="muted small">{t(view === 'named' ? 'shots.noneNamed' : 'shots.none')}</p>
      ) : (
        <ul className="player-shot-grid">
          {list.map((shot, index) => {
            const step = stepOf(shot);

            return (
              <li key={`${shot.device ?? ''}${shot.name}${index}`}>
                <button type="button" className={shot === picked ? 'player-shot chosen' : 'player-shot'} aria-pressed={shot === picked} onClick={() => setChosen(index)}>
                  <span className="player-shot-picture">
                    <img src={shot.url} alt={shot.name} loading="lazy" />
                  </span>
                  <span className="player-shot-name">{shot.name}</span>
                  <span className="muted">{[shot.device, step >= 0 ? t('shots.stepAt', { number: step + 1, time: clock(offsets[step] ?? 0) }) : undefined].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {note ? <Said note={note} onReveal={onReveal} /> : null}
      <p className="muted small">{view === 'steps' ? t('shots.stepsNote') : t('shots.note', { folder: shotsFolder ?? t('shots.yourFolder') })}</p>
    </section>
  );
}

type Format = 'video' | 'gif' | 'page';

/** One device's recording as a walkthrough draws it. */
interface Track {
  readonly layout: readonly Laid[];
  readonly offsets: readonly number[];
  readonly steps: readonly PlayerStep[];
  readonly stretches: readonly (readonly [number, number])[];
  readonly length: number;
  readonly video: HTMLVideoElement;
}

function Walkthrough({
  layout,
  total,
  steps,
  offsets,
  name,
  onSaveWalkthrough: save,
  onReveal,
  otherDevices,
  kept,
  onKeep,
}: RecordingPlayerProps & Inner) {
  const [format, setFormat] = useState<Format>('video');
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(Math.max(0, steps.length - 1));
  const [shorten, setShorten] = useState(true);
  const [skipRetry, setSkipRetry] = useState(false);
  const [sideBySide, setSideBySide] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [made, setMade] = useState<{ text: string; file?: string; problem?: boolean } | null>(null);
  const stop = useRef(false);
  const retried = steps.map((step) => step.retried === true);
  const anyRetry = retried.some(Boolean);
  const others = otherDevices.filter((each) => each.parts && each.parts.length > 0);
  const together = sideBySide && others.length > 0 && format !== 'page';

  useEffect(() => {
    setFrom(0);
    setTo(Math.max(0, steps.length - 1));
  }, [steps.length]);

  const cut = (laidOffsets: readonly number[], end: number, flags: readonly boolean[], count: number) =>
    count > 0 ? cutStretches(laidOffsets, Math.min(from, count - 1), Math.min(to, count - 1), end, shorten, skipRetry ? flags : []) : [[0, end] as [number, number]];

  const stretches = cut(offsets, total, retried, steps.length);
  const length = playLength(stretches);
  const whole = steps.length > 0 ? (offsets[to + 1] ?? total) - (offsets[from] ?? 0) : total;

  /** Each device's track: this one, and with side by side the others, each through its own steps. */
  const tracks = async (): Promise<Track[]> => {
    const mine: Track = { layout, offsets, steps, stretches, length, video: sourceVideo() };

    if (!together) {
      return [mine];
    }

    const theirs = await Promise.all(
      others.map(async (other): Promise<Track> => {
        const otherParts = other.parts ?? [];
        const otherSteps = other.steps ?? [];
        const laid = layOut(otherParts, await probeDurations(otherParts));
        const end = laid.reduce((most, each) => Math.max(most, each.offset + each.duration), 0);
        const otherOffsets = offsetsOf(otherParts, otherSteps);
        const otherStretches = cut(otherOffsets, end, otherSteps.map((step) => step.retried === true), otherSteps.length);

        return { layout: laid, offsets: otherOffsets, steps: otherSteps, stretches: otherStretches, length: playLength(otherStretches), video: sourceVideo() };
      }),
    );

    return [mine, ...theirs];
  };

  /** A canvas laid out for the tracks, each scaled to one height and side by side. */
  const stage = async (all: Track[], maxWidth: number) => {
    for (const track of all) {
      const first = track.layout[0];

      if (first) {
        await seekVideo(track.video, first.url, 0);
      }
    }

    const gap = all.length > 1 ? 16 : 0;
    const height = Math.min(...all.map((track) => track.video.videoHeight || 1));
    const widths = all.map((track) => ((track.video.videoWidth || 1) * height) / (track.video.videoHeight || 1));
    const scale = Math.min(1, (maxWidth - gap * (all.length - 1)) / widths.reduce((sum, each) => sum + each, 0));
    const canvas = document.createElement('canvas');
    const columns = widths.map((width, index) => ({ x: Math.round(widths.slice(0, index).reduce((sum, each) => sum + each * scale + gap, 0)), width: Math.round(width * scale) }));

    canvas.width = Math.round(widths.reduce((sum, each) => sum + each * scale, 0) + gap * (all.length - 1));
    canvas.height = Math.round(height * scale);

    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error(t('walkthrough.noCanvas'));
    }

    // Draws every track at its own place on its timeline.
    const draw = (positions: readonly (number | null)[]) => {
      context.fillStyle = token('--console-bg');
      context.fillRect(0, 0, canvas.width, canvas.height);

      all.forEach((track, index) => {
        const column = columns[index]!;

        context.drawImage(track.video, column.x, 0, column.width, canvas.height);

        const at = positions[index] ?? track.stretches.at(-1)?.[1] ?? 0;
        const step = stepAt(track.offsets, at);
        const shown = track.steps[step];

        if (shown && step >= 0) {
          drawCaption(context, column.x, column.width, `${t('player.stepAt', { number: step + 1 })} · ${shown.label}`);

          if (shown.x !== undefined && shown.y !== undefined && at - (track.offsets[step] ?? 0) < TapMs) {
            const factor = column.width / (track.video.videoWidth || 1);

            drawTap(context, column.x + shown.x * factor, shown.y * factor, factor);
          }
        }
      });
    };

    return { canvas, context, draw };
  };

  /** Where a track's video should be at `elapsed` into the walkthrough; null once it's played its part. */
  const targetOf = (track: Track, elapsed: number) => positionAt(track.stretches, elapsed);

  const onTrack = (track: Track) => {
    const where = track.video.dataset['part'];
    const laid = track.layout.find((each) => each.url === where);

    return laid ? laid.offset + track.video.currentTime * 1000 : -Infinity;
  };

  const reachable = (track: Track, target: number) => {
    const place = locate(track.layout, target);

    return (track.layout[place.index]?.offset ?? 0) + place.seconds * 1000;
  };

  const makeVideo = async () => {
    const all = await tracks();
    const { canvas, draw } = await stage(all, 1920);
    const { mime, extension } = recorderType();
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    const chunks: Blob[] = [];
    const longest = Math.max(...all.map((track) => track.length));

    recorder.ondataavailable = (event) => event.data.size > 0 && chunks.push(event.data);

    const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    let start = performance.now();

    recorder.start(500);

    for (;;) {
      if (stop.current) {
        break;
      }

      const elapsed = performance.now() - start;

      if (elapsed >= longest) {
        break;
      }

      const targets = all.map((track) => targetOf(track, elapsed));
      // A track off its place (a cut, a part's end, drift) is put back with the recorder paused, so the cut doesn't show.
      // Compared with where the video can be: a time between two parts is the earlier part's end.
      const off = all.filter((track, index) => targets[index] !== null && Math.abs(onTrack(track) - reachable(track, targets[index] as number)) > 400);

      if (off.length > 0) {
        const paused = performance.now();

        recorder.pause();
        all.forEach((track) => track.video.pause());
        await Promise.all(
          off.map((track) => {
            const place = locate(track.layout, targets[all.indexOf(track)] as number);

            return seekVideo(track.video, track.layout[place.index]!.url, place.seconds);
          }),
        );
        draw(targets);
        await Promise.all(all.filter((_, index) => targets[index] !== null).map((track) => track.video.play()));
        start += performance.now() - paused;
        recorder.resume();
        continue;
      }

      all.forEach((track, index) => {
        if (targets[index] === null) {
          track.video.pause();
        } else if (track.video.paused) {
          void track.video.play();
        }
      });
      draw(targets);
      setProgress(Math.min(99, Math.round((elapsed / longest) * 100)));
      await nextFrame();
    }

    all.forEach((track) => track.video.pause());
    recorder.stop();
    await done;

    if (stop.current) {
      return;
    }

    const bytes = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer());
    const file = await save(bytes, extension, `${fileName(name)}-walkthrough`);

    setMade({ text: t('walkthrough.made', { file: shortName(file) }), file });
  };

  const makeGif = async () => {
    const all = await tracks();
    const { canvas, context, draw } = await stage(all, 480 * all.length);
    const longest = Math.min(GifMaxMs, Math.max(...all.map((track) => track.length)));
    const times = sampleTimes([[0, longest]], GifFrameMs);
    const gif = new GifWriter(canvas.width, canvas.height);

    for (const [index, elapsed] of times.entries()) {
      if (stop.current) {
        return;
      }

      const targets = all.map((track) => targetOf(track, elapsed));

      await Promise.all(
        all.map((track, at) => {
          const target = targets[at];

          if (target === null || target === undefined) {
            return undefined;
          }

          const place = locate(track.layout, target);

          return seekVideo(track.video, track.layout[place.index]!.url, place.seconds);
        }),
      );
      draw(targets);
      gif.frame(context.getImageData(0, 0, canvas.width, canvas.height).data, GifFrameMs);
      setProgress(Math.min(99, Math.round(((index + 1) / times.length) * 100)));

      // Let the window breathe between frames: encoding is on this thread.
      if (index % 5 === 4) {
        await nextFrame();
      }
    }

    const file = await save(gif.finish(), 'gif', `${fileName(name)}-walkthrough`);

    setMade({ text: t('walkthrough.made', { file: shortName(file) }), file });
  };

  const makePage = async () => {
    const source = sourceVideo();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const sections: string[] = [];
    const chosen = steps.slice(from, to + 1);

    for (const [index, step] of chosen.entries()) {
      if (stop.current || !context) {
        break;
      }

      const at = from + index;

      if (skipRetry && step.retried) {
        continue;
      }

      const place = locate(layout, stepPictureAt(offsets, at, total));
      const laid = layout[place.index]!;

      await seekVideo(source, laid.url, place.seconds);

      const scale = Math.min(1, 900 / Math.max(source.videoWidth, source.videoHeight));

      canvas.width = Math.round(source.videoWidth * scale);
      canvas.height = Math.round(source.videoHeight * scale);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);

      if (step.x !== undefined && step.y !== undefined) {
        drawTap(context, step.x * scale, step.y * scale, scale);
      }

      sections.push(
        `<section><img src="${canvas.toDataURL('image/jpeg', 0.85)}" alt=""><div><p class="n">${escapeHtml(t('player.stepAt', { number: at + 1 }))}</p><p>${escapeHtml(step.label)}</p></div></section>`,
      );
      setProgress(Math.round(((index + 1) / chosen.length) * 100));
    }

    if (stop.current) {
      return;
    }

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(name)}</title><style>body{margin:0;padding:32px;font-family:system-ui,sans-serif;background:#f6f8f9;color:#111}h1{font-size:22px}section{display:flex;gap:24px;align-items:flex-start;padding:16px 0;border-top:1px solid #dde3e6}img{width:240px;border-radius:12px;border:1px solid #ccd5d9}.n{color:#5b6b72;font-size:13px;margin:0 0 4px}p{margin:0;font-size:16px}@media print{section{break-inside:avoid}}</style></head><body><h1>${escapeHtml(name)}</h1>${sections.join('')}</body></html>`;
    const file = await save(new TextEncoder().encode(html), 'html', `${fileName(name)}-steps`);

    setMade({ text: t('walkthrough.made', { file: shortName(file) }), file });
  };

  const make = async () => {
    stop.current = false;
    setMade(null);
    setProgress(0);

    try {
      await (format === 'video' ? makeVideo() : format === 'gif' ? makeGif() : makePage());
    } catch (error) {
      setMade({ text: (error as Error).message, problem: true });
    } finally {
      setProgress(null);
    }
  };

  const estimate = format === 'page' ? t('walkthrough.pages', { count: Math.max(0, to - from + 1 - (skipRetry ? retried.slice(from, to + 1).filter(Boolean).length : 0)) }) : t('walkthrough.length', { from: clock(whole), to: clock(format === 'gif' ? Math.min(GifMaxMs, length) : length) });

  return (
    <aside className="walkthrough" aria-label={t('walkthrough.title')}>
      <div>
        <h3>{t('walkthrough.title')}</h3>
        <p className="muted small">{t('walkthrough.intro')}</p>
      </div>
      <fieldset>
        <legend className="player-label">{t('walkthrough.as')}</legend>
        {(['video', 'gif', 'page'] as const).map((each) => (
          <label key={each} className="walkthrough-choice">
            <input type="radio" name="walkthrough-format" checked={format === each} onChange={() => setFormat(each)} />
            <span>
              {t(`walkthrough.${each}`)}
              <span className="muted small">{t(`walkthrough.${each}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend className="player-label">{t('walkthrough.cut')}</legend>
        {steps.length > 0 ? (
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
        ) : null}
        <label className="player-check" data-tip={t('walkthrough.shorten')} data-tip-hint={format === 'page' ? t('walkthrough.notForPage') : undefined}>
          <input type="checkbox" checked={shorten && format !== 'page'} disabled={format === 'page'} onChange={(event) => setShorten(event.target.checked)} />
          {t('walkthrough.shorten')}
        </label>
        <label className="player-check" data-tip={t('walkthrough.skipRetry')} data-tip-hint={anyRetry ? t('walkthrough.skipRetryHint') : t('walkthrough.noRetry')}>
          <input type="checkbox" checked={skipRetry && anyRetry} disabled={!anyRetry} onChange={(event) => setSkipRetry(event.target.checked)} />
          {t('walkthrough.skipRetry')}
        </label>
        <label
          className="player-check"
          data-tip={t('walkthrough.sideBySide', { count: others.length + 1 })}
          data-tip-hint={others.length === 0 ? t('walkthrough.sideBySideNone') : format === 'page' ? t('walkthrough.notForPage') : t('walkthrough.sideBySideHint')}
        >
          <input type="checkbox" checked={together} disabled={others.length === 0 || format === 'page'} onChange={(event) => setSideBySide(event.target.checked)} />
          {t('walkthrough.sideBySide', { count: others.length + 1 })}
        </label>
      </fieldset>
      <p className="walkthrough-length small">
        {estimate} · {t('walkthrough.savedTo')}
      </p>
      {format === 'gif' && length > GifMaxMs ? <p className="muted small">{t('walkthrough.gifLimit', { time: clock(GifMaxMs) })}</p> : null}
      <div className="walkthrough-foot">
        {progress === null ? (
          <IconButton
            showLabel
            tone="primary"
            label={t('walkthrough.make')}
            hint={format === 'video' ? t('walkthrough.realTime') : format === 'gif' ? t('walkthrough.gifTime') : undefined}
            path={Glyphs.run}
            disabled={total === 0}
            onClick={() => void make()}
          />
        ) : (
          <div className="walkthrough-busy">
            <span className="small">{t('walkthrough.making', { percent: progress })}</span>
            <IconButton label={t('walkthrough.cancel')} path={Glyphs.stop} onClick={() => (stop.current = true)} />
          </div>
        )}
        {made ? <Said note={made} onReveal={onReveal} /> : null}
        {onKeep ? (
          <>
            <IconButton showLabel label={kept ? t('walkthrough.kept') : t('walkthrough.keep')} hint={t('walkthrough.keepHint', { days: KeepDays })} path={Glyphs.pushpin} pressed={kept === true} onClick={() => onKeep(!kept)} />
            <p className="muted small">{t('walkthrough.keepNote', { days: KeepDays })}</p>
          </>
        ) : null}
      </div>
    </aside>
  );
}
