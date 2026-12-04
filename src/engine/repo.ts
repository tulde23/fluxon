/**
 * The repository root: the saved setting when there is one, found otherwise.
 *
 * Found rather than counted: the engine runs from two places at different depths,
 * bundled into `out/main` by electron-vite, and as source from `src/` under Node's type
 * stripping. Counting `..` would be right for one and wrong for the other, so the
 * default walks up until it finds the directory holding `client/app.json`. That needs
 * fluxon to be running from inside the repository. A packaged copy is not, so it
 * falls back to the folder it was built from (`builtFrom`), and failing that is told
 * where it is in Settings.
 */
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import { RepoMarker, type SettingState } from '../shared/settings.ts';
import { currentProject } from './projectScope.ts';
import { resolveSetting, tidyFolder } from './settings.ts';

/**
 * Whether a folder on this PC is a project: absolute, and holding a `fluxon.yaml`, or
 * Orbit's `client/app.json` from before projects described themselves.
 */
export const isRepoFolder = (dir: string): boolean => isAbsolute(dir) && (existsSync(join(dir, 'fluxon.yaml')) || existsSync(join(dir, ...RepoMarker)));

/**
 * The walk-up, cached: it depends only on where this code sits, which no setting
 * changes. The saved value is read afresh on every call (see settings.ts), so a save
 * takes effect at once while this stays one walk per process.
 */
let walked: string | null | undefined;

function walkUp(): string | null {
  if (walked !== undefined) {
    return walked;
  }

  // `__dirname` exists in the CommonJS bundle; under Node's ESM it does not, and
  // `import.meta.dirname` is its equivalent there. Either sits inside the repository,
  // wherever `orb` happened to be run from. Only an absolute `__dirname` counts:
  // `node -e` defines one as ".", and the search then started nowhere.
  const bundled = typeof __dirname === 'string' && isAbsolute(__dirname) ? __dirname : undefined;
  let dir = bundled ?? import.meta.dirname ?? process.cwd();

  for (;;) {
    if (isRepoFolder(dir)) {
      walked = dir;

      return dir;
    }

    const parent = dirname(dir);

    if (parent === dir) {
      walked = null;

      return null;
    }

    dir = parent;
  }
}

/**
 * The repository a packaged copy was built from, baked in by electron.vite.config.ts as
 * `__FLUXON_BUILT_FROM__`, while it still holds the repository. So an .exe built on this PC
 * works the moment it opens, wherever it is kept. Absent under Node's type stripping
 * (`fluxon`), which always runs from inside the repository and walks up.
 */
function builtFrom(): string | null {
  const baked = typeof __FLUXON_BUILT_FROM__ === 'string' ? __FLUXON_BUILT_FROM__ : undefined;

  return baked && isRepoFolder(baked) ? baked : null;
}

export const repoSetting = (): SettingState =>
  resolveSetting('repo', { accepts: isRepoFolder, normalise: tidyFolder, fallback: () => walkUp() ?? builtFrom() });

/** Told once which project an unscoped command is using (`announceUnscoped`). */
let announce: ((root: string) => void) | undefined;

/**
 * Has the CLI told, once, when a command outside any project falls back to the settings
 * file's repository: that is the last project opened, which may not be the one the
 * person meant (src/cliScope.ts). A window never sets it: its tabs are always scoped.
 */
export function announceUnscoped(tell: ((root: string) => void) | undefined): void {
  announce = tell;
}

export function repoRoot(): string {
  const root = repoSetting().value;

  if (!root) {
    throw new Error('No project here: open one in Fluxon, run this inside one, or set the repository with "fluxon settings set repo <folder>"');
  }

  if (announce && !currentProject()) {
    const tell = announce;

    announce = undefined;
    tell(root);
  }

  return root;
}
