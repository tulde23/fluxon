/**
 * A running device's screen, live (2026-12-11): a screenshot about once a second while its run
 * lasts, inside that device's lane, so a run on several devices shows each of them. Not a video
 * stream: Maestro is already recording, and a frame a second is enough to see where a flow is.
 * One request at a time per device, none while the window is hidden; slower when several run,
 * since on iOS each frame is an ssh round trip to the Mac that Maestro is driving.
 */
import { useEffect, useRef, useState } from 'react';

import type { Device } from '../../shared/types.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { t } from './shared.ts';

/** How often a running device's screen is read: once a second, slower when more are running. */
export function liveFrameMs(running: number): number {
  return running <= 2 ? 1000 : running <= 4 ? 2000 : 3000;
}

export function LiveScreen({ device, name, everyMs }: { readonly device: Device | undefined; readonly name: string; readonly everyMs: number }) {
  const [frame, setFrame] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const deviceId = device?.id;
  const every = useRef(everyMs);

  every.current = everyMs;

  useEffect(() => {
    if (!deviceId) {
      return;
    }

    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const next = () => {
      timer = setTimeout(() => void take(), every.current);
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
    <div className="tests-live-screen" aria-label={t('live.title', { device: name })}>
      {!device ? (
        <span className="muted small">{t('live.noDevice')}</span>
      ) : frame ? (
        <img src={`data:image/png;base64,${frame}`} alt={t('live.alt', { device: name })} />
      ) : problem ? (
        <span className="problem small">{problem}</span>
      ) : (
        <FluxSpinner size={20} />
      )}
      <span className="tests-live-badge" aria-hidden="true">
        <span className="tests-live-dot" />
        {t('live.badge')}
      </span>
    </div>
  );
}

/** What a running lane is doing now: the last thing Fluxon said it was doing (`fluxon: …`). */
export function phaseOf(lines: readonly string[]): string | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const found = /^fluxon:\s*(.+)$/.exec(lines[index]!.trim());

    if (found) {
      return found[1];
    }
  }

  return undefined;
}

/** Which of a flow's steps Maestro is on, from the step text its console gave (the lane's note). */
export function currentStep(steps: readonly string[], note: string | undefined): number {
  if (!note) {
    return -1;
  }

  const said = note.toLowerCase().trim();

  return steps.findIndex((step) => {
    const text = step.toLowerCase().trim();

    return text === said || said.includes(text) || text.includes(said);
  });
}
