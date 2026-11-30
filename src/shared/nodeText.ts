/**
 * Text for code that runs under Node directly (the CLI), which cannot import JSON:
 * `--experimental-strip-types` erases types and compiles nothing, and a JSON import
 * needs an attribute Vite and Node disagree about. So the file is read from disk, and
 * typed by an `import type` of the same file at the call site.
 *
 * Two places it runs from, each two folders below the one holding `locales/`: the
 * source (`src/shared`, under type stripping, with `import.meta.dirname`) and the
 * packaged CLI (`out/main/cli.js` inside the app, a CommonJS bundle, with `__dirname`;
 * 2026-11-30). As in repo.ts, only an absolute `__dirname` counts.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { createT, type Translate } from './i18n.ts';

const here = (): string => (typeof __dirname === 'string' && isAbsolute(__dirname) ? __dirname : (import.meta.dirname ?? process.cwd()));

export function loadT<R extends object>(area: string): Translate<R> {
  const file = join(here(), '..', '..', 'locales', 'en-US', `${area}.json`);

  return createT(JSON.parse(readFileSync(file, 'utf8')) as R);
}
