/**
 * The stores' answers (stores-read.cjs) as what the Stores tab and `fluxon stores` show:
 * per app and store, what is live, in review and in testing. Pure, so it is tested
 * without a store.
 */
import type { Capture } from '../../engine/captures.ts';
import type { Job } from '../builds/api.ts';
import type { Project } from '../../project/project.ts';
import type { StoreSite } from './api.ts';

export const Stages = ['live', 'review', 'testing'] as const;
export type Stage = (typeof Stages)[number];

export const ReleaseStates = [
  'released', 'rollingOut', 'paused', 'draft', 'notSent', 'queued', 'waiting', 'inReview',
  'approved', 'rejected', 'withdrawn', 'processing', 'testing', 'failed', 'removed', 'other',
] as const;
export type ReleaseState = (typeof ReleaseStates)[number];

export interface StoreRelease {
  readonly stage: Stage;
  /** Play's track (`production`, `wear:internal`), or `appStore` and `testFlight`. */
  readonly where: string;
  readonly version?: string;
  readonly build?: string;
  readonly state: ReleaseState;
  /** The store's own word, for a state Fluxon doesn't know. */
  readonly raw?: string;
  /** The share of people a staged rollout reaches, 0 to 100. */
  readonly percent?: number;
  /** Apple's phased release: day 1 to 7. */
  readonly day?: number;
  readonly uploaded?: string;
  readonly expires?: string;
  /** App Store Connect's ids, which an action names: the version's, or the TestFlight build's. */
  readonly versionId?: string;
  readonly buildId?: string;
  /** Apple approved it and waits for somebody to release it. */
  readonly held?: boolean;
  /** Apple refused the listing's words or pictures, not the build. */
  readonly listingOnly?: boolean;
}

/** What App Review holds: when it was sent, and what is in it. */
export interface AppleSubmission {
  readonly id: string;
  readonly state?: string;
  readonly submitted?: string;
  readonly items: readonly { readonly state?: string; readonly kind: string }[];
}

export type StoreId = 'appStore' | 'play';

export type StoreView = { readonly store: StoreId; readonly id: string } & (
  | { readonly ok: true; readonly appId?: string; readonly submission?: AppleSubmission; readonly releases: readonly StoreRelease[] }
  | { readonly ok: false; readonly problem: 'noKey' | 'keyNotFound' | 'noKeylo' | 'notAllowed' | 'notFound' | 'failed'; readonly detail?: string }
);

export interface PlayTrack {
  readonly track: string;
  readonly releases: readonly { readonly name?: string; readonly versionCodes?: readonly (string | number)[]; readonly status?: string; readonly userFraction?: number }[];
  readonly review: readonly { readonly name?: string; readonly versionCodes: readonly number[]; readonly state?: string }[] | null;
}

export interface AppleAnswer {
  readonly submission?: AppleSubmission;
  readonly versions: readonly { readonly id?: string; readonly version?: string; readonly state?: string; readonly build?: string; readonly phased?: { readonly phasedReleaseState?: string; readonly currentDayNumber?: number } }[];
  readonly builds: readonly {
    readonly id?: string;
    readonly version?: string;
    readonly build?: string;
    readonly platform?: string;
    readonly uploadedDate?: string;
    readonly expirationDate?: string;
    readonly expired?: boolean;
    readonly processingState?: string;
    readonly beta?: { readonly internalBuildState?: string; readonly externalBuildState?: string };
  }[];
}

/** What a release waiting on somebody is; a published one is told by its rollout instead. */
const PlayReview: Readonly<Record<string, ReleaseState>> = {
  DRAFT: 'draft',
  NOT_SENT_FOR_REVIEW: 'notSent',
  IN_REVIEW: 'inReview',
  APPROVED_NOT_PUBLISHED: 'approved',
  NOT_APPROVED: 'rejected',
  QUEUED: 'queued',
};
const PlayStatus: Readonly<Record<string, ReleaseState>> = { draft: 'draft', inProgress: 'rollingOut', halted: 'paused', completed: 'released' };
const InReview: ReadonlySet<ReleaseState> = new Set(['notSent', 'queued', 'waiting', 'inReview', 'approved', 'rejected']);

/** `2.4.0` from a release's name: Play's own is `204 (2.4.0)`, and people type their own. */
const versionIn = (name: string | undefined): string | undefined => /\d+(?:\.\d+)+/.exec(name ?? '')?.[0] ?? (name || undefined);

