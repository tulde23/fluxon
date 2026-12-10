/**
 * The captures library's side of main (2026-12-10): the list as the page shows it, and the
 * calls the library and the player make beyond the Tests tab's own. Every call names a capture
 * by its id, or hands over a picture the page drew; main finds the file, and only inside
 * Fluxon's own folders (`mediaRoots`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';

import { clipboard, ClipboardItem, shell, type IpcMain } from 'electron';

import { isInside, listCaptures, mediaUrl, sizeOf } from '../../engine/captures.ts';
import { repoRoot } from '../../engine/repo.ts';
import { mediaRoots } from '../../main/media.ts';
import { type CaptureItem, TestsChannels as C } from './api.ts';
import { recording } from './service.ts';

/** A PNG or other picture onto the clipboard (Electron 44's clipboard is the W3C one). */
async function copyPicture(bytes: Uint8Array, type: string): Promise<void> {
  await clipboard.write([new ClipboardItem({ [type]: new Blob([Uint8Array.from(bytes)], { type }) })]);
}

/** The most a page may put on the clipboard: a screenshot of a large tablet is a few MB. */
const MaxPngBytes = 40 * 1024 * 1024;

function projectRoot(): string | undefined {
  try {
    return repoRoot();
  } catch {
    return undefined;
  }
}

const Pictures = new Set(['.png', '.jpg', '.gif']);
const Videos = new Set(['.mp4', '.webm']);

/** The library as the page shows it: sizes, a URL for a picture or a video, and a badge's facts. */
export function captureItems(): CaptureItem[] {
  const roots = mediaRoots();

  return listCaptures(projectRoot()).map(({ file, project: _project, from: _from, ...rest }): CaptureItem => {
    const inside = roots.some((root) => isInside(root, file));
    const extension = extname(file).toLowerCase();
    const run = rest.id.startsWith('run:') ? recording(rest.id.slice(4)) : null;
    let files: number | undefined;

    if (rest.kind === 'folder') {
      try {
        files = readdirSync(file).length;
      } catch {
        files = undefined;
      }
    }

    return {
      ...rest,
      size: sizeOf(file),
      ...(inside && Pictures.has(extension) ? { url: mediaUrl(file) } : {}),
      ...(run?.parts[0] ? { videoUrl: run.parts[0].url } : inside && Videos.has(extension) ? { videoUrl: mediaUrl(file) } : {}),
      ...(extension ? { format: extension.slice(1).toUpperCase() } : {}),
      ...(files !== undefined ? { files } : {}),
    };
  });
}

/** A screenshot capture's file, by id: only a picture inside Fluxon's folders. */
function pictureOf(id: string): string | undefined {
  const found = listCaptures().find((each) => each.id === id);

  return found && Pictures.has(extname(found.file).toLowerCase()) && mediaRoots().some((root) => isInside(root, found.file)) ? found.file : undefined;
}

export function registerCaptureCalls(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(C.copyImage, async (_event, pngOrId: unknown) => {
    if (typeof pngOrId !== 'string') {
      throw new Error('Expected a picture');
    }

    const png = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(pngOrId)?.[1];

    if (png) {
      const bytes = Buffer.from(png, 'base64');

      if (bytes.length < 8 || bytes.length > MaxPngBytes || bytes.readUInt32BE(0) !== 0x89504e47) {
        throw new Error('Not a PNG');
      }

      await copyPicture(bytes, 'image/png');

      return;
    }

    const file = pictureOf(pngOrId);

    if (!file) {
      throw new Error('Not a picture Fluxon saved');
    }

    const extension = extname(file).toLowerCase();

    await copyPicture(readFileSync(file), extension === '.png' ? 'image/png' : extension === '.gif' ? 'image/gif' : 'image/jpeg');
  });

  ipc.handle(C.openCapture, async (_event, id: unknown) => {
    const found = typeof id === 'string' ? listCaptures().find((each) => each.id === id) : undefined;

    if (!found || !isAbsolute(found.file) || !mediaRoots().some((root) => isInside(root, found.file))) {
      throw new Error('Not a capture Fluxon saved');
    }

    const failed = await shell.openPath(found.file);

    if (failed) {
      throw new Error(failed);
    }
  });

  ipc.handle(C.capturesProject, () => {
    const root = projectRoot();

    return root ? basename(root) : null;
  });
}
