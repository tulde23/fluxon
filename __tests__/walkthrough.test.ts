import { describe, expect, it } from 'vitest';

import { GifWriter, lzw, palette, quantize } from '../src/ui/gif.ts';
import { clock, cutStretches, groupByDay, playLength, positionAt, sampleTimes, stepPictureAt } from '../src/ui/walkthrough.ts';

/** GIF's LZW decoder, as a viewer reads it: the encoder must round-trip through it. */
function unlzw(data: Uint8Array): number[] {
  const clear = 256;
  const end = 257;
  let codeSize = 9;
  let table: number[][] = [];
  const out: number[] = [];
  let bits = 0;
  let buffer = 0;
  let at = 0;
  let previous: number[] | null = null;
  const fresh = () => {
    table = Array.from({ length: 258 }, (_, index) => (index < 256 ? [index] : []));
    codeSize = 9;
    previous = null;
  };

  fresh();

  for (;;) {
    while (bits < codeSize && at < data.length) {
      buffer |= data[at]! << bits;
      bits += 8;
      at += 1;
    }

    if (bits < codeSize) {
      break;
    }

    const code = buffer & ((1 << codeSize) - 1);

    buffer >>>= codeSize;
    bits -= codeSize;

    if (code === clear) {
      fresh();
      continue;
    }

    if (code === end) {
      break;
    }

    let entry: number[];

    if (code < table.length) {
      entry = table[code]!;
    } else if (previous) {
      entry = [...previous, previous[0]!];
    } else {
      throw new Error('bad code');
    }

    out.push(...entry);

    if (previous && table.length < 4096) {
      table.push([...previous, entry[0]!]);

      if (table.length === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
    }

    previous = entry;
  }

  return out;
}

describe('the GIF encoder', () => {
  it('round-trips LZW, through a full table and its clear', () => {
    const noise = Uint8Array.from({ length: 60_000 }, (_, index) => (index * 7919 + (index >> 3) * 31) % 251);
    const flat = new Uint8Array(5_000).fill(9);

    expect(unlzw(lzw(noise))).toEqual([...noise]);
    expect(unlzw(lzw(flat))).toEqual([...flat]);
    expect(unlzw(lzw(Uint8Array.of(4)))).toEqual([4]);
  });

  it('maps colours into its palette, and writes a file a viewer accepts', () => {
    const table = palette();
    const [white] = quantize(Uint8Array.of(255, 255, 255, 255), 1, 1);

    expect(table.length).toBe(768);
    expect([table[white! * 3], table[white! * 3 + 1], table[white! * 3 + 2]]).toEqual([255, 255, 255]);

    const gif = new GifWriter(2, 2);

    gif.frame(new Uint8Array(16).fill(128), 100);

    const file = gif.finish();

    expect(String.fromCharCode(...file.subarray(0, 6))).toBe('GIF89a');
    expect(file[6]).toBe(2);
    expect(file.at(-1)).toBe(0x3b);
  });
});

describe('a walkthrough cut', () => {
  it('keeps a second either side of a long wait, and joins what touches', () => {
    expect(cutStretches([0, 1_000, 6_000], 0, 2, 7_000, true)).toEqual([
      [0, 2_000],
      [5_000, 7_000],
    ]);
    expect(cutStretches([0, 1_000, 6_000], 1, 1, 7_000, false)).toEqual([[1_000, 6_000]]);
  });

  it('leaves out a retried step, from it to the next step', () => {
    const offsets = [0, 1_000, 2_000, 9_000];

    expect(cutStretches(offsets, 0, 3, 10_000, false, [false, false, true, false])).toEqual([
      [0, 2_000],
      [9_000, 10_000],
    ]);
    expect(playLength(cutStretches(offsets, 0, 3, 10_000, true, [false, false, true, false]))).toBe(3_000);
  });

  it('times a step’s picture and a GIF’s frames', () => {
    expect(stepPictureAt([0, 1_000, 9_000], 0, 10_000)).toBe(800);
    expect(stepPictureAt([0, 1_000, 9_000], 1, 10_000)).toBe(2_500);
    expect(sampleTimes([[0, 250], [1_000, 1_100]], 100)).toEqual([0, 100, 200, 1_000]);
    expect(clock(64_900)).toBe('1:04');
  });

  it('follows a walkthrough’s stretches through its cuts', () => {
    const stretches: [number, number][] = [[0, 2_000], [5_000, 7_000]];

    expect(positionAt(stretches, 500)).toBe(500);
    expect(positionAt(stretches, 2_500)).toBe(5_500);
    expect(positionAt(stretches, 4_000)).toBeNull();
  });
});

describe('the library’s days', () => {
  it('groups by local day, newest first: today, yesterday, then dates', () => {
    const now = new Date(2026, 11, 10, 12).getTime();
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
    const groups = groupByDay([{ at: at(10, 9) }, { at: at(8, 9) }, { at: at(9, 23) }, { at: at(10, 1) }], now);

    expect(groups.map((group) => group.day)).toEqual([{ kind: 'today' }, { kind: 'yesterday' }, { kind: 'date', date: '2026-12-08' }]);
    expect(groups[0]!.items).toHaveLength(2);
  });
});