/**
 * One app's releases from a Play listing. Two apps can share one (a Wear app's codes from
 * 100000), so only codes from `base` up to `ceiling` are this app's.
 */
export function playReleases(tracks: readonly PlayTrack[], base = 0, ceiling = Number.POSITIVE_INFINITY): StoreRelease[] {
  return tracks
    .flatMap(({ track, releases, review }) =>
      releases.flatMap((release): StoreRelease[] => {
        const codes = (release.versionCodes ?? []).map(Number).filter((code) => code >= base && code < ceiling);

        if (codes.length === 0) {
          return [];
        }

        const code = Math.max(...codes);
        const lifecycle = review?.find((each) => each.versionCodes.includes(code))?.state?.replace('RELEASE_LIFECYCLE_STATE_', '');
        const state = PlayReview[lifecycle ?? ''] ?? PlayStatus[release.status ?? ''] ?? 'other';
        const version = versionIn(release.name);

        return [{
          stage: InReview.has(state) ? 'review' : /(^|:)production$/.test(track) && state !== 'draft' ? 'live' : 'testing',
          where: track,
          ...(version ? { version } : {}),
          build: String(code),
          state,
          ...(state === 'other' ? { raw: release.status ?? '' } : {}),
          ...(release.userFraction !== undefined ? { percent: Math.round(release.userFraction * 10_000) / 100 } : {}),
        }];
      }),
    )
    .sort(byStage);
}

const AppleStates: Readonly<Record<string, ReleaseState>> = {
  READY_FOR_DISTRIBUTION: 'released',
  READY_FOR_SALE: 'released',
  PREPARE_FOR_SUBMISSION: 'draft',
  READY_FOR_REVIEW: 'notSent',
  WAITING_FOR_REVIEW: 'waiting',
  IN_REVIEW: 'inReview',
  ACCEPTED: 'approved',
  PENDING_DEVELOPER_RELEASE: 'approved',
  PENDING_APPLE_RELEASE: 'approved',
  PROCESSING_FOR_DISTRIBUTION: 'processing',
  PROCESSING_FOR_APP_STORE: 'processing',
  REJECTED: 'rejected',
  METADATA_REJECTED: 'rejected',
  INVALID_BINARY: 'rejected',
  DEVELOPER_REJECTED: 'withdrawn',
  DEVELOPER_REMOVED_FROM_SALE: 'removed',
  REMOVED_FROM_SALE: 'removed',
};

/** Apple's phased release, by day: the share of automatic updates. */
const PhasedPercent = [1, 2, 5, 10, 20, 50, 100] as const;

const byVersion = (a: { readonly version?: string }, b: { readonly version?: string }): number => (a.version ?? '').localeCompare(b.version ?? '', 'en', { numeric: true });

export function appleReleases({ versions, builds }: AppleAnswer): StoreRelease[] {
  // Apple goes on calling a version people were moved off READY_FOR_DISTRIBUTION (seen 2026-12-17), so only the highest is live.
  const live = versions.filter((each) => AppleStates[each.state ?? ''] === 'released').sort(byVersion).at(-1);
  const found = versions
    .filter((each) => each.state !== 'REPLACED_WITH_NEW_VERSION' && (each === live || AppleStates[each.state ?? ''] !== 'released'))
    .map((each): StoreRelease => {
      const known = AppleStates[each.state ?? ''] ?? 'other';
      const phase = known === 'released' ? each.phased?.phasedReleaseState : undefined;
      const phased = phase === 'ACTIVE' || phase === 'PAUSED';
      const day = phased ? each.phased?.currentDayNumber : undefined;
      const percent = day === undefined ? undefined : PhasedPercent[day - 1];

      return {
        stage: known === 'released' || known === 'removed' ? 'live' : 'review',
        where: 'appStore',
        ...(each.version ? { version: each.version } : {}),
        ...(each.build ? { build: each.build } : {}),
        state: phase === 'ACTIVE' ? 'rollingOut' : phase === 'PAUSED' ? 'paused' : known,
        ...(known === 'other' ? { raw: each.state ?? '' } : {}),
        ...(each.id ? { versionId: each.id } : {}),
        ...(each.state === 'PENDING_DEVELOPER_RELEASE' ? { held: true } : {}),
        ...(each.state === 'METADATA_REJECTED' ? { listingOnly: true } : {}),
        ...(day !== undefined ? { day } : {}),
        ...(percent !== undefined ? { percent } : {}),
      };
    });
  const newest = builds.find((each) => !each.expired && (each.platform === undefined || each.platform === 'IOS'));

  if (newest) {
    found.push({
      stage: 'testing',
      where: 'testFlight',
      ...(newest.version ? { version: newest.version } : {}),
      ...(newest.build ? { build: newest.build } : {}),
      ...betaState(newest.processingState, newest.beta),
      ...(newest.id && newest.processingState === 'VALID' ? { buildId: newest.id } : {}),
      ...(newest.uploadedDate ? { uploaded: newest.uploadedDate } : {}),
      ...(newest.expirationDate ? { expires: newest.expirationDate } : {}),
    });
  }

  return found.sort(byStage);
}

