/**
 * What can be done to a release from the Stores tab (2026-12-17), and the check every request
 * passes in main before anything is run. Pure: stores-act.cjs does the work, and checks again
 * against the store as it is by then.
 */
import type { Project } from '../../project/project.ts';
import type { StoreId, StoreRelease, StoreView } from './model.ts';

/** Play's tracks in the order a build moves through them; a form's own (`wear:`) keep its prefix. */
const Ladder = ['internal', 'alpha', 'beta', 'production'] as const;

/** Google refuses longer notes per language; Apple's What's New is longer. */
export const NotesLimit: Readonly<Record<StoreId, number>> = { play: 500, appStore: 4000 };
export const ReplyLimit: Readonly<Record<StoreId, number>> = { play: 350, appStore: 5970 };

export type StoreAction = { readonly app: string; readonly store: StoreId } & (
  | { readonly kind: 'promote'; readonly from: string; readonly to: string; readonly code: number; readonly percent?: number; readonly notes?: string }
  | { readonly kind: 'rollout'; readonly track: string; readonly code: number; readonly change: number | 'halt' | 'resume' | 'complete' }
  | { readonly kind: 'submit'; readonly build: string; readonly version: string; readonly notes?: string; readonly release: 'MANUAL' | 'AFTER_APPROVAL'; readonly phased: boolean; readonly submit: boolean }
  | { readonly kind: 'cancel'; readonly submission: string }
  | { readonly kind: 'release'; readonly version: string }
  | { readonly kind: 'phased'; readonly version: string; readonly state: 'ACTIVE' | 'PAUSED' | 'COMPLETE' }
  | { readonly kind: 'reply'; readonly review: string; readonly text: string }
  | { readonly kind: 'analytics' }
);

/** The tracks a build on `track` can move up to. A closed track people name moves as `alpha` does. */
export function tracksAbove(track: string): string[] {
  const form = /^([^:]+:)/.exec(track)?.[1] ?? '';
  const name = track.slice(form.length);
  const at = Ladder.indexOf(name as (typeof Ladder)[number]);

  return Ladder.slice(at < 0 ? 2 : at + 1).map((each) => `${form}${each}`);
}

/** Those that don't already hold this build or a newer one: the store would refuse it there. */
export function openTracks(store: StoreView, release: StoreRelease): string[] {
  const held = store.ok ? store.releases.filter((each) => each.state !== 'draft' && Number(each.build) >= Number(release.build)).map((each) => each.where) : [];

  return tracksAbove(release.where).filter((track) => !held.includes(track));
}

export type Offer = 'promote' | 'raise' | 'pause' | 'resume' | 'finish' | 'submit' | 'cancel' | 'release';

/** What a release's row offers. A draft, or one waiting on Google, offers nothing. */
export function offers(store: StoreView, release: StoreRelease): Offer[] {
  if (!store.ok) {
    return [];
  }

  if (store.store === 'play') {
    const rolling: Offer[] = release.state === 'rollingOut' ? ['raise', 'pause', 'finish'] : release.state === 'paused' ? ['resume'] : [];
    const up: Offer[] = release.stage === 'testing' && release.state === 'released' && openTracks(store, release).length > 0 ? ['promote'] : [];

    return release.percent === undefined ? up : rolling;
  }

  if (release.where === 'testFlight') {
    const appStore = store.releases.filter((each) => each.where === 'appStore');
    const busy = appStore.some((each) => ['waiting', 'inReview', 'approved', 'processing'].includes(each.state));
    const out = appStore.some((each) => each.stage === 'live' && each.build !== undefined && each.build === release.build && each.version === release.version);

    return release.buildId && !busy && !out ? ['submit'] : [];
  }

  if (!release.versionId) {
    return [];
  }

  if ((release.state === 'waiting' || release.state === 'inReview') && store.submission) {
    return ['cancel'];
  }

  return release.held ? ['release'] : release.state === 'rollingOut' ? ['pause', 'finish'] : release.state === 'paused' ? ['resume', 'finish'] : [];
}

