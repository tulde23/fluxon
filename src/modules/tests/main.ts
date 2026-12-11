import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

import { app, dialog, shell, type BaseWindow } from 'electron';

import testsText from '../../../locales/en-US/tests.json';
import { createT } from '../../shared/i18n.ts';

import { addCapture, deleteCapture, deleteCaptures, isInside, listCaptures, mediaUrl, pruneRecordings, updateCapture } from '../../engine/captures.ts';
import { mediaRoots } from '../../main/media.ts';

import { repoRoot } from '../../engine/repo.ts';
import { refreshWindowsEnv } from '../../engine/windowsEnv.ts';
import { ownerOf } from '../../main/owner.ts';
import { deviceFolder, inRun, MaestroEnv, maestroCommand, readRunReport, saveScreenshots } from '../../project/maestro.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';
import type { MainModule } from '../../shared/module.ts';
import { TestsChannels as C } from './api.ts';
import { captureItems, registerCaptureCalls } from './capturesMain.ts';
import { compare, deleteRuns, history, keep, newFlow, recording, report, runFolder, suites } from './service.ts';

const t = createT(testsText);

/**
 * A run's screenshots into the project (2026-12-08; Builds' handler until 2026-12-10):
 * the app's `screenshots:` folder, else one chosen. Returns where, as fluxon.yaml would write
 * it when it's inside the project, and how many; null when the choice was cancelled.
 */
async function saveShotsFrom(owner: BaseWindow | undefined, folder: string, app: string | undefined, choose: boolean) {
  const found = readRunReport(folder);

  if (!found || found.flows.every((flow) => flow.screenshots.length === 0)) {
    throw new Error(t('main.noShots'));
  }

  const root = repoRoot();
  const named = readProject(join(root, ProjectFileName)).project?.apps.find((candidate) => candidate.key === app)?.screenshots;
  let destination = named !== undefined && !choose ? join(root, named) : undefined;

  if (destination === undefined) {
    const options: Electron.OpenDialogOptions = { title: t('main.saveShotsTitle'), properties: ['openDirectory', 'createDirectory'], defaultPath: named !== undefined ? join(root, named) : root };
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);

    if (chosen.canceled || !chosen.filePaths[0]) {
      return null;
    }

    destination = chosen.filePaths[0];
  }

  const written = saveScreenshots(folder, found, destination);
  const into = join(destination, deviceFolder(found.device));
  const shown = relative(root, into);

  return { folder: shown && !shown.startsWith('..') && !isAbsolute(shown) ? shown.split(sep).join('/') : into, count: written.length };
}

/** A list of names or ids from the page: strings only, a bounded number of them. */
const names = (raw: unknown, problem: string): string[] => {
  if (!Array.isArray(raw) || raw.length > 500 || !raw.every((each) => typeof each === 'string' && each.length > 0 && each.length <= 300)) {
    throw new Error(problem);
  }

  return raw as string[];
};

const folderOf = (runId: unknown): string => {
  const folder = runFolder(runId);

  if (!folder) {
    throw new Error('Not a test run of this project');
  }

  return folder;
};

/** Where the window's saved frames and walkthroughs go: Downloads/Fluxon, as Devices' captures. */
const downloads = () => join(app.getPath('downloads'), 'Fluxon');

/** A file name for something the page made: its name and the moment, nothing a path could misread. */
function madeFile(folder: string, name: unknown, extension: string): string {
  const base = (typeof name === 'string' ? name : 'capture').replace(/[^A-Za-z0-9 ._-]+/g, '_').trim().slice(0, 60) || 'capture';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  mkdirSync(folder, { recursive: true });

  return join(folder, `${base}-${stamp}.${extension}`);
}

const cleanName = (name: unknown) => (typeof name === 'string' ? name.replace(/[^\p{L}\p{N} ._()-]+/gu, '').trim().slice(0, 80) : undefined) || undefined;

function projectRoot(): string | undefined {
  try {
    return repoRoot();
  } catch {
    return undefined;
  }
}

