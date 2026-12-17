/**
 * Reads what the stores hold for a project's apps (2026-12-17): plans which keys are
 * needed, then runs stores-read.cjs once for both stores, so Keylo asks once and no key
 * reaches this process. Read-only.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

import { run } from '../../engine/exec.ts';
import { versionCodeCeiling } from '../../project/androidBuild.ts';
import { localSource } from '../../project/keys.ts';
import { findKeylo, keyloItems, type KeyloFound } from '../../project/keylo.ts';
import type { AppStoreKey, Project, SecretRef, Value } from '../../project/project.ts';
import { ownScript } from '../builds/ownScript.ts';
import { type ActionResult, actionResult, type StoreAction } from './actions.ts';
import type { ListingMetrics } from './metrics.ts';
import { type AppleAnswer, appleReleases, type PlayTrack, playReleases, problemOf, type StoreId, type StoreView } from './model.ts';

export interface AppStores {
  readonly app: string;
  readonly stores: readonly StoreView[];
}

type Problem = { readonly problem: 'noKey' | 'keyNotFound' | 'noKeylo'; readonly detail?: string };
type TextPart = { readonly env: string } | { readonly text: string };

interface PlayRead { readonly env: string; readonly ids: string[] }
interface AppleRead { readonly key: string; readonly keyId: TextPart; readonly issuer: TextPart; readonly ids: string[] }

export interface StoresPlan {
  readonly play: readonly PlayRead[];
  readonly apple: readonly AppleRead[];
  /** `--file NAME=<secret>` pairs for `keylo run`: names only. */
  readonly files: readonly string[];
  /** Paths of keys kept on this PC, by variable. */
  readonly env: Readonly<Record<string, string>>;
  /** Why an app's store can't be asked, by `<app>:<store>`. */
  readonly problems: ReadonlyMap<string, Problem>;
}

/** Which keys to hand over, each once however many apps share it. */
export async function planStores(project: Project, dir: string, keylo: KeyloFound, env: NodeJS.ProcessEnv = process.env, home = homedir(), list: typeof keyloItems = keyloItems): Promise<StoresPlan> {
  const files: string[] = [];
  const local: Record<string, string> = {};
  const problems = new Map<string, Problem>();
  const play = new Map<string, PlayRead>();
  const apple = new Map<string, AppleRead>();
  let items: ReadonlyMap<string, unknown> | undefined;

  /** A file part as a variable, or why it can't be had. */
  const file = async (ref: SecretRef, appDir: string, name: string): Promise<Problem | undefined> => {
    if (ref.kind === 'keylo') {
      if (!keylo.ok) {
        return { problem: 'noKeylo' };
      }

      items ??= await list(keylo.path);

      if (!items.has(ref.name)) {
        return { problem: 'keyNotFound', detail: ref.name };
      }

      files.push(`${name}=${ref.name}`);

      return undefined;
    }

    const source = localSource(ref, appDir, true, env, home);

    if (source?.kind !== 'localFile') {
      return { problem: 'keyNotFound', detail: `${ref.kind}:${ref.name}` };
    }

    local[name] = source.path;

    return undefined;
  };

  const text = async (value: Value, appDir: string, name: string): Promise<TextPart | Problem> => {
    if (typeof value !== 'string' && value.kind === 'keylo') {
      return (await file(value, appDir, name)) ?? { env: name };
    }

    const source = localSource(value, appDir, false, env, home);

    if (source?.kind === 'localText') {
      return { text: source.text };
    }

    if (source?.kind === 'localFile') {
      local[name] = source.path;

      return { env: name };
    }

    return { problem: 'keyNotFound', detail: typeof value === 'string' ? name : `${value.kind}:${value.name}` };
  };

  const appleKey = async (key: AppStoreKey, appDir: string): Promise<AppleRead | Problem> => {
    const of = (part: string): SecretRef => ({ kind: 'keylo', name: `${'keylo' in key ? key.keylo : ''}/${part}` });
    const parts = 'keylo' in key ? { key: of('key'), keyId: of('keyId'), issuer: of('issuer') } : key;
    const name = `FLUXON_ASC_${apple.size}`;
    const missing = await file(parts.key, appDir, `${name}_KEY`);

    if (missing) {
      return missing;
    }

    const keyId = await text(parts.keyId, appDir, `${name}_KEYID`);

    if ('problem' in keyId) {
      return keyId;
    }

    const issuer = await text(parts.issuer, appDir, `${name}_ISSUER`);

    return 'problem' in issuer ? issuer : { key: `${name}_KEY`, keyId, issuer, ids: [] };
  };

  const add = (read: { readonly ids: string[] }, id: string): void => {
    if (!read.ids.includes(id)) {
      read.ids.push(id);
    }
  };

  for (const app of project.apps) {
    const appDir = join(dir, app.root);

    if (app.android) {
      const ref = app.android.play?.key;
      // env: names are looked up per app, so only a key that means the same everywhere is shared.
      const same = ref && JSON.stringify(ref.kind === 'env' ? [ref, appDir] : ref);
      const found = same ? play.get(same) : undefined;

      if (!ref || !same) {
        problems.set(`${app.key}:play`, { problem: 'noKey' });
      } else if (found) {
        add(found, app.android.id);
      } else {
        const name = `FLUXON_PLAY_${play.size}`;
        const missing = await file(ref, appDir, name);

        if (missing) {
          problems.set(`${app.key}:play`, missing);
        } else {
          play.set(same, { env: name, ids: [app.android.id] });
        }
      }
    }

    if (app.ios) {
      const key = app.ios.appStore;
      const same = key && JSON.stringify('keylo' in key ? key : [key, appDir]);
      const found = same ? apple.get(same) : undefined;

      if (!key || !same) {
        problems.set(`${app.key}:appStore`, { problem: 'noKey' });
      } else if (found) {
        add(found, app.ios.id);
      } else {
        const before = files.length;
        const read = await appleKey(key, appDir);

        if ('problem' in read) {
          // A half-found key is not handed over at all.
          files.length = before;
          problems.set(`${app.key}:appStore`, read);
        } else {
          add(read, app.ios.id);
          apple.set(same, read);
        }
      }
    }
  }

  return { play: [...play.values()], apple: [...apple.values()], files, env: local, problems };
}

