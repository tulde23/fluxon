/**
 * The setup steps' checks, without Electron (2026-12-01): which Keylo keys a fluxon.yaml
 * could name, and the plan a page sends back, field by field, before any of it reaches the
 * file (src/main/setup.ts).
 */
import type { SetupKeys, SetupPlan } from '../modules/settings/api.ts';
import type { DetectedAndroid, DetectedApp, DetectedDevices, DetectedIos } from './detect.ts';
import { Frameworks } from './project.ts';

/** The parts a key with several is stored as, under its own name: Keylo's `<name>/<part>`. */
const SigningParts = ['keystore', 'alias', 'storePassword'] as const;
const AppStoreParts = ['key', 'keyId', 'issuer'] as const;
const KnownParts = new Set<string>([...SigningParts, 'keyPassword', ...AppStoreParts, 'keychain']);

/**
 * The Keylo keys a fluxon.yaml could name, from the items' names alone: a signing key is a
 * name with a keystore, alias and store password under it; an App Store Connect key one with
 * a key, key id and issuer; a Play key a single item that is no other key's part.
 */
export function keyCandidates(names: Iterable<string>): Omit<SetupKeys, 'keylo'> {
  const all = new Set(names);
  const prefixes = new Set([...all].map((name) => name.slice(0, name.lastIndexOf('/'))).filter(Boolean));
  const has = (prefix: string, parts: readonly string[]) => parts.every((part) => all.has(`${prefix}/${part}`));
  const sorted = (list: Iterable<string>) => [...list].sort((a, b) => a.localeCompare(b));

  return {
    signing: sorted([...prefixes].filter((prefix) => has(prefix, SigningParts))),
    appStore: sorted([...prefixes].filter((prefix) => has(prefix, AppStoreParts))),
    play: sorted([...all].filter((name) => name.includes('/') && !KnownParts.has(name.slice(name.lastIndexOf('/') + 1)))),
  };
}

export const Name = /^[a-z][a-z0-9-]{0,39}$/;
const Id = /^[A-Za-z0-9._-]{1,200}$/;
const Path = /^[A-Za-z0-9._/ -]{1,200}$/;
const KeyloName = /^[A-Za-z0-9._/-]{1,200}$/;
const Team = /^[A-Z0-9]{10}$/;
const Scheme = /^[A-Za-z0-9 ._-]{1,100}$/;
const Version = /^[A-Za-z0-9._/#-]{1,200}$/;

const str = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value.trim()) && !value.includes('..') ? value.trim() : undefined);

const object = (value: unknown): Record<string, unknown> | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

function cleanAndroid(raw: unknown): DetectedAndroid | undefined {
  const value = object(raw);

  if (!value) {
    return undefined;
  }

  const base = typeof value['versionCodeBase'] === 'number' && Number.isInteger(value['versionCodeBase']) && value['versionCodeBase'] > 0 && value['versionCodeBase'] < 1e9 ? value['versionCodeBase'] : undefined;
  const fields = {
    root: str(value['root'], Path),
    module: str(value['module'], Name),
    id: str(value['id'], Id),
    versionCodeBase: base,
    signingKeylo: str(value['signingKeylo'], KeyloName),
    playKeylo: str(value['playKeylo'], KeyloName),
  };

  return Object.fromEntries(Object.entries(fields).filter(([, part]) => part !== undefined)) as DetectedAndroid;
}

function cleanIos(raw: unknown): DetectedIos | undefined {
  const value = object(raw);

  if (!value) {
    return undefined;
  }

  const env = object(value['appStoreEnv']);
  const keys = Array.isArray(value['appStoreKeys'])
    ? value['appStoreKeys']
        .map(object)
        .filter((key): key is Record<string, unknown> => key !== undefined)
        .map((key) => ({ id: str(key['id'], Id), path: str(key['path'], /^~\/[A-Za-z0-9._/ -]{1,200}$/) }))
        .filter((key): key is { id: string; path: string } => key.id !== undefined && key.path !== undefined)
        .slice(0, 10)
    : undefined;
  const fields = {
    root: str(value['root'], Path),
    scheme: str(value['scheme'], Scheme),
    id: str(value['id'], Id),
    team: str(value['team'], Team),
    appStoreKeylo: str(value['appStoreKeylo'], KeyloName),
    ...(keys && keys.length > 0 ? { appStoreKeys: keys } : {}),
    ...(env && str(env['file'], Path)
      ? {
          appStoreEnv: Object.fromEntries(
            Object.entries({ file: str(env['file'], Path), key: str(env['key'], /^[A-Z_][A-Z0-9_]{0,80}$/), keyId: str(env['keyId'], /^[A-Z_][A-Z0-9_]{0,80}$/), issuer: str(env['issuer'], /^[A-Z_][A-Z0-9_]{0,80}$/) }).filter(([, part]) => part !== undefined),
          ),
        }
      : {}),
  };

  return Object.fromEntries(Object.entries(fields).filter(([, part]) => part !== undefined)) as DetectedIos;
}

