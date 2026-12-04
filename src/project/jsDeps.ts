/**
 * A JavaScript app's packages (2026-12-04): its Gradle build and its hooks read
 * `node_modules` (React Native's Gradle plugin, Expo's autolinking, a hook's own
 * `node_modules/.bin` tools), so a checkout that never had them, or whose
 * `package-lock.json` changed since they were installed (a pull, a branch switch),
 * gets them before the `beforeBuild` hook, with a line saying why.
 *
 * "Changed" is npm's own record: `npm install` and `npm ci` write
 * `node_modules/.package-lock.json`, so a `package-lock.json` newer than it was changed
 * after the last install. With no lockfile there is nothing to compare, so only a
 * missing `node_modules` is installed (with `npm install`, as `npm ci` needs a lockfile).
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface JsDepsInstall {
  /** `npm ci`, or `npm install` when there is no lockfile. */
  readonly command: 'npm ci' | 'npm install';

  /** Why, for the console: the step's label says it. */
  readonly reason: string;
}

export const JsDepsReasons = {
  missing: 'node_modules is missing',
  changed: 'package-lock.json changed since the last install',
} as const;

const mtime = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

/** What to install in `appDir` before its build, or nothing when its packages are current. */
export function jsDepsInstall(appDir: string): JsDepsInstall | undefined {
  if (!existsSync(join(appDir, 'package.json'))) {
    return undefined;
  }

  const lock = mtime(join(appDir, 'package-lock.json'));
  const modules = existsSync(join(appDir, 'node_modules'));

  if (lock === undefined) {
    return modules ? undefined : { command: 'npm install', reason: JsDepsReasons.missing };
  }

  if (!modules) {
    return { command: 'npm ci', reason: JsDepsReasons.missing };
  }

  const installed = mtime(join(appDir, 'node_modules', '.package-lock.json'));

  return installed === undefined || lock > installed ? { command: 'npm ci', reason: JsDepsReasons.changed } : undefined;
}

/** The same, as the Mac's shell script does it in the app's root `$A`, with `say` and `fail`. */
export const macJsDeps = [
  'if [ -f "$A/package.json" ]; then',
  '  R=; C="npm ci"',
  `  if [ ! -d "$A/node_modules" ]; then R="${JsDepsReasons.missing}"`,
  `  elif [ -f "$A/package-lock.json" ] && { [ ! -f "$A/node_modules/.package-lock.json" ] || [ "$A/package-lock.json" -nt "$A/node_modules/.package-lock.json" ]; }; then R="${JsDepsReasons.changed}"; fi`,
  '  [ -f "$A/package-lock.json" ] || C="npm install"',
  '  if [ -n "$R" ]; then say "$C ($R)"; (cd "$A" && $C) || fail "$C failed"; fi',
  'fi',
].join('\n');
