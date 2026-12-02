/**
 * A new project (2026-12-02): what `fluxon new` and the New project page are asked for,
 * checked field by field, and the commands that make each kind of app.
 *
 * Expo, React Native and Flutter are made by their own generators (create-expo-app, the
 * React Native CLI, `flutter create`), which know their framework's current shape far
 * better than a copy here would. Native Android and iOS have no generator outside Android
 * Studio and Xcode, so those come from Fluxon's own templates (`templates/`), filled in
 * with the app's names and id. Everything after that, the ids, fluxon.yaml, git and
 * GitHub, is the same for every kind (createProject.ts).
 *
 * Pure apart from reading and copying the templates, so the commands can be tested
 * without running them.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import type { BuildStep } from './androidBuild.ts';

export const ScaffoldKinds = ['expo', 'react-native', 'flutter', 'android', 'ios'] as const;
export type ScaffoldKind = (typeof ScaffoldKinds)[number];

/** Made from a template of Fluxon's, rather than a generator. */
export const TemplateKinds = ['android', 'ios'] as const satisfies readonly ScaffoldKind[];
export type TemplateKind = (typeof TemplateKinds)[number];

export const isTemplateKind = (kind: ScaffoldKind): kind is TemplateKind => (TemplateKinds as readonly string[]).includes(kind);

export interface GitHubRequest {
  /** Who the repository belongs to: the account itself, or an organization it is in. */
  readonly owner: string;
  readonly visibility: 'private' | 'public';

  /** The gh account whose token creates it. */
  readonly account: string;
}

export interface NewProjectRequest {
  readonly kind: ScaffoldKind;

  /** What people see under the icon: `Field Notes`. */
  readonly displayName: string;

  /** The folder, and the name in fluxon.yaml and on GitHub: `field-notes`. */
  readonly name: string;

  /** The Android package and iOS bundle id: `com.example.fieldnotes`. */
  readonly id: string;

  /** The folder the project's own folder is made in. */
  readonly parent: string;
  readonly github?: GitHubRequest;
}

export type RequestProblem =
  | { readonly code: 'kind' | 'displayName' | 'name' | 'id' | 'parent' | 'owner' | 'account' }
  | { readonly code: 'idKeyword'; readonly word: string }
  | { readonly code: 'exists'; readonly folder: string }
  | { readonly code: 'flutterName'; readonly name: string };

const DisplayName = /^\p{L}[\p{L}\p{N} .'-]{0,49}$/u;
export const FolderName = /^[a-z][a-z0-9-]{0,39}$/;
const IdPart = /^[A-Za-z][A-Za-z0-9]*$/;
const GitHubName = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * Words an id's part can't be: Kotlin's hard keywords and Java's reserved words, since the
 * Android id is also the Kotlin package of a native app and of Flutter's and React Native's
 * MainActivity.
 */
const Reserved = new Set([
  'abstract', 'as', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue',
  'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally', 'float', 'for', 'fun', 'goto',
  'if', 'implements', 'import', 'in', 'instanceof', 'int', 'interface', 'is', 'long', 'native', 'new', 'null',
  'object', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch',
  'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'void',
  'volatile', 'when', 'while',
]);

/** Names `flutter create` refuses: Dart's reserved words and the packages an app depends on. */
const FlutterReserved = new Set([
  'abstract', 'as', 'assert', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'covariant',
  'default', 'deferred', 'do', 'dynamic', 'else', 'enum', 'export', 'extends', 'extension', 'external', 'factory',
  'false', 'final', 'finally', 'for', 'function', 'get', 'hide', 'if', 'implements', 'import', 'in', 'interface',
  'is', 'late', 'library', 'mixin', 'new', 'null', 'on', 'operator', 'part', 'required', 'rethrow', 'return', 'set',
  'show', 'static', 'super', 'switch', 'sync', 'this', 'throw', 'true', 'try', 'typedef', 'var', 'void', 'while',
  'with', 'yield', 'flutter', 'flutter_test', 'flutter_lints', 'cupertino_icons', 'test',
]);

/** `Field Notes` → `field-notes`: the folder name the page suggests. */
export const folderNameOf = (displayName: string): string =>
  displayName.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 40).replace(/-+$/, '');