/** A link fluxon.yaml will accept (project.ts LinkPattern): https or an app's own scheme. */
const Link = /^(?!(?:javascript|file|content|intent|data|about|blob):)[a-z][a-z0-9+.-]{0,30}:\S{1,500}$/i;
const Capability = /^[A-Za-z0-9_.-]{1,80}$/;
const Label = /^[^\r\n:#]{1,60}$/;

/** The devices block from the page: rows with a bad part are dropped, never written. */
function cleanDevices(raw: unknown): DetectedDevices | undefined {
  const value = object(raw);

  if (!value) {
    return undefined;
  }

  const rows = (list: unknown) => (Array.isArray(list) ? list.slice(0, 30).map(object).filter((row): row is Record<string, unknown> => row !== undefined) : []);
  const label = (text: unknown) => (typeof text === 'string' && Label.test(text.trim()) ? text.trim() : undefined);
  const links = rows(value['links'])
    .map((row) => ({ name: label(row['name']), url: typeof row['url'] === 'string' && Link.test(row['url'].trim()) ? row['url'].trim() : undefined }))
    .filter((row): row is { name: string; url: string } => row.name !== undefined && row.url !== undefined);
  const pushes = rows(value['pushes'])
    .map((row) => ({ name: label(row['name']), file: str(row['file'], Path) }))
    .filter((row): row is { name: string; file: string } => row.name !== undefined && row.file !== undefined);
  const typing = Array.isArray(value['typing'])
    ? value['typing'].filter((item): item is string => typeof item === 'string' && item.trim() !== '' && item.length <= 200 && !/[\r\n]/.test(item)).map((item) => item.trim()).slice(0, 30)
    : [];
  const wearRaw = object(value['wear']);
  const phone = typeof wearRaw?.['phone'] === 'string' && Capability.test(wearRaw['phone']) ? wearRaw['phone'] : undefined;
  const watch = typeof wearRaw?.['watch'] === 'string' && Capability.test(wearRaw['watch']) ? wearRaw['watch'] : undefined;

  return {
    ...(links.length ? { links } : {}),
    ...(pushes.length ? { pushes } : {}),
    ...(typing.length ? { typing } : {}),
    ...(phone || watch ? { wear: { ...(phone ? { phone } : {}), ...(watch ? { watch } : {}) } } : {}),
  };
}

/** A plan from the page, checked field by field; anything off is dropped or refused. */
export function cleanPlan(raw: unknown): SetupPlan {
  const value = object(raw);
  const name = typeof value?.['name'] === 'string' ? value['name'].trim().slice(0, 100) : '';

  if (!value || !name || /[\r\n]/.test(name) || !Array.isArray(value['apps']) || value['apps'].length === 0 || value['apps'].length > 20) {
    throw new Error('Not a setup plan');
  }

  const apps: DetectedApp[] = value['apps'].map((entry: unknown) => {
    const app = object(entry);
    const key = str(app?.['key'], Name);
    const framework = Frameworks.find((choice) => choice === app?.['framework']);
    const root = typeof app?.['root'] === 'string' && (app['root'] === '.' || Path.test(app['root'])) && !app['root'].includes('..') ? app['root'] : undefined;

    if (!app || !key || !framework || !root) {
      throw new Error('Not an app the file can hold');
    }

    const android = cleanAndroid(app['android']);
    const ios = cleanIos(app['ios']);
    const version = str(app['version'], Version);

    return { key, framework, root, ...(android ? { android } : {}), ...(ios ? { ios } : {}), ...(version ? { version } : {}) };
  });

  const marketing = str(value['marketing'], Version);
  const devices = cleanDevices(value['devices']);

  return { name, apps, ...(marketing ? { marketing } : {}), numbers: value['numbers'] === 'file' ? 'file' : 'store', ...(devices ? { devices } : {}) };
}
