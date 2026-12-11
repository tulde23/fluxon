/**
 * The picture beside a project's name on its tab (2026-12-11): fluxon.yaml's `icon:`, else
 * the app's own, found in the repository as each framework keeps it: Expo's `expo.icon`, then
 * Android's launcher icon at its largest density, then the iOS AppIcon set's largest picture.
 * Only ever a file inside the project's folder; main turns it into a small picture for the strip.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize, relative } from 'node:path';

import { isMap, isScalar, parseDocument } from 'yaml';

import { detectApps } from './detect.ts';
import { isIconType } from './iconTypes.ts';

const Densities = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi'];
const Launchers = ['ic_launcher.png', 'ic_launcher.webp', 'ic_launcher_round.png', 'ic_launcher_round.webp'];
const Skipped = new Set(['node_modules', '.git', 'build', 'Pods', 'DerivedData', '.gradle']);

/** `icon:` as written: relative to fluxon.yaml, no `..`, a picture. Anything else is no setting. */
export function iconPathOk(value: string): boolean {
  const posix = value.replace(/\\/g, '/');

  return value.trim() !== '' && !isAbsolute(value) && !/^[A-Za-z]:/.test(value) && !posix.split('/').includes('..') && isIconType(value);
}

/** The file `icon:` names in the project's fluxon.yaml, when it is a picture that's there. */
export function iconSetting(root: string): string | undefined {
  try {
    const doc = parseDocument(readFileSync(join(root, 'fluxon.yaml'), 'utf8'));
    const node: unknown = isMap(doc.contents) ? doc.contents.get('icon', true) : undefined;
    const value: unknown = isScalar(node) ? node.value : undefined;

    return typeof value === 'string' && iconPathOk(value) ? inside(root, value) : undefined;
  } catch {
    return undefined;
  }
}

function inside(root: string, path: string): string | undefined {
  const full = normalize(join(root, path));
  const rel = relative(root, full);

  return !rel.startsWith('..') && !isAbsolute(rel) && isFile(full) ? full : undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The setting, else the first app's own icon, else none. */
export function findProjectIcon(root: string): string | undefined {
  const set = iconSetting(root);

  if (set) {
    return set;
  }

  let apps: ReturnType<typeof detectApps>;

  try {
    apps = detectApps(root);
  } catch {
    return undefined;
  }

  for (const app of apps) {
    const appRoot = join(root, app.root);
    const found = expoIcon(root, appRoot) ?? androidIcon(root, appRoot, app.framework, app.android) ?? iosIcon(root, appRoot, app.framework, app.ios?.root);

    if (found) {
      return found;
    }
  }

  return undefined;
}

function expoIcon(root: string, appRoot: string): string | undefined {
  try {
    const json = JSON.parse(readFileSync(join(appRoot, 'app.json'), 'utf8')) as { expo?: { icon?: unknown } };
    const icon = json.expo?.icon;

    return typeof icon === 'string' && isIconType(icon) ? inside(root, relative(root, join(appRoot, icon))) : undefined;
  } catch {
    return undefined;
  }
}

function androidIcon(root: string, appRoot: string, framework: string, android: { readonly root?: string; readonly module?: string } | undefined): string | undefined {
  const base = android?.root ?? (framework === 'android' ? '.' : 'android');
  const res = join(appRoot, base, android?.module ?? 'app', 'src', 'main', 'res');

  for (const density of Densities) {
    for (const name of Launchers) {
      const found = inside(root, relative(root, join(res, `mipmap-${density}`, name)));

      if (found) {
        return found;
      }
    }
  }

  return undefined;
}

function iosIcon(root: string, appRoot: string, framework: string, iosRoot: string | undefined): string | undefined {
  const set = findFolder(join(appRoot, iosRoot ?? (framework === 'ios' ? '.' : 'ios')), 'AppIcon.appiconset', 4);

  if (!set) {
    return undefined;
  }

  const pictures = readdirSync(set)
    .filter((name) => /\.png$/i.test(name))
    .map((name) => ({ name, size: statSync(join(set, name)).size }))
    .sort((a, b) => b.size - a.size);

  return pictures[0] ? inside(root, relative(root, join(set, pictures[0].name))) : undefined;
}

function findFolder(dir: string, name: string, depth: number): string | undefined {
  if (depth < 0 || !existsSync(dir)) {
    return undefined;
  }

  let entries: import('node:fs').Dirent[];

  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }

  for (const entry of entries) {
    if (entry.isDirectory() && entry.name === name) {
      return join(dir, entry.name);
    }
  }

  for (const entry of entries) {
    if (entry.isDirectory() && !Skipped.has(entry.name) && !entry.name.startsWith('.')) {
      const found = findFolder(join(dir, entry.name), name, depth - 1);

      if (found) {
        return found;
      }
    }
  }

  return undefined;
}
