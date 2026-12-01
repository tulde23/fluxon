/**
 * The tab's fluxon.yaml in Settings (2026-12-01): read, checked as `fluxon project` checks
 * it, and saved as typed, so its comments, order and layout stay the writer's.
 *
 * Two rules keep a save from doing harm. It is written only when it reads back with no
 * error (warnings don't stop it), so a broken file never reaches a build. And only over
 * the text it was opened on: each read carries a stamp of that text, and a file changed
 * since (an editor, a pull, the setup steps) refuses the save rather than lose either
 * edit. A save tells every tab (`project.changed`), and Builds and Devices read it again.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { publish } from '../../engine/events.ts';
import { repoRoot } from '../../engine/repo.ts';
import { parseProject, type Project, ProjectFileName } from '../../project/project.ts';
import type { ProjectFileCheck, ProjectFileView } from './api.ts';

/** Bigger than any project file needs to be; more is refused rather than parsed. */
export const MaxProjectFileBytes = 256 * 1024;

const stampOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** What `fluxon project` would say of the text, and what was read from it when it has no error. */
export function checkProjectText(text: string, dir: string): ProjectFileCheck {
  const read = parseProject(text, dir);

  return {
    problems: read.problems.map(({ severity, line, column, code, values }) => ({ severity, line, column, code, values })),
    ...(read.project ? { project: read.project as Project } : {}),
  };
}

/** The tab's fluxon.yaml as it is on disk, checked. */
export function readProjectFile(): ProjectFileView {
  const dir = repoRoot();
  const file = join(dir, ProjectFileName);

  if (!existsSync(file)) {
    return { file, exists: false, text: '', stamp: '', problems: [] };
  }

  const text = readFileSync(file, 'utf8');

  return { file, exists: true, text, stamp: stampOf(text), ...checkProjectText(text, dir) };
}

/**
 * Writes the text over the file it was opened on (`stamp`), when it has no error; then
 * says so to every tab. Refused, with why, otherwise; nothing is written then.
 */
export function saveProjectFile(text: string, stamp: string): ProjectFileView {
  if (text.length > MaxProjectFileBytes) {
    throw new Error('That is far bigger than a fluxon.yaml; nothing was saved');
  }

  const dir = repoRoot();
  const file = join(dir, ProjectFileName);
  const onDisk = existsSync(file) ? readFileSync(file, 'utf8') : '';

  if (stampOf(onDisk) !== stamp) {
    throw new Error('fluxon.yaml changed on disk since it was opened here; reload it, then make the change again');
  }

  if (checkProjectText(text, dir).problems.some((problem) => problem.severity === 'error')) {
    throw new Error('fluxon.yaml has errors, so it was not saved');
  }

  writeFileSync(file, text, 'utf8');
  publish('project.changed', { root: dir });

  return readProjectFile();
}