type Line = { readonly store: StoreId; readonly id: string; readonly ok: boolean; readonly status?: number; readonly error?: string; readonly appId?: string; readonly tracks?: readonly PlayTrack[] } & Partial<AppleAnswer>;

/** stores-read.cjs's stdout; any other line (Keylo's own, a warning) is skipped. */
function parseLines(output: string): Line[] {
  return output.split(/\r?\n/).flatMap((raw) => {
    if (!raw.startsWith('{')) {
      return [];
    }

    try {
      const line = JSON.parse(raw) as Line;

      return (line.store === 'play' || line.store === 'appStore') && typeof line.id === 'string' ? [line] : [];
    } catch {
      return [];
    }
  });
}

/** Each app's stores, from the plan's problems and what the stores answered. */
export function storesView(project: Project, plan: StoresPlan, output: string, refusal?: string, whole: Project = project): AppStores[] {
  const lines = parseLines(output);

  return project.apps.map((app) => {
    const one = (store: StoreId, id: string): StoreView => {
      const planned = plan.problems.get(`${app.key}:${store}`);
      const line = lines.find((each) => each.store === store && each.id === id);

      if (planned) {
        return { store, id, ok: false, ...planned };
      }

      if (!line?.ok) {
        const detail = line?.error ?? refusal;

        return { store, id, ok: false, problem: problemOf(line?.status), ...(detail ? { detail } : {}) };
      }

      return store === 'play'
        ? { store, id, ok: true, releases: playReleases(line.tracks ?? [], app.android?.versionCodeBase, versionCodeCeiling(whole, app)) }
        : { store, id, ok: true, ...(line.appId ? { appId: line.appId } : {}), ...(line.submission ? { submission: line.submission } : {}), releases: appleReleases({ versions: line.versions ?? [], builds: line.builds ?? [] }) };
    };

    return { app: app.key, stores: [...(app.ios ? [one('appStore', app.ios.id)] : []), ...(app.android ? [one('play', app.android.id)] : [])] };
  });
}

/** One helper script under one `keylo run` with the plan's keys: what it said, and Keylo's last word when it was refused. */
async function runPlan(plan: StoresPlan, keylo: KeyloFound, dir: string, name: string, args: readonly unknown[]): Promise<{ output: string; refusal?: string }> {
  const script = [ownScript(name), ...args.map((each) => Buffer.from(JSON.stringify(each)).toString('base64'))];
  const options = { timeoutMs: 180_000, cwd: dir, env: plan.env };
  const result =
    plan.files.length > 0 && keylo.ok
      ? await run(keylo.path, ['run', ...plan.files.flatMap((each) => ['--file', each]), '--', 'node', ...script], options)
      : await run('node', script, options);
  const refusal = result.code === 0 ? undefined : result.stderr.trim().split(/\r?\n/).at(-1)?.slice(0, 300) || `exited with ${result.code}`;

  return { output: result.stdout.toString('utf8'), ...(refusal ? { refusal } : {}) };
}

const asked = (plan: StoresPlan): boolean => plan.play.length + plan.apple.length > 0;