function betaState(processing: string | undefined, beta: AppleAnswer['builds'][number]['beta']): { state: ReleaseState; raw?: string } {
  if (processing === 'PROCESSING') {
    return { state: 'processing' };
  }

  if (processing === 'FAILED' || processing === 'INVALID') {
    return { state: 'failed' };
  }

  if (beta?.externalBuildState === 'BETA_REJECTED') {
    return { state: 'rejected' };
  }

  if (beta?.externalBuildState === 'WAITING_FOR_BETA_REVIEW' || beta?.externalBuildState === 'IN_BETA_REVIEW') {
    return { state: beta.externalBuildState === 'IN_BETA_REVIEW' ? 'inReview' : 'waiting' };
  }

  if (beta?.externalBuildState === 'IN_BETA_TESTING' || beta?.internalBuildState === 'IN_BETA_TESTING') {
    return { state: 'testing' };
  }

  if (beta?.internalBuildState === 'READY_FOR_BETA_TESTING' || beta?.internalBuildState === 'MISSING_EXPORT_COMPLIANCE') {
    return { state: 'notSent' };
  }

  return { state: 'other', raw: beta?.internalBuildState ?? processing ?? '' };
}

const byStage = (a: StoreRelease, b: StoreRelease): number => Stages.indexOf(a.stage) - Stages.indexOf(b.stage);

/** A store's refusal by its status: what a person can do about it differs. */
export const problemOf = (status: unknown): 'notAllowed' | 'notFound' | 'failed' => (status === 401 || status === 403 ? 'notAllowed' : status === 404 ? 'notFound' : 'failed');

const watchDevice = (capture: Capture): boolean => /wear|watch/i.test(capture.deviceName ?? '');

/** The newest screenshot (captures come newest first) taken in this project's tab on a device of that platform and form. */
export const newestShot = (captures: readonly Capture[], root: string, platform: 'android' | 'ios', watch: boolean): Capture | undefined =>
  captures.find((each) => each.kind === 'screenshot' && each.project === root && each.platform === platform && watchDevice(each) === watch && /\.(png|jpg)$/i.test(each.file));

/**
 * A job that may be using an edit on Play. Reading the rollout opens one as the same
 * service account, which can end the upload's, so a refresh waits for it.
 */
export const maybeUploading = (job: Pick<Job, 'status' | 'recipe' | 'run'>): boolean =>
  job.status === 'running' && (job.recipe !== 'fluxon' ? /bundle|upload/i.test(job.recipe) : job.run?.kind === 'android' && job.run.variant === 'bundle');

/**
 * The app's own page on the store's site. Apple's is its id there, which a read gives.
 * Play's needs two numbers no API gives, so it is fluxon.yaml's `play.console`, from any
 * app on the same listing (a watch app beside its phone app).
 */
export function storeSite(project: Pick<Project, 'apps'>, store: StoreView): StoreSite {
  if (store.store === 'play') {
    const known = project.apps.find((app) => app.android?.id === store.id && app.android.play?.console)?.android?.play?.console;

    return known ? { url: known, exact: true } : { url: 'https://play.google.com/console', exact: false };
  }

  return store.ok && store.appId ? { url: `https://appstoreconnect.apple.com/apps/${encodeURIComponent(store.appId)}`, exact: true } : { url: 'https://appstoreconnect.apple.com/apps', exact: false };
}
