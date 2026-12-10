/**
 * A GIF encoder (2026-12-10), so a walkthrough can be a GIF for a pull request or a chat
 * without ffmpeg or a dependency. Frames go in one at a time as RGBA (a canvas's
 * `getImageData`) and are written straight away, so a long walkthrough never holds every frame.
 *
 * One fixed palette for every frame: 6 levels of red, 7 of green and 6 of blue (252 colours),
 * with a 4×4 ordered dither so a screen's gradients don't band. Screens are mostly flat colour
 * and text, which a fixed palette keeps steady from frame to frame, where a palette per frame
 * would flicker. LZW as GIF89a has it: 8-bit codes, a clear when the table is full at 4096.
 */

const Levels = { r: 6, g: 7, b: 6 } as const;

/** The palette as RGB triples, 256 entries (the last four black). */
export function palette(): Uint8Array {
  const table = new Uint8Array(256 * 3);
  let index = 0;

  for (let r = 0; r < Levels.r; r += 1) {
    for (let g = 0; g < Levels.g; g += 1) {
      for (let b = 0; b < Levels.b; b += 1) {
        table[index * 3] = Math.round((r * 255) / (Levels.r - 1));
        table[index * 3 + 1] = Math.round((g * 255) / (Levels.g - 1));
        table[index * 3 + 2] = Math.round((b * 255) / (Levels.b - 1));
        index += 1;
      }
    }
  }

  return table;
}

const Bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** RGBA pixels to palette indices, dithered. */
export function quantize(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const threshold = (Bayer[(y & 3) * 4 + (x & 3)]! + 0.5) / 16 - 0.5;
      const level = (value: number, steps: number) => Math.max(0, Math.min(steps - 1, Math.round((value / 255) * (steps - 1) + threshold)));
      const r = level(rgba[pixel * 4]!, Levels.r);
      const g = level(rgba[pixel * 4 + 1]!, Levels.g);
      const b = level(rgba[pixel * 4 + 2]!, Levels.b);

      out[pixel] = r * Levels.g * Levels.b + g * Levels.b + b;
    }
  }

  return out;
}

/** The dictionary, reused between frames: a code per (prefix, byte), -1 when none. */
const dictionary = new Int16Array(4096 * 256).fill(-1);

/** LZW-compresses palette indices as GIF has it (minimum code size 8). */
export function lzw(indices: Uint8Array): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  const minCodeSize = 8;
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = end + 1;
  const used: number[] = [];

  const write = (code: number) => {
    buffer |= code << bits;
    bits += codeSize;

    while (bits >= 8) {
      out.push(buffer & 0xff);
      buffer >>>= 8;
      bits -= 8;
    }
  };

  const reset = () => {
    for (const key of used) {
      dictionary[key] = -1;
    }

    used.length = 0;
  };

  reset();
  write(clear);

  if (indices.length === 0) {
    write(end);

    if (bits > 0) {
      out.push(buffer & 0xff);
    }

    return Uint8Array.from(out);
  }

  let prefix = indices[0]!;

  for (let index = 1; index < indices.length; index += 1) {
    const byte = indices[index]!;
    const key = prefix * 256 + byte;
    const found = dictionary[key]!;

    if (found >= 0) {
      prefix = found;
      continue;
    }

    write(prefix);

    if (next === 4096) {
      write(clear);
      reset();
      codeSize = minCodeSize + 1;
      next = end + 1;
    } else {
      if (next >= 1 << codeSize) {
        codeSize += 1;
      }

      dictionary[key] = next;
      used.push(key);
      next += 1;
    }

    prefix = byte;
  }

  write(prefix);
  write(end);

  if (bits > 0) {
    out.push(buffer & 0xff);
  }

  reset();

  return Uint8Array.from(out);
}

/** A GIF being written, a frame at a time. */
export class GifWriter {
  private readonly chunks: Uint8Array[] = [];

  readonly width: number;
  readonly height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;

    const head = [...'GIF89a'].map((char) => char.charCodeAt(0));
    const screen = [width & 0xff, width >> 8, height & 0xff, height >> 8, 0xf7, 0, 0];
    // Loop forever (NETSCAPE2.0).
    const loop = [0x21, 0xff, 0x0b, ...[...'NETSCAPE2.0'].map((char) => char.charCodeAt(0)), 0x03, 0x01, 0x00, 0x00, 0x00];

    this.chunks.push(Uint8Array.from(head), Uint8Array.from(screen), palette(), Uint8Array.from(loop));
  }

  /** A frame of RGBA pixels the GIF's size, shown for `delayMs`. */
  frame(rgba: Uint8Array | Uint8ClampedArray, delayMs: number): void {
    const delay = Math.max(2, Math.round(delayMs / 10));
    const control = [0x21, 0xf9, 0x04, 0x04, delay & 0xff, delay >> 8, 0x00, 0x00];
    const image = [0x2c, 0, 0, 0, 0, this.width & 0xff, this.width >> 8, this.height & 0xff, this.height >> 8, 0x00, 0x08];
    const data = lzw(quantize(rgba, this.width, this.height));
    const blocks = new Uint8Array(data.length + Math.ceil(data.length / 255) + 1);
    let at = 0;

    for (let start = 0; start < data.length; start += 255) {
      const piece = data.subarray(start, start + 255);

      blocks[at] = piece.length;
      blocks.set(piece, at + 1);
      at += piece.length + 1;
    }

    blocks[at] = 0;
    this.chunks.push(Uint8Array.from(control), Uint8Array.from(image), blocks);
  }

  /** The whole file. */
  finish(): Uint8Array {
    const parts = [...this.chunks, Uint8Array.of(0x3b)];
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;

    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }

    return out;
  }
}