/** Asks both stores. Keylo may ask for the identity check, once. */
export async function readStores(project: Project, dir: string): Promise<AppStores[]> {
  const keylo = await findKeylo();
  const plan = await planStores(project, dir, keylo);

  if (!asked(plan)) {
    return storesView(project, plan, '');
  }

  const { output, refusal } = await runPlan(plan, keylo, dir, 'stores-read.cjs', [{ play: plan.play, apple: plan.apple }]);

  return storesView(project, plan, output, refusal);
}

/** The project with one app on one store, so only that store's key is handed over. */
export function narrowed(project: Project, app: string, store: StoreId): Project {
  return {
    ...project,
    apps: project.apps
      .filter((each) => each.key === app)
      .map((each) => {
        const { android, ios, ...rest } = each;

        return { ...rest, ...(store === 'play' && android ? { android } : {}), ...(store === 'appStore' && ios ? { ios } : {}) };
      }),
  };
}

/**
 * Does one confirmed action (actions.ts) and reads that store again, in one `keylo run`.
 * `view` is undefined when the store couldn't be asked at all.
 */
export async function actOnStore(project: Project, dir: string, action: StoreAction): Promise<{ result: ActionResult; view?: StoreView }> {
  const keylo = await findKeylo();
  const only = narrowed(project, action.app, action.store);
  const [app] = only.apps;
  const plan = await planStores(only, dir, keylo);

  if (!app || !asked(plan)) {
    const view = storesView(only, plan, '', undefined, project)[0]?.stores[0];

    return { result: { ok: false, steps: [], error: view && !view.ok ? (view.detail ?? view.problem) : '' }, ...(view ? { view } : {}) };
  }

  const ceiling = versionCodeCeiling(project, app);
  const range = action.store === 'play' ? { base: app.android?.versionCodeBase ?? 0, ...(ceiling !== undefined && Number.isFinite(ceiling) ? { ceiling } : {}) } : {};
  const { app: _app, store: _store, ...what } = action;
  const { output, refusal } = await runPlan(plan, keylo, dir, 'stores-act.cjs', [{ play: plan.play, apple: plan.apple }, { ...what, ...range }]);
  const result = actionResult(output, refusal);
  const view = storesView(only, plan, output, refusal, project)[0]?.stores[0];

  return { result, ...(view ? { view } : {}) };
}

/** Every listing's figures and reviews: one `keylo run`, each listing once however many apps share it. */
export async function readMetrics(project: Project, dir: string): Promise<ListingMetrics[]> {
  const keylo = await findKeylo();
  const plan = await planStores(project, dir, keylo);
  // Google's download files are kept by developer number, which only the Console address holds.
  const developers = Object.fromEntries(project.apps.flatMap(({ android }) => {
    const number = /\/developers\/(\d+)\//.exec(android?.play?.console ?? '')?.[1];

    return android && number ? [[android.id, number]] : [];
  }));
  const { output, refusal } = asked(plan) ? await runPlan(plan, keylo, dir, 'stores-metrics.cjs', [{ play: plan.play.map((each) => ({ ...each, developers })), apple: plan.apple }]) : { output: '' };

  return metricsView(project, plan, output, refusal);
}

export function metricsView(project: Project, plan: StoresPlan, output: string, refusal?: string): ListingMetrics[] {
  const lines = output.split(/\r?\n/).flatMap((raw) => {
    try {
      return raw.startsWith('{"store":') ? [JSON.parse(raw) as { store: StoreId; id: string; error?: string; status?: number; parts?: ListingMetrics['parts'] }] : [];
    } catch {
      return [];
    }
  });
  const listings = new Map<string, ListingMetrics>();

  for (const app of project.apps) {
    for (const [store, id] of [['appStore', app.ios?.id], ['play', app.android?.id]] as const) {
      if (!id) {
        continue;
      }

      const before = listings.get(`${store}:${id}`);
      const planned = plan.problems.get(`${app.key}:${store}`);

      // A watch app with no key of its own shares the phone's listing and its answer.
      if (before && (planned || before.parts)) {
        listings.set(`${store}:${id}`, { ...before, apps: [...before.apps, app.key] });
        continue;
      }

      const line = lines.find((each) => each.store === store && each.id === id);
      const detail = planned?.detail ?? line?.error ?? (line ? undefined : refusal);

      listings.set(`${store}:${id}`, {
        store,
        id,
        apps: [...(before?.apps ?? []), app.key],
        ...(planned ? { problem: planned.problem } : line?.parts ? { parts: line.parts } : { problem: problemOf(line?.status) }),
        ...(detail ? { detail } : {}),
      });
    }
  }

  return [...listings.values()];
}