/** `field-notes` → `com.example.fieldnotes`: the id the page suggests, to be changed. */
export const suggestedId = (name: string): string => `com.example.${name.replace(/[^a-z0-9]/g, '') || 'app'}`;

/** `Field Notes` → `FieldNotes`: the iOS target and scheme, and React Native's project name. */
export function typeNameOf(displayName: string): string {
  const words = displayName.normalize('NFD').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('');

  return /^[A-Za-z]/.test(joined) ? joined : `App${joined}`;
}

/** `field-notes` → `field_notes`: a Flutter project's name, which is a Dart package's. */
export const flutterNameOf = (name: string): string => name.replace(/-/g, '_');

const object = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * The request a page or the command line sent, checked field by field: every problem,
 * not only the first, so the page can mark each field. Nothing outside these fields
 * reaches a command, and the folder must not be there yet.
 */
export function checkRequest(raw: unknown, exists: (path: string) => boolean = existsSync): { readonly request: NewProjectRequest } | { readonly problems: readonly RequestProblem[] } {
  const value = object(raw) ?? {};
  const problems: RequestProblem[] = [];
  const kind = str(value['kind']);
  const displayName = str(value['displayName']);
  const name = str(value['name']);
  const id = str(value['id']);
  const parent = str(value['parent']);

  if (!(ScaffoldKinds as readonly string[]).includes(kind)) {
    problems.push({ code: 'kind' });
  }

  if (!DisplayName.test(displayName)) {
    problems.push({ code: 'displayName' });
  }

  if (!FolderName.test(name) || name.endsWith('-')) {
    problems.push({ code: 'name' });
  } else if (kind === 'flutter' && FlutterReserved.has(flutterNameOf(name))) {
    problems.push({ code: 'flutterName', name });
  }

  const parts = id.split('.');

  if (parts.length < 2 || id.length > 150 || !parts.every((part) => IdPart.test(part))) {
    problems.push({ code: 'id' });
  } else {
    const word = parts.find((part) => Reserved.has(part.toLowerCase()));

    if (word) {
      problems.push({ code: 'idKeyword', word });
    }
  }

  if (!parent || !isAbsolute(parent) || !exists(parent)) {
    problems.push({ code: 'parent' });
  } else if (FolderName.test(name) && exists(join(parent, name))) {
    problems.push({ code: 'exists', folder: join(parent, name) });
  }

  const github = value['github'] === undefined || value['github'] === null ? undefined : object(value['github']);
  let request: GitHubRequest | undefined;

  if (github) {
    const owner = str(github['owner']);
    const account = str(github['account']);

    if (!GitHubName.test(owner)) {
      problems.push({ code: 'owner' });
    }

    if (!GitHubName.test(account)) {
      problems.push({ code: 'account' });
    }

    request = { owner, account, visibility: github['visibility'] === 'public' ? 'public' : 'private' };
  } else if (value['github'] !== undefined && value['github'] !== null) {
    problems.push({ code: 'owner' });
  }

  if (problems.length > 0) {
    return { problems };
  }

  return { request: { kind: kind as ScaffoldKind, displayName, name, id, parent, ...(request ? { github: request } : {}) } };
}

/** The tool each kind's generator needs, checked before anything is made. */
export const ToolOf: Record<ScaffoldKind, string | undefined> = {
  expo: 'npx',
  'react-native': 'npx',
  flutter: 'flutter',
  android: undefined,
  ios: undefined,
};

/** A shell argument: quoted when it holds a space. Every argument here is checked above, so none holds a quote. */
const arg = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);

/**
 * The command that makes the app, run in the parent folder: it makes the project's folder
 * itself. Through a shell, since npx and flutter are batch files on Windows, so an
 * argument with a space is quoted here (runStep joins them with spaces).
 */
