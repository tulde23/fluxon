import { describe, expect, it } from 'vitest';

import { mp4VideoSize, rotateMp4 } from '../src/engine/mp4Rotate.ts';

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);

  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, 'latin1');

  return Buffer.concat([head, body]);
};

/** A tkhd body, version 0: 40 bytes up to the matrix, the identity matrix, then the size. */
const tkhd = (width: number, height: number) => {
  const body = Buffer.alloc(40 + 36 + 8);
  const one = 0x10000;

  [one, 0, 0, 0, one, 0, 0, 0].forEach((value, index) => body.writeInt32BE(value, 40 + index * 4));
  body.writeInt32BE(0x40000000, 40 + 32);
  body.writeUInt32BE(width * one, 76);
  body.writeUInt32BE(height * one, 80);

  return box('tkhd', body);
};

const hdlr = (handler: string) => {
  const body = Buffer.alloc(24);

  body.write(handler, 8, 'latin1');

  return box('hdlr', body);
};

/** A sound track first, then the video: only the video's header may change. */
const file = () =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom0000')),
    box('moov', box('trak', tkhd(0, 0), box('mdia', hdlr('soun'))), box('trak', tkhd(2064, 2752), box('mdia', hdlr('vide')))),
    box('mdat', Buffer.alloc(16, 7)),
  ]);

const matrix = (data: Buffer) => {
  const at = data.indexOf('tkhd', data.indexOf('vide') - 120) + 4 + 40;

  return Array.from({ length: 9 }, (_, index) => data.readInt32BE(at + index * 4));
};

describe('turning an MP4 by its display matrix', () => {
  it("reads the video track's size, never another track's", () => {
    expect(mp4VideoSize(file())).toEqual({ width: 2064, height: 2752 });
  });

  it('turns a quarter clockwise as a phone writes it, and leaves the rest alone', () => {
    const before = file();
    const after = rotateMp4(before, 1)!;
    const one = 0x10000;

    expect(after.length).toBe(before.length);
    expect(matrix(after)).toEqual([0, one, 0, -one, 0, 0, 2752 * one, 0, 0x40000000]);
    // The sound track's header and the media are byte for byte the same.
    expect(after.subarray(0, after.indexOf('vide') - 120)).toEqual(before.subarray(0, before.indexOf('vide') - 120));
    expect(after.subarray(-16)).toEqual(before.subarray(-16));
    // The original is a copy's source, never changed.
    expect(matrix(before)[0]).toBe(one);
  });

  it('turns half and three quarters too', () => {
    const one = 0x10000;

    expect(matrix(rotateMp4(file(), 2)!)).toEqual([-one, 0, 0, 0, -one, 0, 2064 * one, 2752 * one, 0x40000000]);
    expect(matrix(rotateMp4(file(), 3)!)).toEqual([0, -one, 0, one, 0, 0, 0, 2064 * one, 0x40000000]);
  });

  it('gives nothing for a file with no video track', () => {
    expect(rotateMp4(box('ftyp', Buffer.from('isom0000')), 1)).toBeUndefined();
  });
});
