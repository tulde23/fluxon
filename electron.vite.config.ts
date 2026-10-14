import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const OrbitAssets = resolve(__dirname, '../../client/assets');

/**
 * The admin portal's trip model (`trip.ts`, `geo.ts`), imported rather than copied
 * (2026-10-14): the emulator's trips and the portal's simulated members must move the
 * same way, at the same speeds, settling and arriving for the same reasons. Both files
 * are pure, with no React, map or network, which is what lets two apps share them.
 */
const OrbitTrip = resolve(__dirname, '../../admin/src/modules/simulator');

/**
 * The repository this is built from, for a packaged copy that runs from elsewhere
 * (`builtFrom` in src/engine/repo.ts). A default only: Settings overrides it.
 */
const BuiltFrom = resolve(__dirname, '../..');

/**
 * Three builds, one per Electron process.
 *
 * `main` runs the engine (Node), `preload` is the one bridge the window is given, and
 * `renderer` is the React UI, which never touches Node itself. See src/main/index.ts.
 */
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: { __ORB_BUILT_FROM__: JSON.stringify(BuiltFrom) },
    resolve: { alias: { '@orbit-trip': OrbitTrip } },
    build: { rollupOptions: { input: resolve(__dirname, 'src/main/index.ts') } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/preload/index.ts') } },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],

    // The Orbit mark comes from where `npm run icons` reads it, never a copy. The dev
    // server refuses files outside the project unless told, and this is the one
    // directory outside it that the window reads.
    resolve: { alias: { '@orbit-assets': OrbitAssets, '@orbit-trip': OrbitTrip } },
    server: { fs: { allow: [__dirname, OrbitAssets, OrbitTrip] } },
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
  },
});
