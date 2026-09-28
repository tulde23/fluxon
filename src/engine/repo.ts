/**
 * The repository root, found rather than counted.
 *
 * The engine runs from two places at different depths: bundled into `out/main` by
 * electron-vite, and as source from `src/` under Node's type stripping. Counting `..`
 * would be right for one and wrong for the other, so this walks up until it finds the
 * directory holding `client/app.json`. orb-insights is never packaged, so there is
 * always one.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

let cached: string | undefined;

export function repoRoot(): string {
  if (cached) {
    return cached;
  }

  // `__dirname` exists in the CommonJS bundle; under Node's ESM it does not, and
  // `import.meta.dirname` is its equivalent there. Either sits inside the repository,
  // wherever `orb` happened to be run from.
  let dir = typeof __dirname === 'string' ? __dirname : (import.meta.dirname ?? process.cwd());

  for (;;) {
    if (existsSync(join(dir, 'client', 'app.json'))) {
      cached = dir;

      return dir;
    }

    const parent = dirname(dir);

    if (parent === dir) {
      throw new Error('Not inside the Orbit repository');
    }

    dir = parent;
  }
}
