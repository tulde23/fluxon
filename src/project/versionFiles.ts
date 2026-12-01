/**
 * Where a project writes its marketing version (`1.0.5`), for Set version (set-version.cjs)
 * and the version shown beside each checkout (2026-12-01).
 *
 * Until then both named Orbit's files: `client/app.json`, its package.json and lock, and the
 * Wear app's Gradle file. Now they come from `fluxon.yaml`: `versions.marketing` first, the
 * one read as the current version, then each app's own place, so a version moves everywhere
 * at once (Orbit's Wear app sat at 1.0.0 until 1.0.3 because it was missed):
 *
 *   expo           app.json's expo.version, and package.json's version with its lock
 *   flutter        pubspec.yaml's version, before the `+`
 *   react-native   package.json's version with its lock, the Gradle module's versionName,
 *                  the Xcode project's MARKETING_VERSION
 *   android        the Gradle module's versionName
 *   ios            the Xcode project's MARKETING_VERSION
 *
 * Only a file that is there and holds a version as text is listed; a Gradle file that reads
 * it from elsewhere (Flutter's `flutter.versionName`) or a project whose MARKETING_VERSION
 * is a variable is left alone. A project with no fluxon.yaml keeps Orbit's list.
 *
 * Read here; written by set-version.cjs, which edits each one as text, so it has its own
 * copy of these patterns and the tests hold the two together.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Project, pubspecVersion } from './project.ts';

/** How a file holds the version: a JSON key path, Gradle's versionName, a pubspec, Xcode's MARKETING_VERSION, or an npm lock (twice). */
export type VersionKind = 'json' | 'gradle' | 'pubspec' | 'pbxproj' | 'lock';

export interface VersionEdit {
  /** Relative to the project, with forward slashes. */
  readonly file: string;
  readonly kind: VersionKind;

  /** For `json`: the key path, `expo.version`. */
  readonly key?: string;
}

/** Orbit's, for a project with no fluxon.yaml: what set-version.cjs edited before it read one. */
export const LegacyEdits: readonly VersionEdit[] = [
  { file: 'client/app.json', kind: 'json', key: 'expo.version' },
  { file: 'client/package.json', kind: 'json', key: 'version' },
  { file: 'client/package-lock.json', kind: 'lock' },
  { file: 'watch/wear/app/build.gradle.kts', kind: 'gradle' },
];

const GradleName = /\bversionName\s*=?\s*["']([^"']+)["']/;
const PbxName = /MARKETING_VERSION = "?([0-9][0-9.]*)"?;/;

/** The version a file's text holds, as `edit` says it is kept, or undefined. */
export function versionIn(text: string, edit: VersionEdit): string | undefined {
  switch (edit.kind) {
    case 'json':
    case 'lock': {
      try {
        const found = (edit.key ?? 'version').split('.').reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), JSON.parse(text));

        return typeof found === 'string' ? found : undefined;
      } catch {
        return undefined;
      }
    }
    case 'gradle':
      return GradleName.exec(text)?.[1];
    case 'pubspec':
      return pubspecVersion(text)?.name;
    case 'pbxproj':
      return PbxName.exec(text)?.[1];
  }
}

const relativeTo = (root: string, name: string): string => (root === '.' ? name : `${root}/${name}`);

/** The Xcode project file in an iOS folder, relative to the project. */
function pbxprojIn(dir: string, iosRoot: string): string | undefined {
  try {
    const project = readdirSync(join(dir, iosRoot)).find((name) => name.endsWith('.xcodeproj'));

    return project ? relativeTo(iosRoot, `${project}/project.pbxproj`) : undefined;
  } catch {
    return undefined;
  }
}

/** The places a version is written, `versions.marketing` first; Orbit's with no project file. */
export function versionEdits(project: Project | undefined, dir: string): VersionEdit[] {
  const read = (file: string): string | undefined => {
    try {
      return readFileSync(join(dir, file), 'utf8');
    } catch {
      return undefined;
    }
  };
  const holds = (edit: VersionEdit): boolean => {
    const text = read(edit.file);

    return text !== undefined && versionIn(text, edit) !== undefined;
  };

  if (!project) {
    return LegacyEdits.filter(holds);
  }

  const found: VersionEdit[] = [];
  const marketing = project.versions.marketing;

  if (marketing) {
    const file = marketing.file;

    found.push(
      marketing.key ? { file, kind: 'json', key: marketing.key } : file === 'pubspec.yaml' || file.endsWith('/pubspec.yaml') ? { file, kind: 'pubspec' } : { file, kind: 'gradle' },
    );
  }

  const npm = (root: string): VersionEdit[] => [
    { file: relativeTo(root, 'package.json'), kind: 'json', key: 'version' },
    { file: relativeTo(root, 'package-lock.json'), kind: 'lock' },
  ];
  const gradle = (androidRoot: string, module: string): VersionEdit[] =>
    ['build.gradle.kts', 'build.gradle'].map((name) => relativeTo(androidRoot, `${module}/${name}`)).filter((file) => existsSync(join(dir, file))).slice(0, 1).map((file) => ({ file, kind: 'gradle' }));
  const xcode = (iosRoot: string): VersionEdit[] => {
    const file = pbxprojIn(dir, iosRoot);

    return file ? [{ file, kind: 'pbxproj' }] : [];
  };

  for (const app of project.apps) {
    const own: VersionEdit[] =
      app.framework === 'expo'
        ? [{ file: relativeTo(app.root, 'app.json'), kind: 'json', key: 'expo.version' }, ...npm(app.root)]
        : app.framework === 'flutter'
          ? [{ file: relativeTo(app.root, 'pubspec.yaml'), kind: 'pubspec' }]
          : [
              ...(app.framework === 'react-native' ? npm(app.root) : []),
              ...(app.android ? gradle(app.android.root, app.android.module) : []),
              ...(app.ios ? xcode(app.ios.root) : []),
            ];

    found.push(...own);
  }

  const seen = new Set<string>();

  return found.filter((edit) => {
    const id = `${edit.file}#${edit.key ?? ''}`;

    if (seen.has(id) || !holds(edit)) {
      return false;
    }

    seen.add(id);

    return true;
  });
}

/** The project's version in this checkout: the first place it is written. */
export function currentVersion(edits: readonly VersionEdit[], dir: string): string | undefined {
  const first = edits[0];

  if (!first) {
    return undefined;
  }

  try {
    return versionIn(readFileSync(join(dir, first.file), 'utf8'), first);
  } catch {
    return undefined;
  }
}