export function generatorStep(request: NewProjectRequest): BuildStep | undefined {
  const lastDot = request.id.lastIndexOf('.');

  switch (request.kind) {
    case 'expo':
      return {
        label: 'create-expo-app',
        command: 'npx',
        args: ['--yes', 'create-expo-app@latest', request.name, '--template', 'blank-typescript', '--yes'],
        cwd: request.parent,
        shell: true,
      };
    case 'react-native':
      return {
        label: 'react-native init',
        command: 'npx',
        args: [
          '--yes',
          '@react-native-community/cli@latest',
          'init',
          typeNameOf(request.displayName),
          '--directory',
          request.name,
          '--package-name',
          request.id,
          '--skip-git-init',
          '--install-pods',
          'false',
        ],
        cwd: request.parent,
        shell: true,
      };
    case 'flutter':
      return {
        label: 'flutter create',
        command: 'flutter',
        args: [
          'create',
          '--org',
          request.id.slice(0, lastDot),
          '--project-name',
          flutterNameOf(request.name),
          '--platforms',
          'android,ios',
          '--description',
          arg(request.displayName),
          request.name,
        ],
        cwd: request.parent,
        shell: true,
      };
    default:
      return undefined;
  }
}

/** Text in an Android string resource: XML, and an apostrophe is Android's own escape. */
const androidXml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, "\\'");

