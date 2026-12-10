/**
 * What builds left on this PC, for the History view's Outputs list (2026-12-10): every APK
 * Devices would offer (`androidBuilds`, the same scan as its picker) and the Play bundles in
 * `dist/`, which no device takes but Upload again and Show in folder do. Simulator builds are
 * the Mac's, and come from Devices' own list in the window.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { repoRoot } from '../../engine/repo.ts';
import { androidBuilds } from '../devices/app.ts';
import type { BuildOutput } from './api.ts';

/** The Play bundles in the project's `dist/`. */
function bundles(): BuildOutput[] {
  let dist: string;

  try {
    dist = join(repoRoot(), 'dist');
  } catch {
    return [];
  }

  if (!existsSync(dist)) {
    return [];
  }

  return readdirSync(dist)
    .filter((name) => name.endsWith('.aab'))
    .map((name) => ({
      id: join(dist, name),
      file: `dist/${name}`,
      machine: 'local' as const,
      platform: 'android' as const,
      kind: 'aab' as const,
      ...(/wear/i.test(name) ? { formFactor: 'watch' } : {}),
      modified: statSync(join(dist, name)).mtime.toISOString(),
    }));
}

/** This PC's outputs, newest first. */
export function buildOutputs(): BuildOutput[] {
  const apks: BuildOutput[] = androidBuilds().map((build) => ({
    id: build.id,
    file: build.file,
    machine: 'local',
    platform: 'android',
    kind: 'apk',
    formFactor: build.formFactor,
    modified: build.modified,
    needsMetro: build.needsMetro,
  }));

  return [...apks, ...bundles()].sort((a, b) => b.modified.localeCompare(a.modified));
}

/** Whether a path is one of those outputs, compared resolved: the only files Show in folder opens. */
export function isBuildOutput(file: string): boolean {
  const key = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));
  const wanted = key(file);

  return buildOutputs().some((output) => key(output.id) === wanted);
}
