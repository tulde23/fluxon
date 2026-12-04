import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Never the developer's own settings (see the file).
    setupFiles: ['__tests__/setup/isolateSettings.ts'],
  },
});
