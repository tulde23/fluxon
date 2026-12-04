/**
 * The project a `fluxon` command is for (2026-12-04): the one whose folder it runs in, as
 * a window's request is its tab's.
 *
 * Before this the CLI had no project scope, so `repoRoot()` and the Mac checkout were the
 * settings file's: the last project opened, whatever folder the command ran in. Run from
 * Keylo's folder, `fluxon install <device>` put Orbit's release APK on an emulator. Now
 * the folder holding `fluxon.yaml` at or above the current one (found as git finds its
 * top, `findProjectFile`), or the one `--project <folder>` names, is the command's
 * project: its record (projects.json) becomes the scope (`scopeOf`), so its Mac checkout
 * and GitHub account are its own, and a project with no Mac checkout has none rather
 * than another's. Outside any project the settings answer as before, and the command
 * says which project that is the first time it asks (`announceUnscoped`, repo.ts).
 *
 * Node built-ins and `yaml` only, like everything `src/cli.ts` reaches.
 */
import { dirname, resolve } from 'node:path';

import { projectRecord, scopeOf } from './engine/projects.ts';
import type { ProjectScope } from './engine/projectScope.ts';
import { findProjectFile } from './project/project.ts';

/** `--project <folder>` taken out of the arguments: the folder, or a problem. */
export function takeProjectFlag(argv: readonly string[]): { readonly args: readonly string[]; readonly folder?: string; readonly missing?: true } {
  const at = argv.indexOf('--project');

  if (at === -1) {
    return { args: argv };
  }

  const folder = argv[at + 1];
  const args = argv.filter((_arg, index) => index !== at && index !== at + 1);

  return folder === undefined || folder.startsWith('--') ? { args, missing: true } : { args, folder };
}

/**
 * The scope for a folder: the project holding it, with what that project sets for itself
 * on this PC, or undefined when no `fluxon.yaml` is at or above it.
 */
export function projectScopeAt(folder: string): ProjectScope | undefined {
  const file = findProjectFile(resolve(folder));

  if (!file) {
    return undefined;
  }

  const root = dirname(file);

  return scopeOf(projectRecord(root) ?? { root, lastOpened: '' });
}
