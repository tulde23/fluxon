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
import { run, runShellOnMac } from '../../engine/exec.ts';
import { macCheckout } from '../../engine/projects.ts';
import { macHost } from '../../engine/settings.ts';
import { repoRoot } from '../../engine/repo.ts';
import { AppStoreClient } from '../../project/appStore.ts';
import { readKey } from '../../project/iosBuild.ts';
import { findKeylo, keyloItems, keyloReadText, keyloSave } from '../../project/keylo.ts';
import { type KeyTestLine, parseKeyTest } from '../../project/keyTest.ts';
import { KeyParts, planImport, rewriteForKeylo, runImport } from '../../project/keys.ts';
import { KeychainSecret, type ListedKind, projectKeys } from '../../project/keyStatus.ts';
import { type Project, ProjectFileName, readProject } from '../../project/project.ts';
import { createT } from '../../shared/i18n.ts';
import { ownScript } from '../builds/ownScript.ts';
import type { KeyKindId, KeyPartInput, KeysView, KeyTestView } from './api.ts';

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
    await keyloSave(keylo, name, value, notes);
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

  const result = await runImport(keylo, plan, { host: macHost(), macRepo: macCheckout(), projectName: loaded.project.name });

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

/**
 * Test, for a key Keylo has (2026-12-01): uses it as a build would and says each step.
 * Signing and Play run key-check.cjs under `keylo run --file`, so their values reach only
 * that process. App Store Connect's key is read here and signs a token, as a TestFlight
 * build's does (iosBuild.ts `readKey`), and the Mac's keychain password goes to ssh's
 * stdin, as a signing job's does. Nothing returned holds a value. Keylo may ask for the
 * identity check.
 */
export async function testKey(kind: ListedKind, apps: readonly string[]): Promise<KeyTestView> {
  const { row } = await rowFor(kind, apps);
  const name = row.target;

  if (row.state !== 'inKeylo' || !name) {
    throw new Error(t('keylo.errors.changed'));
  }

  const keylo = await needKeylo();
  const project = loadProject()?.project;
  const ofApps = (project?.apps ?? []).filter((app) => row.apps.includes(app.key));
  let lines: KeyTestLine[];

  if (kind === 'signing' || kind === 'play') {
    const files =
      kind === 'play'
        ? [`FLUXON_PLAY_KEY=${name}`]
        : [
            `FLUXON_KS=${name}/keystore`,
            `FLUXON_ALIAS=${name}/alias`,
            `FLUXON_STOREPASS=${name}/storePassword`,
            ...(row.parts.some((part) => part.id === 'keyPassword' && part.present) ? [`FLUXON_KEYPASS=${name}/keyPassword`] : []),
          ];
    const packages = kind === 'play' ? ofApps.flatMap((app) => (app.android ? ['--package', app.android.id] : [])) : [];
    const args = ['run', ...files.flatMap((file) => ['--file', file]), '--', process.execPath, ownScript('key-check.cjs'), kind, ...packages];
    const result = await run(keylo, args, { timeoutMs: 180_000, env: { ELECTRON_RUN_AS_NODE: '1' } });

    lines = parseKeyTest(result.stdout.toString('utf8'));

    // Keylo itself refusing (a declined identity check) leaves no step at all.
    if (lines.length === 0) {
      lines = [{ step: 'read', ok: false, detail: result.stderr.trim().split(/\r?\n/).at(-1) || `keylo run exited with ${result.code}` }];
    }
  } else if (kind === 'appStore') {
    lines = await testAppStore(name, keylo, ofApps.flatMap((app) => (app.ios ? [app.ios.id] : [])));
  } else {
    lines = await testKeychain(keylo);
  }

  return { ok: lines.every((line) => line.ok), lines: lines.map((line) => ({ ok: line.ok, text: testWords(line) })) };
}

async function testAppStore(name: string, keylo: string, bundleIds: readonly string[]): Promise<KeyTestLine[]> {
  const found = await findKeylo();
  const credentials = found.ok ? await readKey({ key: { keylo: `${name}/key` }, keyId: { keylo: `${name}/keyId` }, issuer: { keylo: `${name}/issuer` } }, found) : { missing: keylo };

  if ('missing' in credentials) {
    return [{ step: 'read', ok: false, detail: credentials.missing }];
  }

  const lines: KeyTestLine[] = [{ step: 'read', ok: true }];
  let client: AppStoreClient;

  try {
    client = new AppStoreClient(credentials);
  } catch (error) {
    return [...lines, { step: 'token', ok: false, detail: error instanceof Error ? error.message : String(error) }];
  }

  for (const bundleId of bundleIds) {
    try {
      await client.appId(bundleId);
      lines.push({ step: 'storeApp', ok: true, detail: bundleId });
    } catch (error) {
      lines.push({ step: 'storeApp', ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  return lines;
}

async function testKeychain(keylo: string): Promise<KeyTestLine[]> {
  const password = await keyloReadText(keylo, KeychainSecret);

  if (!password) {
    return [{ step: 'read', ok: false }];
  }

  // As a signing job unlocks it (builds/service.ts): the password from stdin, into `security`.
  const unlock = 'IFS= read -r FLUXON_PW; printf "%s\n" "$FLUXON_PW" | security unlock-keychain ~/Library/Keychains/login.keychain-db >/dev/null 2>&1; code=$?; unset FLUXON_PW; exit $code';
  const result = await runShellOnMac(unlock, { input: `${password}\n`, timeoutMs: 30_000 });
  const host = macHost();

  // ssh's own failure is 255: the Mac wasn't reached, which says nothing of the password.
  if (result.code === 255) {
    return [{ step: 'read', ok: true }, { step: 'mac', ok: false, detail: result.stderr.trim().split(/\r?\n/).at(-1) || host }];
  }

  return [{ step: 'read', ok: true }, { step: 'keychain', ok: result.code === 0, detail: host }];
}

function testWords(line: KeyTestLine): string {
  const detail = line.detail ?? '';

  return t(`keylo.test.steps.${line.step}.${line.ok ? 'ok' : 'bad'}` as 'keylo.test.steps.read.ok', { detail });
}
