import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

/** The `@orbit-trip` alias the build uses (electron.vite.config.ts), for the tests. */
export default defineConfig({
  resolve: { alias: { '@orbit-trip': resolve(__dirname, '../../admin/src/modules/simulator') } },
});
