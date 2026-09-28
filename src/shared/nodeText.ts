/**
 * Text for code that runs under Node directly (the CLI), which cannot import JSON:
 * `--experimental-strip-types` erases types and compiles nothing, and a JSON import
 * needs an attribute Vite and Node disagree about. So the file is read from disk, and
 * typed by an `import type` of the same file at the call site.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createT, type Translate } from './i18n.ts';

export function loadT<R extends object>(area: string): Translate<R> {
  const file = join(import.meta.dirname, '..', '..', 'locales', 'en-US', `${area}.json`);

  return createT(JSON.parse(readFileSync(file, 'utf8')) as R);
}
