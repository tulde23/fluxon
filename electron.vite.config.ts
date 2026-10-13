import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const OrbitAssets = resolve(__dirname, '../../client/assets');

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
    resolve: { alias: { '@orbit-assets': OrbitAssets } },
    server: { fs: { allow: [__dirname, OrbitAssets] } },
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
  },
});
