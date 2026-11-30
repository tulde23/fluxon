/**
 * Settings → Keys in the main process (2026-11-30): the window's project's keys against
 * Keylo, adding the parts a key lacks, and moving a key kept elsewhere into Keylo.
 *
 * Built for somebody who has just installed Keylo: the list says what `fluxon.yaml`
 * needs, and each key can be typed in or chosen as a file. A file is read by Keylo
 * itself; typed text goes to it on stdin (`keyloSave`). Nothing here returns, logs or
 * keeps a value, and a part Keylo already has is refused rather than replaced: changing
 * a key is Keylo's own job.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import settingsText from '../../../locales/en-US/settings.json';
import { macHost, macRepo } from '../../engine/settings.ts';
import { repoRoot } from '../../engine/repo.ts';
import { findKeylo, keyloItems, keyloSave } from '../../project/keylo.ts';
import { KeyParts, planImport, rewriteForKeylo, runImport } from '../../project/keys.ts';
import { type ListedKind, projectKeys } from '../../project/keyStatus.ts';
import { type Project, ProjectFileName, readProject } from '../../project/project.ts';
import { createT } from '../../shared/i18n.ts';
import type { KeyKindId, KeyPartInput, KeysView } from './api.ts';

const t = createT(settingsText);

const KeyloName = /^[A-Za-z0-9._/-]+$/;

/** The longest text a key part may be: a password or an id, never a file's contents. */
const MaxText = 4096;

export const isKeyKind = (value: unknown): value is KeyKindId => typeof value === 'string' && (value === 'keychain' || Object.hasOwn(KeyParts, value));

function loadProject(): { file: string; project: Project | undefined } | undefined {
  const file = join(repoRoot(), ProjectFileName);

  return existsSync(file) ? { file, project: readProject(file).project } : undefined;
}

export async function keysView(): Promise<KeysView> {
  const keylo = await findKeylo(true);
  const keyloState: KeysView['keylo'] = keylo.ok ? { ok: true, version: keylo.version } : keylo.old ? { ok: false, old: keylo.old.version } : { ok: false };
  const loaded = loadProject();

  if (!loaded) {
    return { keylo: keyloState, file: null, broken: false, keys: [] };
  }

  if (!loaded.project) {
    return { keylo: keyloState, file: loaded.file, broken: true, keys: [] };
  }

  let items = new Map<string, string | undefined>();
  let listError: string | undefined;

  if (keylo.ok) {
    try {
      items = await keyloItems(keylo.path);
    } catch (error) {
      listError = error instanceof Error ? error.message : String(error);
    }
  }

  return { keylo: keyloState, file: loaded.file, broken: false, keys: projectKeys(loaded.project, items), ...(listError ? { listError } : {}) };
}

/** The window's request, checked against the project: a row it shows, by kind and apps. */
async function rowFor(kind: ListedKind, apps: readonly string[]) {
  const view = await keysView();
  const wanted = [...apps].sort().join('|');
  const row = view.keys.find((key) => key.kind === kind && [...key.apps].sort().join('|') === wanted);

  if (!row || !view.file) {
    throw new Error(t('keylo.errors.changed'));
  }

  return { view, row, file: view.file };
}

async function needKeylo(): Promise<string> {
  const keylo = await findKeylo(true);

  if (!keylo.ok) {
    throw new Error(t('keylo.errors.noKeylo'));
  }

  return keylo.path;
}

