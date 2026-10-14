import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { apkSigner, centralDirectoryOffset, sameSigner, signerDigest } from '../src/engine/apkSigning.ts';

const u32 = (value: number) => {
  const bytes = Buffer.alloc(4);

  bytes.writeUInt32LE(value);

  return bytes;
};

const u64 = (value: number) => {
  const bytes = Buffer.alloc(8);

  bytes.writeBigUInt64LE(BigInt(value));

  return bytes;
};

/** A length-prefixed item, the signing block's only container. */
const prefixed = (...parts: Buffer[]) => {
  const body = Buffer.concat(parts);

  return Buffer.concat([u32(body.length), body]);
};

/** A signing block holding one signer with `certificate`, under scheme `id`. */
function signingBlock(certificate: Buffer, id: number): Buffer {
  const signedData = Buffer.concat([prefixed(), prefixed(prefixed(certificate)), u32(28), u32(0x7fffffff)]);
  const signer = prefixed(prefixed(signedData), prefixed(), prefixed());
  const value = prefixed(signer);
  const pair = Buffer.concat([u64(4 + value.length), u32(id), value]);
  const size = pair.length + 24;

  return Buffer.concat([u64(size), pair, u64(size), Buffer.from('APK Sig Block 42', 'latin1')]);
}

/** An APK reduced to what is read: some entries, the signing block, a directory, its end. */
function apk(certificate: Buffer, id = 0xf05368c0): Buffer {
  const entries = Buffer.alloc(100, 7);
  const block = signingBlock(certificate, id);
  const directory = Buffer.alloc(46, 1);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(entries.length + block.length, 16);

  return Buffer.concat([entries, block, directory, end]);
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const read = (file: Buffer) => async (offset: number, length: number) => file.subarray(offset, offset + length);

describe('apk signing', () => {
  const debugKey = Buffer.from('a debug certificate');
  const playKey = Buffer.from('Play app-signing certificate');

  it('reads the signer of a v3 block and of a v2 one', async () => {
    const v3 = apk(debugKey);
    const v2 = apk(playKey, 0x7109871a);

    expect(await apkSigner(v3.length, read(v3))).toBe(digest(debugKey));
    expect(await apkSigner(v2.length, read(v2))).toBe(digest(playKey));
  });

  it('finds the central directory from the tail', () => {
    const file = apk(debugKey);

    expect(centralDirectoryOffset(file)).toBe(file.length - 22 - 46);
  });

  it('answers unknown, never a match, for what is not a signing block', () => {
    expect(signerDigest(Buffer.from('not a signing block at all, just bytes'))).toBeNull();
    expect(signerDigest(Buffer.alloc(0))).toBeNull();
    expect(centralDirectoryOffset(Buffer.alloc(64))).toBeNull();
  });

  it('says same, different, or unknown', () => {
    expect(sameSigner('a', 'a')).toBe(true);
    expect(sameSigner('a', 'b')).toBe(false);
    expect(sameSigner(null, 'b')).toBeNull();
  });
});
