/**
 * Turning an MP4 without re-encoding it (2026-12-15): the video track's header (`tkhd`) holds a
 * display matrix, and players (Chromium, QuickTime, VLC) draw the frames through it, as they do a
 * phone's portrait video. A simulator records its screen never turned (`simctl io recordVideo`,
 * like its screenshot), so a recording of a sideways iPad is saved with this matrix set and plays
 * the way the iPad looked. Node built-ins only: the CLI runs it from source.
 */

/** A box's type and where its body runs, read from `at`; undefined at the end or on a broken size. */
function boxAt(data: Buffer, at: number, end: number): { type: string; body: number; next: number } | undefined {
  if (at + 8 > end) {
    return undefined;
  }

  let size = data.readUInt32BE(at);
  const type = data.toString('latin1', at + 4, at + 8);
  let body = at + 8;

  if (size === 1) {
    if (at + 16 > end) {
      return undefined;
    }

    size = Number(data.readBigUInt64BE(at + 8));
    body = at + 16;
  } else if (size === 0) {
    size = end - at;
  }

  if (size < body - at || at + size > end) {
    return undefined;
  }

  return { type, body, next: at + size };
}

function children(data: Buffer, from: number, end: number): { type: string; body: number; next: number }[] {
  const found: { type: string; body: number; next: number }[] = [];

  for (let at = from; at < end; ) {
    const box = boxAt(data, at, end);

    if (!box) {
      break;
    }

    found.push(box);
    at = box.next;
  }

  return found;
}

/** Where the video track's `tkhd` starts its body, or undefined when there is none. */
function videoHeader(data: Buffer): { body: number; version: number } | undefined {
  const moov = children(data, 0, data.length).find((box) => box.type === 'moov');

  if (!moov) {
    return undefined;
  }

  for (const trak of children(data, moov.body, moov.next).filter((box) => box.type === 'trak')) {
    const inside = children(data, trak.body, trak.next);
    const tkhd = inside.find((box) => box.type === 'tkhd');
    const mdia = inside.find((box) => box.type === 'mdia');
    const hdlr = mdia ? children(data, mdia.body, mdia.next).find((box) => box.type === 'hdlr') : undefined;

    // hdlr: version and flags (4), pre_defined (4), then the handler type.
    if (tkhd && hdlr && data.toString('latin1', hdlr.body + 8, hdlr.body + 12) === 'vide') {
      return { body: tkhd.body, version: data.readUInt8(tkhd.body) };
    }
  }

  return undefined;
}

/** Where the matrix sits in a tkhd body: after the times (4 or 8 bytes each), ids and volume. */
const matrixAt = (body: number, version: number) => body + (version === 1 ? 52 : 40);

/** The frame's size as the header gives it (16.16 fixed point), just after the matrix. */
export function mp4VideoSize(data: Buffer): { width: number; height: number } | undefined {
  const header = videoHeader(data);

  if (!header) {
    return undefined;
  }

  const at = matrixAt(header.body, header.version) + 36;

  return { width: data.readUInt32BE(at) / 65536, height: data.readUInt32BE(at + 4) / 65536 };
}

/**
 * The video turned `turn` quarter turns clockwise for whoever plays it: the matrix as a phone
 * writes it (a, b, u, c, d, v, x, y, w; a to d, x and y in 16.16, u, v and w in 2.30), with the
 * translation that keeps the turned frame in view. A copy; the file it came from is untouched.
 * Undefined when the file has no video track to turn.
 */
export function rotateMp4(data: Buffer, turn: number): Buffer | undefined {
  const header = videoHeader(data);
  const size = mp4VideoSize(data);

  if (!header || !size) {
    return undefined;
  }

  const one = 0x10000;
  const quarter = (((turn % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  const width = Math.round(size.width) * one;
  const height = Math.round(size.height) * one;
  const matrices: Record<0 | 1 | 2 | 3, readonly number[]> = {
    0: [one, 0, 0, 0, one, 0, 0, 0],
    1: [0, one, 0, -one, 0, 0, height, 0],
    2: [-one, 0, 0, 0, -one, 0, width, height],
    3: [0, -one, 0, one, 0, 0, 0, width],
  };
  const out = Buffer.from(data);
  const at = matrixAt(header.body, header.version);

  matrices[quarter].forEach((value, index) => out.writeInt32BE(value, at + index * 4));
  out.writeInt32BE(0x40000000, at + 32);

  return out;
}
