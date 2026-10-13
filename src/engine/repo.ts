/**
 * The repository root: the saved setting when there is one, found otherwise.
 *
 * Found rather than counted: the engine runs from two places at different depths,
 * bundled into `out/main` by electron-vite, and as source from `src/` under Node's type
 * stripping. Counting `..` would be right for one and wrong for the other, so the
 * default walks up until it finds the directory holding `client/app.json`. That needs
 * orb-insights to be running from inside the repository; a copy that is not (packaged,
 * or run from elsewhere) is told where it is in Settings.
 */
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import { RepoMarker, type SettingState } from '../shared/settings.ts';
import { resolveSetting, tidyFolder } from './settings.ts';

/** Whether a folder on this PC is the repository: absolute, and holding `client/app.json`. */
export const isRepoFolder = (dir: string): boolean => isAbsolute(dir) && existsSync(join(dir, ...RepoMarker));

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

export const repoSetting = (): SettingState =>
  resolveSetting('repo', { accepts: isRepoFolder, normalise: tidyFolder, fallback: walkUp });

export function repoRoot(): string {
  const root = repoSetting().value;

  if (!root) {
    throw new Error('Not inside the Orbit repository: set the repository folder in Settings (orb dev settings set repo <folder>)');
  }

  return root;
}