/** The words a template is filled in with, each escaped for the files it lands in. */
export function templateTokens(request: NewProjectRequest): Readonly<Record<string, string>> {
  return {
    __NAME__: request.name,
    __TYPE__: typeNameOf(request.displayName),
    __ID__: request.id,
    __PACKAGE_PATH__: request.id.replace(/\./g, '/'),
    __DISPLAY_XML__: androidXml(request.displayName),
    // A Swift string literal and a quoted pbxproj value read the same escapes.
    __DISPLAY_SWIFT__: request.displayName.replace(/\\/g, '\\\\').replace(/"/g, '\\"'),
    __DISPLAY_PBX__: request.displayName.replace(/\\/g, '\\\\').replace(/"/g, '\\"'),
  };
}

const fill = (text: string, tokens: Readonly<Record<string, string>>): string => text.replace(/__[A-Z_]+__/g, (token) => tokens[token] ?? token);

/** Copied byte for byte, never filled in. */
const Binary = /\.(jar|png|jpg|jpeg|webp|ico)$/i;

/**
 * Fluxon's template for a kind, copied into `target` (made here, and never one that
 * exists): names and contents filled in, `gitignore` becoming `.gitignore` (a packaged
 * dotfile can go missing), and a Gradle wrapper left executable.
 */
export function copyTemplate(from: string, target: string, tokens: Readonly<Record<string, string>>): string[] {
  const written: string[] = [];

  if (existsSync(target)) {
    throw new Error(`${target} is there already`);
  }

  const walk = (source: string, to: string): void => {
    mkdirSync(to, { recursive: true });

    for (const entry of readdirSync(source)) {
      const path = join(source, entry);
      const name = entry === 'gitignore' ? '.gitignore' : fill(entry, tokens);
      const destination = join(to, name);

      if (statSync(path).isDirectory()) {
        walk(path, destination);
        continue;
      }

      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, Binary.test(entry) ? readFileSync(path) : fill(readFileSync(path, 'utf8'), tokens), { flag: 'wx' });

      if (entry === 'gradlew') {
        chmodSync(destination, 0o755);
      }

      written.push(destination);
    }
  };

  walk(from, target);

  return written;
}

/** Where Fluxon's templates are, as `ownScript` finds its scripts: packaged, bundled, or from source. */
export function templatesFolder(): string {
  const candidates: string[] = [];
  const resources = (process as { resourcesPath?: string }).resourcesPath;

  if (resources) {
    candidates.push(join(resources, 'templates'));
  }

  const bundled = typeof __dirname === 'string' && isAbsolute(__dirname) ? __dirname : undefined;
  const here = bundled ?? import.meta.dirname ?? process.cwd();

  // src/project and out/main are two below the checkout; out/main/chunks three; the
  // packaged CLI's app.asar/out/main three below resources.
  candidates.push(join(here, '..', '..', 'templates'), join(here, '..', '..', '..', 'templates'));

  const found = candidates.find((candidate) => existsSync(join(candidate, 'android')));

  if (!found) {
    throw new Error(`Fluxon's templates are missing; looked in ${candidates.join(', ')}`);
  }

  return found;
}

/**
 * An Expo app.json with the app's own names and ids: create-expo-app names it after the
 * folder and leaves the ids out, and fluxon.yaml reads both from here.
 */
export function withExpoIds(appJson: string, request: NewProjectRequest): string {
  const parsed = JSON.parse(appJson) as Record<string, unknown>;
  const expo = object(parsed['expo']) ?? {};

  expo['name'] = request.displayName;
  expo['slug'] = request.name;
  expo['android'] = { ...(object(expo['android']) ?? {}), package: request.id };
  expo['ios'] = { ...(object(expo['ios']) ?? {}), bundleIdentifier: request.id };
  parsed['expo'] = expo;

  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * Flutter's files with the id asked for: `flutter create` makes it from `--org` and the
 * project's name (camel-cased on iOS), so it is set here instead, in the Gradle file's
 * applicationId and the Xcode project's bundle ids (its tests' as `<id>.RunnerTests`).
 * The Kotlin namespace is left as Flutter made it: it needn't match.
 */
export function withFlutterGradleId(gradle: string, id: string): string {
  return gradle.replace(/(applicationId\s*=?\s*)(["'])[^"']+\2/, `$1$2${id}$2`);
}

export function withFlutterXcodeId(pbxproj: string, id: string): string {
  return pbxproj.replace(/PRODUCT_BUNDLE_IDENTIFIER = ("?)([^";]+)\1;/g, (_match, quote: string, current: string) =>
    `PRODUCT_BUNDLE_IDENTIFIER = ${quote}${current.endsWith('.RunnerTests') ? `${id}.RunnerTests` : id}${quote};`,
  );
}

/** Flutter's app label on Android, which `flutter create` sets to the project's snake_case name. */
export const withFlutterLabel = (manifest: string, displayName: string): string =>
  manifest.replace(/(<application[^>]*?android:label=")[^"]*(")/, `$1${displayName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')}$2`);

/** The name under the icon on iOS, CFBundleDisplayName in Info.plist: Flutter's and React Native's. */
export const withPlistDisplayName = (plist: string, displayName: string): string =>
  plist.replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${displayName.replace(/&/g, '&amp;').replace(/</g, '&lt;')}$2`);

/** The name under the icon on Android, in a React Native app's string resources (its CLI writes the project's name). */
export const withAndroidAppName = (strings: string, displayName: string): string =>
  strings.replace(/(<string name="app_name">)[^<]*(<\/string>)/, (_match, open: string, close: string) => `${open}${androidXml(displayName)}${close}`);

/**
 * A React Native app's package.json and app.json: the CLI names the package after the id
 * and shows the project's PascalCase name. app.json's `name` is the component the native
 * side registers, so it stays; only `displayName` changes.
 */
export function withJsonFields(json: string, fields: Readonly<Record<string, string>>): string {
  const parsed = JSON.parse(json) as Record<string, unknown>;

  return `${JSON.stringify({ ...parsed, ...fields }, null, 2)}\n`;
}

/** The npm lock's own name, twice, kept in step with package.json's. */
export function withLockName(lock: string, name: string): string {
  const parsed = JSON.parse(lock) as Record<string, unknown>;
  const packages = object(parsed['packages']);
  const root = object(packages?.['']);

  return `${JSON.stringify({ ...parsed, name, ...(packages && root ? { packages: { ...packages, '': { ...root, name } } } : {}) }, null, 2)}\n`;
}

/** `gh repo create`'s arguments: from the new folder, its commit pushed, `origin` its remote. */
export const githubArgs = (request: NewProjectRequest & { readonly github: GitHubRequest }, folder: string): string[] => [
  'repo',
  'create',
  `${request.github.owner}/${request.name}`,
  `--${request.github.visibility}`,
  '--source',
  folder,
  '--remote',
  'origin',
  '--push',
  '--description',
  request.displayName,
];
