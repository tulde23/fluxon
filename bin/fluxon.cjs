#!/usr/bin/env node
/**
 * `fluxon <command>`: the CLI, run from source with Node's type stripping, as
 * `npm run cli` does. `npm link` in this folder puts it on the PATH.
 *
 * A launcher rather than the CLI itself because the flags have to reach Node before it
 * reads any TypeScript (src/cli.ts explains why the source must stay erasable-only).
 */
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

const result = spawnSync(
  process.execPath,
  [
    '--experimental-strip-types',
    '--disable-warning=ExperimentalWarning',
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    join(__dirname, '..', 'src', 'cli.ts'),
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);

process.exit(result.status ?? 1);
