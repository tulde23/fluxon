/**
 * What a hook is told about the build it runs for (2026-12-04), in its environment, so one
 * hook can do the right thing for each: an optimized native library for a release, a quick
 * one for a debug build. The same on every platform and machine:
 *
 *   FLUXON_PLATFORM  android | ios
 *   FLUXON_VARIANT   debug | release | bundle (Android); simulator | simulator-release | testflight (iOS)
 *   FLUXON_RELEASE   1 for a build that ships optimized code (an Android release APK or bundle,
 *                    an iOS Release configuration), else 0
 */
import { shellQuote } from '../engine/exec.ts';

export function hookEnv(platform: 'android' | 'ios', variant: string, release: boolean): Readonly<Record<string, string>> {
  return { FLUXON_PLATFORM: platform, FLUXON_VARIANT: variant, FLUXON_RELEASE: release ? '1' : '0' };
}

/** The same as `export …;` for the Mac's scripts, inside a hook's own subshell. */
export function shellExports(env: Readonly<Record<string, string>>): string {
  return `export ${Object.entries(env)
    .map(([name, value]) => `${name}=${shellQuote(value)}`)
    .join(' ')};`;
}
