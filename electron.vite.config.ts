import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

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
    define: { __FLUXON_BUILT_FROM__: JSON.stringify(BuiltFrom) },
    // The window's main process, and the CLI beside it (2026-11-30): out/main/cli.js is
    // what an installed `fluxon` runs on the app's own runtime (scripts/bin, mcp.ts).
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts'), cli: resolve(__dirname, 'src/cli.ts') } } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/preload/index.ts') } },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    // The dev server serves the window's root (src/renderer); the mark in assets/ and
    // the trip model in src/trip/ sit outside it.
    server: { fs: { allow: [__dirname] } },
    // monaco-yaml's worker helper (monaco-worker-manager) imports Monaco's worker by its file
    // path, which Monaco 0.58's export map no longer lets through: point it at the file.
    resolve: {
      alias: [{ find: /^monaco-editor\/esm\/vs\/(.*)$/, replacement: `${resolve(__dirname, 'node_modules/monaco-editor/esm/vs').replace(/\\/g, '/')}/$1` }],
    },
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
  },
});
