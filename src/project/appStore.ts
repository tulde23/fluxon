/**
 * Asking App Store Connect what it already holds, for an iOS release from fluxon.yaml
 * (2026-11-30): the highest build number it has seen for an app, and whether a version
 * can still take builds. Asked on this PC, before anything runs on the Mac, with the key
 * fluxon.yaml names; the Mac is only told the answer.
 *
 * Carried over from Orbit's `orb ios release` (tools/orbit-cli/lib/appstore.mjs), whose
 * rules were each learned from a refused upload:
 *
 *   THE STORE, NOT A LOCAL RECORD. A local record said 1-3 while 12 builds had gone up
 *     another way, and four uploads were refused before anybody asked Apple.
 *   EVERY VERSION'S BUILDS. 1.0.4 (93) reused 93 from 1.0.3, and the app's own update
 *     notice compares build numbers only, so the highest is taken across all versions,
 *     paged through to the end (`version` is a string, so no server-side sort will do).
 *   A CLOSED VERSION. 1.0.1 was archived again after it was approved, and Apple refused
 *     the build (90062, 90186): a version past review takes no more builds.
 *   THE TOKEN. ES256 with the signature in IEEE P1363 form (a DER signature is a silent
 *     401), the team key's issuer as `iss`, twenty minutes at most (ten here).
 *
 * Node's crypto and fetch only. Nothing here is printed: the key arrives as text and
 * goes into a signature, never a log.
 */
import { createPrivateKey, sign } from 'node:crypto';

export interface AppStoreCredentials {
  /** The .p8's text, `-----BEGIN PRIVATE KEY-----` and all. */
  readonly key: string;
  readonly keyId: string;
  readonly issuer: string;
}

const Api = 'https://api.appstoreconnect.apple.com/v1';

/** The states in which a version takes no more builds. */
export const ClosedStates: ReadonlySet<string> = new Set([
  'ACCEPTED',
  'PENDING_APPLE_RELEASE',
  'PENDING_DEVELOPER_RELEASE',
  'PROCESSING_FOR_DISTRIBUTION',
  'PROCESSING_FOR_APP_STORE',
  'READY_FOR_DISTRIBUTION',
  'READY_FOR_SALE',
  'PREORDER_READY_FOR_SALE',
  'REPLACED_WITH_NEW_VERSION',
  'DEVELOPER_REMOVED_FROM_SALE',
  'REMOVED_FROM_SALE',
]);

const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

/** A signed token for the App Store Connect API, good for ten minutes from `now` (seconds). */
export function appStoreToken(credentials: AppStoreCredentials, now = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: credentials.keyId, typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iss: credentials.issuer, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' }));
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key: createPrivateKey(credentials.key), dsaEncoding: 'ieee-p1363' });

  return `${header}.${payload}.${base64url(signature)}`;
}

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

interface Page {
  readonly data?: readonly { readonly id?: string; readonly attributes?: Record<string, unknown> }[];
  readonly links?: { readonly next?: string };
}

// No parameter properties: the CLI runs this file with types stripped, not compiled.
export class AppStoreClient {
  private readonly token: string;
  private readonly fetchImpl: Fetch;

  constructor(credentials: AppStoreCredentials, fetchImpl: Fetch = fetch as unknown as Fetch) {
    this.token = appStoreToken(credentials);
    this.fetchImpl = fetchImpl;
  }

  private async get(url: string): Promise<Page> {
    const response = await this.fetchImpl(url.startsWith('http') ? url : `${Api}${url}`, { headers: { Authorization: `Bearer ${this.token}` } });

    if (!response.ok) {
      const body = (await response.text()).slice(0, 200);

      throw new Error(`App Store Connect answered ${response.status}: ${body}`);
    }

    return (await response.json()) as Page;
  }

  /** The app's id in App Store Connect, from its bundle id. */
  async appId(bundleId: string): Promise<string> {
    const page = await this.get(`/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId&limit=1`);
    const id = page.data?.[0]?.id;

    if (!id) {
      throw new Error(`App Store Connect has no app with the bundle id ${bundleId}; make it under Apps → + first.`);
    }

    return id;
  }

  /** The highest build number uploaded for the app, across every version; null when none ever was. */
  async highestBuild(appId: string): Promise<number | null> {
    let url: string | undefined = `/builds?filter[app]=${encodeURIComponent(appId)}&fields[builds]=version&limit=200`;
    const numbers: number[] = [];

    while (url) {
      const page: Page = await this.get(url);

      for (const build of page.data ?? []) {
        const value = Number(build.attributes?.['version']);

        if (Number.isSafeInteger(value) && value > 0) {
          numbers.push(value);
        }
      }

      url = page.links?.next;
    }

    return numbers.length > 0 ? Math.max(...numbers) : null;
  }

  /** Whether `version` can take no more builds: past review. A version not made yet is open. */
  async versionClosed(appId: string, version: string): Promise<{ readonly closed: boolean; readonly state?: string }> {
    const page = await this.get(
      `/apps/${encodeURIComponent(appId)}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${encodeURIComponent(version)}&fields[appStoreVersions]=versionString,appStoreState,appVersionState`,
    );

    for (const entry of page.data ?? []) {
      const states = [entry.attributes?.['appVersionState'], entry.attributes?.['appStoreState']].filter((state): state is string => typeof state === 'string');
      const closed = states.find((state) => ClosedStates.has(state));

      if (closed) {
        return { closed: true, state: closed };
      }
    }

    return { closed: false };
  }
}
