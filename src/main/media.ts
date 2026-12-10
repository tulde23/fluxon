/**
 * `fluxon-media:` (2026-12-10): how a page plays a recording or shows a picture Fluxon saved,
 * without the file's bytes crossing IPC as base64 (a run's video is tens of megabytes).
 *
 * `fluxon-media://file/<encoded absolute path>`, served only from Fluxon's own folders: the
 * test runs' (`testsRoot`) and Downloads/Fluxon, which Devices writes to. Anything else is a
 * 404, so a page can't read the disk through it. Ranges are answered, since a <video> seeks
 * with them.
 */
import { createReadStream, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';

import { app, protocol } from 'electron';

import { mediaFile, MediaScheme, MediaTypes, testsRoot } from '../engine/captures.ts';

export { mediaUrl, MediaScheme } from '../engine/captures.ts';

/** Before the app is ready: a scheme a <video> may stream from. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MediaScheme, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
}

/** The folders a page may read through the scheme. */
export const mediaRoots = (): string[] => [testsRoot(), join(app.getPath('downloads'), 'Fluxon')];

/** After the app is ready: answers the scheme's requests. */
export function serveMedia(): void {
  protocol.handle(MediaScheme, (request) => {
    const file = mediaFile(request.url, mediaRoots());
    let size: number;

    try {
      size = file ? statSync(file).size : -1;
    } catch {
      size = -1;
    }

    if (!file || size < 0) {
      return new Response('Not found', { status: 404 });
    }

    const type = MediaTypes[extname(file).toLowerCase()] ?? 'application/octet-stream';
    // A frame drawn onto a canvas (a screenshot from a video, a walkthrough) needs the file
    // to be CORS-readable, or the canvas is tainted and can't be saved.
    const cors = { 'Access-Control-Allow-Origin': '*' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');

    if (range && size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2] || 0));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;

      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
      }

      return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
        status: 206,
        headers: { ...cors, 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
      });
    }

    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { ...cors, 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  });
}
