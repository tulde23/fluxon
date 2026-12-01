/**
 * Where Fluxon's own helper scripts are (`set-version.cjs`, `push-build-number.cjs`, and
 * src/project's `gradle-signing.cjs` and `play-release.cjs`).
 *
 * Until 2026-11-24 they were read from the project's checkout at
 * `tools/orb-insights/src/modules/builds/`, because Fluxon lived there. It has its own
 * repository now, so they ship with it: beside this file when run from source (the
 * `fluxon` CLI, `npm run dev`), and in the packaged app's resources under `scripts/`
 * (electron-builder.yml, `extraResources`). The scripts still act on the project's
 * checkout, which they are given as an argument.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function ownScript(name: string): string {
  const candidates: string[] = [];
  const resources = (process as { resourcesPath?: string }).resourcesPath;

  if (resources) {
    candidates.push(join(resources, 'scripts', name));
  }

  // As in repo.ts: `__dirname` in the CommonJS bundle (out/main), `import.meta.dirname`
  // under Node's type stripping (src/modules/builds).
  const bundled = typeof __dirname === 'string' && isAbsolute(__dirname) ? __dirname : undefined;
  const here = bundled ?? import.meta.dirname ?? process.cwd();

  // src/project's (gradle-signing.cjs, play-release.cjs) beside src/modules/builds' own.
  candidates.push(join(here, name), join(here, '..', '..', 'project', name));

  // From the bundle, the checkout's src/ is two folders up from out/main, and three from
  // out/main/chunks, where a module's code lands once it is split out (Settings → Keys'
  // key-check.cjs was missed there, 2026-12-01), so each level up is tried.
  for (const up of [['..', '..'], ['..', '..', '..']]) {
    candidates.push(join(here, ...up, 'src', 'modules', 'builds', name), join(here, ...up, 'src', 'project', name));
  }

  const found = candidates.find((candidate) => existsSync(candidate));

  if (!found) {
    throw new Error(`Fluxon's ${name} is missing; looked in ${candidates.join(', ')}`);
  }

  return found;
}
