import { useEffect, useRef, useState } from 'react';

import type { Device } from '../../shared/types.ts';

/** How often the window asks which way the chosen device is turned. */
const TurnPollMs = 3_000;

/**
 * Which way the chosen device's screen is turned (2026-12-15), asked every few seconds while
 * the window is shown, so a device turned by hand, or from the emulator's or Simulator's own
 * window, redraws: `onTurned` fires when the rotation changes, and gets a fresh screenshot.
 * Returns how far the screenshot must be turned clockwise to look as the device does, which is
 * only ever non-zero for a simulator (its screenshot never turns).
 */
export function useScreenTurn(device: Device | null, enabled: boolean, onTurned: () => void): number {
  const [turn, setTurn] = useState(0);
  const last = useRef<number | null>(null);
  const turned = useRef(onTurned);

  turned.current = onTurned;

  useEffect(() => {
    last.current = null;
    setTurn(0);

    if (!device || !enabled) {
      return;
    }

    let stopped = false;
    let asking = false;

    const ask = async () => {
      if (asking || document.hidden) {
        return;
      }

      asking = true;

      try {
        const now = await window.fluxon.devices.orientation(device.id);

        if (stopped || !now) {
          return;
        }

        setTurn(now.turn);

        if (last.current !== null && last.current !== now.rotation) {
          turned.current();
        }

        last.current = now.rotation;
      } catch {
        // A device going away mid-question: the list will say so.
      } finally {
        asking = false;
      }
    };

    void ask();

    const timer = setInterval(() => void ask(), TurnPollMs);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [device?.id, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  return turn;
}

/**
 * The screenshot as the device shows it: the PNG itself when it needs no turn, else drawn turned
 * on a canvas, so the frame, its size and its shape all follow from one ordinary picture.
 */
export function useTurnedPicture(png: string | null, turn: number): string | null {
  const plain = png ? `data:image/png;base64,${png}` : null;
  const [turned, setTurned] = useState<string | null>(null);

  useEffect(() => {
    if (!plain || turn % 4 === 0) {
      return;
    }

    let stopped = false;
    let made: string | null = null;

    void turnedCanvas(plain, turn).then((canvas) =>
      canvas?.toBlob((blob) => {
        if (blob && !stopped) {
          made = URL.createObjectURL(blob);
          setTurned(made);
        }
      }, 'image/png'),
    );

    return () => {
      stopped = true;

      if (made) {
        // Let the next picture draw first, so the frame never blinks empty.
        const old = made;

        setTimeout(() => URL.revokeObjectURL(old), 2_000);
      }
    };
  }, [plain, turn]);

  if (!plain) {
    return null;
  }

  if (turn % 4 === 0) {
    return plain;
  }

  // Until the turned copy is drawn, the last turned one stands in, never the sideways picture.
  return turned;
}

/** The picture drawn turned `turn` quarter turns clockwise on a canvas of the turned size. */
async function turnedCanvas(source: string, turn: number): Promise<HTMLCanvasElement | null> {
  const image = new Image();

  image.src = source;
  await image.decode();

  const sideways = turn % 2 === 1;
  const canvas = document.createElement('canvas');

  canvas.width = sideways ? image.naturalHeight : image.naturalWidth;
  canvas.height = sideways ? image.naturalWidth : image.naturalHeight;

  const draw = canvas.getContext('2d');

  if (!draw) {
    return null;
  }

  draw.translate(canvas.width / 2, canvas.height / 2);
  draw.rotate((turn * Math.PI) / 2);
  draw.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);

  return canvas;
}

/**
 * A screenshot's PNG (base64) turned as the screen shows it, for saving: the captures library
 * keeps what was seen, not the simulator's sideways picture. The PNG itself when it needs no turn.
 */
export async function turnPng(png: string, turn: number): Promise<string> {
  if (turn % 4 === 0) {
    return png;
  }

  const canvas = await turnedCanvas(`data:image/png;base64,${png}`, turn);

  return canvas ? canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '') : png;
}