export const testsMain: MainModule = {
  register(ipc) {
    // A test run's recording that nobody kept goes after KeepDays; nothing in Downloads ever does.
    try {
      pruneRecordings();
    } catch {
      // Next start tries again; nothing depends on it.
    }

    ipc.handle(C.suites, () => suites());
    ipc.handle(C.history, () => history());
    ipc.handle(C.report, (_event, runId: unknown) => report(runId));
    ipc.handle(C.recording, (_event, runId: unknown) => recording(runId));
    ipc.handle(C.reveal, async (_event, runId: unknown) => {
      const failed = await shell.openPath(folderOf(runId));

      if (failed) {
        throw new Error(failed);
      }
    });
    // Only a file the report named, inside that run's folder.
    ipc.handle(C.openFile, async (_event, runId: unknown, path: unknown) => {
      const file = typeof path === 'string' ? inRun(folderOf(runId), path) : undefined;

      if (!file) {
        throw new Error('Not a file of that test run');
      }

      const failed = await shell.openPath(file);

      if (failed) {
        throw new Error(failed);
      }
    });
    ipc.handle(C.saveShots, async (event, runId: unknown, choose: unknown) => {
      const folder = folderOf(runId);
      const app = history().find((run) => run.id === runId)?.app;

      return saveShotsFrom(ownerOf(event.sender), folder, app, choose === true);
    });
    ipc.handle(C.shotUrl, (_event, runId: unknown, path: unknown) => {
      const file = typeof path === 'string' ? inRun(folderOf(runId), path) : undefined;

      if (!file || !/\.png$/i.test(file)) {
        throw new Error('Not a screenshot of that test run');
      }

      return mediaUrl(file);
    });
    ipc.handle(C.keep, (_event, runId: unknown, kept: unknown) => keep(runId, kept === true));

    // A new flow from a template, then opened in whatever edits .yaml here.
    ipc.handle(C.newFlow, async (_event, app: unknown, name: unknown) => {
      const file = newFlow(app, name);
      const failed = await shell.openPath(file);

      if (failed) {
        throw new Error(failed);
      }

      return file.split(/[\\/]/).pop() ?? file;
    });

    // Maestro Studio in its own process: it serves a page and opens the browser on it.
    ipc.handle(C.studio, async () => {
      await refreshWindowsEnv();

      const maestro = maestroCommand(process.env, homedir(), process.platform);
      // Maestro is a batch file on Windows, so it runs through the shell, its path quoted.
      const child = spawn(/\s/.test(maestro) ? `"${maestro}"` : maestro, ['studio'], {
        cwd: projectRoot() ?? homedir(),
        detached: true,
        stdio: 'ignore',
        shell: true,
        windowsHide: true,
        env: { ...process.env, ...MaestroEnv },
      });

      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', () => resolve());
      });
      child.unref();
    });

    ipc.handle(C.compare, (_event, from: unknown, to: unknown) => compare(from, to));

    // The captures library (engine/captures.ts). Every call names a capture by its id; main finds the file.
    ipc.handle(C.captures, () => captureItems());
    registerCaptureCalls(ipc);
    ipc.handle(C.captureMedia, (_event, id: unknown) => {
      if (typeof id !== 'string') {
        return null;
      }

      if (id.startsWith('run:')) {
        return recording(id.slice(4));
      }

      const found = listCaptures().find((each) => each.id === id);

      return found && found.kind === 'video' && mediaRoots().some((root) => isInside(root, found.file))
        ? { platform: found.platform ?? 'android', parts: [{ url: mediaUrl(found.file), startedAt: 0 }] }
        : null;
    });
    ipc.handle(C.updateCapture, (_event, id: unknown, change: unknown) => {
      const asked = (change ?? {}) as { name?: unknown; kept?: unknown };

      if (typeof id !== 'string') {
        throw new Error('Expected a capture');
      }

      updateCapture(id, { ...(typeof asked.name === 'string' ? { name: asked.name } : {}), ...(typeof asked.kept === 'boolean' ? { kept: asked.kept } : {}) });
    });
    ipc.handle(C.deleteCapture, (_event, id: unknown) => {
      if (typeof id !== 'string') {
        throw new Error('Expected a capture');
      }

      deleteCapture(id, mediaRoots());
    });
    ipc.handle(C.deleteCaptures, (_event, ids: unknown) => deleteCaptures(names(ids, 'Expected captures'), mediaRoots()));
    ipc.handle(C.deleteRuns, (_event, runs: unknown) => deleteRuns(names(runs, 'Expected runs')));
    // A capture by its id, or a file the page was just told it saved: only inside Fluxon's folders.
    ipc.handle(C.revealCapture, (_event, fileOrId: unknown) => {
      if (typeof fileOrId !== 'string') {
        throw new Error('Expected a capture');
      }

      const file = listCaptures().find((each) => each.id === fileOrId)?.file ?? fileOrId;

      if (!isAbsolute(file) || !mediaRoots().some((root) => isInside(root, file))) {
        throw new Error('Not a file Fluxon saved');
      }

      shell.showItemInFolder(file);
    });
    ipc.handle(C.saveFrame, (_event, png: unknown, name: unknown, deviceName: unknown) => {
      const bytes = typeof png === 'string' ? Buffer.from(png, 'base64') : Buffer.alloc(0);

      if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.length > 40 * 1024 * 1024) {
        throw new Error('Not a screenshot');
      }

      const file = madeFile(join(downloads(), 'screenshots'), name, 'png');

      writeFileSync(file, bytes);
      addCapture({ kind: 'screenshot', source: 'hand', name: cleanName(name) ?? 'Frame', file, ...(cleanName(deviceName) ? { deviceName: cleanName(deviceName) } : {}), ...(projectRoot() ? { project: projectRoot() } : {}) });

      return file;
    });
    ipc.handle(C.saveWalkthrough, (_event, bytes: unknown, extension: unknown, name: unknown, deviceName: unknown) => {
      if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 1024 * 1024 * 1024 || (extension !== 'mp4' && extension !== 'webm' && extension !== 'html' && extension !== 'gif')) {
        throw new Error('Not a walkthrough');
      }

      const file = madeFile(join(downloads(), 'walkthroughs'), name, extension);

      writeFileSync(file, bytes);
      addCapture({
        kind: 'walkthrough',
        source: 'hand',
        name: cleanName(name) ?? 'Walkthrough',
        file,
        ...(cleanName(deviceName) ? { deviceName: cleanName(deviceName) } : {}),
        ...(projectRoot() ? { project: projectRoot() } : {}),
      });

      return file;
    });
  },
};