const isText = (value: unknown, limit: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= limit;
const isTrack = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][\w:. -]{0,79}$/.test(value);
const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w:.=-]{1,200}$/.test(value);
const isCode = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_100_000_000;
const isShare = (value: unknown): value is number => typeof value === 'number' && value > 0 && value < 100;
const isVersion = (value: unknown): value is string => typeof value === 'string' && /^\d{1,5}(\.\d{1,5}){0,2}$/.test(value);

/** A request from the window as an action, or undefined: every field is checked, and any other dropped. */
export function parseAction(raw: unknown, project: Pick<Project, 'apps'>): StoreAction | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined;
  }

  const from = raw as Record<string, unknown>;
  const target = project.apps.find((each) => each.key === from['app']);
  const store = from['store'];

  if (!target || (store !== 'play' && store !== 'appStore') || !(store === 'play' ? target.android : target.ios)) {
    return undefined;
  }

  const base = { app: target.key, store } as const;
  const notes = from['notes'];

  if (notes !== undefined && !isText(notes, NotesLimit[store])) {
    return undefined;
  }

  const withNotes = notes === undefined ? {} : { notes: notes.trim() };

  if (from['kind'] === 'reply') {
    return isId(from['review']) && isText(from['text'], ReplyLimit[store]) ? { ...base, kind: 'reply', review: from['review'], text: from['text'].trim() } : undefined;
  }

  if (store === 'play') {
    if (from['kind'] === 'promote') {
      const percent = from['percent'];

      return isTrack(from['from']) && isTrack(from['to']) && tracksAbove(from['from']).includes(from['to']) && isCode(from['code']) && (percent === undefined || isShare(percent))
        ? { ...base, kind: 'promote', from: from['from'], to: from['to'], code: from['code'], ...(percent === undefined ? {} : { percent }), ...withNotes }
        : undefined;
    }

    const change = from['change'];

    return from['kind'] === 'rollout' && isTrack(from['track']) && isCode(from['code']) && (change === 'halt' || change === 'resume' || change === 'complete' || isShare(change))
      ? { ...base, kind: 'rollout', track: from['track'], code: from['code'], change }
      : undefined;
  }

  switch (from['kind']) {
    case 'submit': {
      const release = from['release'];

      return isId(from['build']) && isVersion(from['version']) && (release === 'MANUAL' || release === 'AFTER_APPROVAL')
        ? { ...base, kind: 'submit', build: from['build'], version: from['version'], release, phased: from['phased'] === true, submit: from['submit'] === true, ...withNotes }
        : undefined;
    }

    case 'cancel':
      return isId(from['submission']) ? { ...base, kind: 'cancel', submission: from['submission'] } : undefined;
    case 'release':
      return isId(from['version']) ? { ...base, kind: 'release', version: from['version'] } : undefined;

    case 'phased': {
      const state = from['state'];

      return isId(from['version']) && (state === 'ACTIVE' || state === 'PAUSED' || state === 'COMPLETE') ? { ...base, kind: 'phased', version: from['version'], state } : undefined;
    }

    case 'analytics':
      return { ...base, kind: 'analytics' };
    default:
      return undefined;
  }
}

/** What an action did, step by step, and why it stopped when it did. */
export interface ActionResult {
  readonly ok: boolean;
  readonly steps: readonly { readonly step: string; readonly values: Readonly<Record<string, string>> }[];
  readonly error?: string;
}

/** stores-act.cjs's own lines. No `done` and no `failed` is a run that ended early. */
export function actionResult(output: string, refusal?: string): ActionResult {
  const steps: { step: string; values: Record<string, string> }[] = [];
  let ok = false;
  let error: string | undefined;

  for (const raw of output.split(/\r?\n/)) {
    if (!raw.startsWith('{"act":')) {
      continue;
    }

    try {
      const { act, step, ...rest } = JSON.parse(raw) as Record<string, unknown>;

      if (act === 'step' && typeof step === 'string') {
        steps.push({ step, values: Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, String(value)])) });
      } else if (act === 'done') {
        ok = true;
      } else if (act === 'failed') {
        error = String(rest['error'] ?? '');
      }
    } catch {
      // A line cut short says nothing that can be used.
    }
  }

  return { ok, steps, ...(ok ? {} : { error: error ?? refusal ?? '' }) };
}