export async function createKey(kind: ListedKind, apps: readonly string[], target: string, inputs: Readonly<Record<string, KeyPartInput>>): Promise<KeysView> {
  const { row, file } = await rowFor(kind, apps);

  if (row.state !== 'notSet' && row.state !== 'missing') {
    throw new Error(t('keylo.errors.changed'));
  }

  // The name is the row's own: the yaml's for a `keylo:` key, Fluxon's for a new one.
  if (!row.target || row.target !== target || !KeyloName.test(target)) {
    throw new Error(t('keylo.errors.changed'));
  }

  const keylo = await needKeylo();
  const items = await keyloItems(keylo);
  const wanted = row.parts.filter((part) => !part.present);
  const values: { name: string; value: { file: string } | { text: string } }[] = [];

  for (const part of wanted) {
    const input = inputs[part.id];

    if (!input) {
      if (part.optional) {
        continue;
      }

      throw new Error(t('keylo.errors.partNeeded'));
    }

    if (items.has(part.name)) {
      throw new Error(t('keylo.errors.taken', { name: part.name }));
    }

    if (part.asFile) {
      if (!('file' in input) || typeof input.file !== 'string' || !existsSync(input.file) || !statSync(input.file).isFile()) {
        throw new Error(t('keylo.errors.noFile'));
      }

      values.push({ name: part.name, value: { file: input.file } });
    } else {
      if (!('text' in input) || typeof input.text !== 'string' || input.text.length === 0 || input.text.length > MaxText) {
        throw new Error(t('keylo.errors.partNeeded'));
      }

      values.push({ name: part.name, value: { text: input.text } });
    }
  }

  const project = loadProject()?.project?.name ?? 'project';
  const notes = kind === 'keychain' ? 'Fluxon: the Mac login keychain password, for TestFlight builds; added in Settings.' : `Fluxon: ${kind} for ${project} (${row.apps.join(', ')}), added in Settings.`;

  for (const { name, value } of values) {
    await keyloSave(keylo, name, value, row.category, notes);
  }

  // A key the yaml didn't name yet: point the apps at it, as an import does.
  if (row.state === 'notSet' && kind !== 'keychain') {
    writeFileSync(file, rewriteForKeylo(readFileSync(file, 'utf8'), { groups: [{ kind, target: `keylo:${target}`, apps: row.apps, parts: [] }], notFound: [] }), 'utf8');
  }

  return keysView();
}

export async function importKey(kind: ListedKind, apps: readonly string[]): Promise<KeysView> {
  const { row, file } = await rowFor(kind, apps);

  if (row.state !== 'elsewhere') {
    throw new Error(t('keylo.errors.changed'));
  }

  const loaded = loadProject();

  if (!loaded?.project) {
    throw new Error(t('keylo.errors.changed'));
  }

  const full = planImport(loaded.project, dirname(file));
  const groups = full.groups.filter((group) => group.kind === kind && group.apps.some((app) => row.apps.includes(app)));

  if (groups.length === 0) {
    throw new Error(t('keylo.errors.notFound'));
  }

  const plan = { groups, notFound: [] };
  const keylo = await needKeylo();
  const items = await keyloItems(keylo);
  const taken = groups.flatMap((group) => group.parts.map((part) => part.name)).filter((name) => items.has(name));

  if (taken.length > 0) {
    throw new Error(t('keylo.errors.taken', { name: taken.join(', ') }));
  }

  const result = await runImport(keylo, plan, { host: macHost(), macRepo: macRepo(), projectName: loaded.project.name });

  if (result.checkFailed !== undefined) {
    throw new Error(t('keylo.errors.checkFailed', { error: result.checkFailed }));
  }

  if (result.mismatched.length > 0) {
    throw new Error(t('keylo.errors.mismatch', { names: result.mismatched.join(', ') }));
  }

  writeFileSync(file, rewriteForKeylo(readFileSync(file, 'utf8'), plan), 'utf8');

  return keysView();
}

/** What the file picker offers for a key's file part. */
export function keyFileFilters(kind: ListedKind, part: string): { name: string; extensions: string[] }[] {
  const any = { name: t('keylo.files.any'), extensions: ['*'] };

  if (kind === 'signing' && part === 'keystore') {
    return [{ name: t('keylo.files.keystore'), extensions: ['jks', 'keystore', 'p12'] }, any];
  }

  if (kind === 'play') {
    return [{ name: t('keylo.files.play'), extensions: ['json'] }, any];
  }

  return kind === 'appStore' && part === 'key' ? [{ name: t('keylo.files.appStore'), extensions: ['p8'] }, any] : [any];
}
