/**
 * The device a run is on, live (2026-12-11): a screenshot about once a second while the run
 * lasts, the step Maestro is on under it. Not a video stream: Maestro is already recording, and
 * a frame a second is enough to see where a flow is. One request at a time, none while the
 * window is hidden, and on iOS each frame is an ssh round trip, so never faster than this.
 */
import { useEffect, useRef, useState } from 'react';

import type { Device } from '../../shared/types.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { t } from './shared.ts';

export const LiveFrameMs = 1000;

/**
 * Which lane the screen follows: the pinned one while it is still running, else the running lane
 * whose log moved last, else the first running lane.
 */
export function followedLane(running: readonly string[], pinned: string | null, lastMoved: string | null): string | null {
  if (pinned && running.includes(pinned)) {
    return pinned;
  }

  if (lastMoved && running.includes(lastMoved)) {
    return lastMoved;
  }

  return running[0] ?? null;
}

export function LiveScreen({
  device,
  name,
  step,
  flow,
  pinned,
  canFollow,
  onFollow,
}: {
  readonly device: Device | undefined;
  readonly name: string;
  readonly step: string | undefined;
  readonly flow: string | undefined;
  readonly pinned: boolean;
  readonly canFollow: boolean;
  readonly onFollow: () => void;
}) {
  const [frame, setFrame] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const deviceId = device?.id;
  const shownFor = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!deviceId) {
      return;
    }

    // A different device starts blank rather than showing the last one's screen.
    if (shownFor.current !== deviceId) {
      shownFor.current = deviceId;
      setFrame(null);
      setProblem(null);
    }

    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const next = () => {
      timer = setTimeout(() => void take(), LiveFrameMs);
    };

    const take = async () => {
      if (!current) {
        return;
      }

      if (document.hidden) {
        next();

        return;
      }

      try {
        const png = await window.fluxon.devices.screenshot(deviceId);

        if (current) {
          setFrame(png);
          setProblem(null);
        }
      } catch (failed) {
        if (current) {
          setProblem(failed instanceof Error ? failed.message : String(failed));
        }
      }

      if (current) {
        next();
      }
    };

    void take();

    return () => {
      current = false;

      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [deviceId]);

  return (
    <aside className="tests-live" aria-label={t('live.title', { device: name })}>
      <header>
        <span className="tests-live-dot" aria-hidden="true" />
        <strong>{name}</strong>
        <span className="spacer" />
        {pinned && canFollow ? (
          <IconButton showLabel label={t('live.follow')} hint={t('live.followHint')} path={Glyphs.follow} onClick={onFollow} />
        ) : (
          <span className="muted small">{canFollow ? t('live.following') : ''}</span>
        )}
      </header>
      <div className="tests-live-screen">
        {!device ? (
          <span className="muted small">{t('live.noDevice')}</span>
        ) : frame ? (
          <img src={`data:image/png;base64,${frame}`} alt={t('live.alt', { device: name })} />
        ) : problem ? (
          <span className="problem small">{problem}</span>
        ) : (
          <FluxSpinner size={20} />
        )}
      </div>
      <p className="tests-live-step">
        {flow ? <span className="tests-live-flow">{flow}</span> : null}
        <span>{step ?? t('live.waiting')}</span>
      </p>
    </aside>
  );
}
