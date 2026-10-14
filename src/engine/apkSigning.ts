/**
 * Which key signed an APK, read from its APK Signature Scheme v3 or v2 block.
 *
 * Asked so the App tab can say, before Install is pressed, that a build is signed with
 * another key than the Orbit on the device (2026-10-14). Android refuses that install
 * (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), and the only way past it is an uninstall,
 * which signs Orbit out and forgets the installation id. It happens whenever a device
 * holds Play's copy (Play's app-signing key) and the build is local (the debug key).
 *
 * **Not from `dumpsys package`.** Its `signatures:[891639d2]` is an identity hash of an
 * object in the system server, not of the certificate, so it matches nothing computed
 * here and changes with the process. Both sides are therefore read the same way, from
 * the APK's own signing block: a local file directly, and the installed one through its
 * last few hundred kilobytes over adb, never the whole APK.
 *
 * Node built-ins only, and erasable, like the rest of the engine. The comparison is
 * made here and only its answer leaves (`sameSigner`), as with the Wear link's digests.
 */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/** The end-of-central-directory record, which a zip comment can push 64 KiB from the end. */
const EocdMagic = 0x06054b50;
export const EocdSearchBytes = 22 + 0xffff;

/** How much before the central directory to read for the signing block in one go. */
export const SigningBlockBytes = 512 * 1024;

const BlockMagic = 'APK Sig Block 42';
const V3 = 0xf05368c0;
const V2 = 0x7109871a;

/** Where the central directory starts, from the file's tail, or null when it is no zip. */
export function centralDirectoryOffset(tail: Buffer): number | null {
  for (let at = tail.length - 22; at >= 0; at--) {
    if (tail.readUInt32LE(at) === EocdMagic) {
      return tail.readUInt32LE(at + 16);
    }
  }

  return null;
}

/** The length-prefixed items of a length-prefixed sequence, as the signing block nests them. */
function sequence(bytes: Buffer): Buffer[] {
  const items: Buffer[] = [];
  const end = Math.min(bytes.length, 4 + bytes.readUInt32LE(0));
  let at = 4;

  while (at + 4 <= end) {
    const length = bytes.readUInt32LE(at);

    items.push(bytes.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }

  return items;
}

/**
 * The SHA-256 of the first signer's certificate, from the bytes just before the central
 * directory (`before` ends exactly there). v3 first, since it is what Android 9 and later
 * verify; v2 when there is no v3. Null when the APK has neither, or the bytes are not
 * what they should be: an unknown is never reported as a match or a mismatch.
 */
export function signerDigest(before: Buffer): string | null {
  try {
    if (before.length < 24 || before.toString('latin1', before.length - 16) !== BlockMagic) {
      return null;
    }

    const size = Number(before.readBigUInt64LE(before.length - 24));
    const pairs = before.subarray(before.length - size, before.length - 24);

    if (size < 24 || pairs.length !== size - 24) {
      return null;
    }

    const found = new Map<number, Buffer>();

    for (let at = 0; at + 12 <= pairs.length; ) {
      const length = Number(pairs.readBigUInt64LE(at));

      found.set(pairs.readUInt32LE(at + 8), pairs.subarray(at + 12, at + 8 + length));
      at += 8 + length;
    }

    const scheme = found.get(V3) ?? found.get(V2);
    const signer = scheme ? sequence(scheme)[0] : undefined;

    if (!signer) {
      return null;
    }

    const signed = signer.subarray(4, 4 + signer.readUInt32LE(0));
    const digests = signed.readUInt32LE(0);
    const certificate = sequence(signed.subarray(4 + digests))[0];

    return certificate ? createHash('sha256').update(certificate).digest('hex') : null;
  } catch {
    return null;
  }
}

/** Reads a span of a file, local or on a device; the caller knows which. */
export type ReadSpan = (offset: number, length: number) => Promise<Buffer>;

/** The signer of an APK `size` bytes long, through `read`. */
export async function apkSigner(size: number, read: ReadSpan): Promise<string | null> {
  const tailLength = Math.min(size, EocdSearchBytes);
  const directory = centralDirectoryOffset(await read(size - tailLength, tailLength));

  if (directory === null) {
    return null;
  }

  const start = Math.max(0, directory - SigningBlockBytes);

  return signerDigest(await read(start, directory - start));
}

/** The signer of an APK on this machine. */
export async function localApkSigner(file: string): Promise<string | null> {
  const handle = await open(file, 'r');

  try {
    const { size } = await handle.stat();

    return await apkSigner(size, async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);

      return buffer.subarray(0, bytesRead);
    });
  } finally {
    await handle.close();
  }
}

/** Whether two signers are the same key: null when either is unknown, never a guess. */
export function sameSigner(a: string | null, b: string | null): boolean | null {
  return a && b ? a === b : null;
}
