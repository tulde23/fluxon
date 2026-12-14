import { useCallback, useEffect, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { type AndroidRunOptions, type BuildOn, BuildOnIds, type IosRunOptions, type IosRunVariant, type Job, type ProjectRecipes as Recipes, type ProjectRun } from './api.ts';

const t = createT(buildsText);

export const Variants = ['debug', 'release', 'bundle'] as const;

export type Variant = (typeof Variants)[number];

export type AndroidApp = NonNullable<Recipes['apps'][number]['android']>;
export type IosApp = NonNullable<Recipes['apps'][number]['ios']>;
export type OptionId = keyof AndroidRunOptions;
export type IosOptionId = keyof IosRunOptions;

/** An app's iOS builds (2026-11-30): Debug and Release for the Simulator, and TestFlight. */
const IosVariants: readonly IosRunVariant[] = ['simulator', 'simulator-release', 'testflight'];

/** The iOS variants an app offers: Flutter builds Release only for a device, so no Release Simulator build. */
export const iosVariantsFor = (framework: string): readonly IosRunVariant[] => (framework === 'flutter' ? IosVariants.filter((variant) => variant !== 'simulator-release') : IosVariants);

/** An iOS variant's options: a prebuild for an Expo app's Simulator builds (TestFlight always prebuilds), the release ones for TestFlight. */
export function iosVariantOptions(variant: IosRunVariant, framework: string): IosOptionId[] {
  return variant === 'testflight' ? ['bump', 'upload', 'push'] : framework === 'expo' ? ['prebuild'] : [];
}

/**
 * What an iOS variant starts with ticked: a Simulator build of an Expo app prebuilds (new
 * native code otherwise builds stale with nothing failing), and TestFlight, with an App
 * Store Connect key to send it with, raises the number, uploads and pushes it, as a bundle
 * for Play does. Without a key nothing would take the upload, so nothing is ticked.
 */
export function iosVariantDefaults(variant: IosRunVariant, framework: string, hasKey: boolean): IosRunOptions {
  if (variant === 'testflight') {
    return hasKey ? { bump: true, upload: true, push: true } : {};
  }

  return framework === 'expo' ? { prebuild: true } : {};
}

/** The `fluxon build` line an iOS row runs. */
export const iosLine = (app: string, variant: IosRunVariant, options: IosRunOptions): string =>
  [`fluxon build ${app} ios ${variant}`, ...(['prebuild', 'bump', 'upload', 'push'] as const).filter((id) => options[id]).map((id) => `--${id}`)].join(' ');

/** The options a variant offers: a prebuild for an Expo app, and for a bundle the release ones. */
export function variantOptions(variant: Variant, framework: string): OptionId[] {
  return [...(framework === 'expo' ? (['prebuild'] as const) : []), ...(variant === 'bundle' ? (['bump', 'upload', 'push'] as const) : [])];
}

/**
 * What a variant starts with ticked. A bundle is a release: it prebuilds first (Expo), and
 * when fluxon.yaml names a Play track it also takes the next version code, goes to Play and
 * puts the new number on main, since that is what a bundle is built for. Without a Play key
 * nothing would take the upload, so only the prebuild is ticked.
 */
export function variantDefaults(variant: Variant, framework: string, track: string | undefined, storeNumbers = false): AndroidRunOptions {
  if (variant !== 'bundle') {
    return {};
  }

  // With `numbers: store` the version code is the store's next, every build, and the file is
  // put back afterwards (androidBuild.ts `putBack`): nothing to push to main unless asked.
  return { ...(framework === 'expo' ? { prebuild: true } : {}), ...(track ? { bump: true, upload: true, ...(storeNumbers ? {} : { push: true }) } : {}) };
}

/** The `fluxon build` line a row runs, as the job will be named. */
export const androidLine = (app: string, variant: Variant, options: AndroidRunOptions, on: BuildOn = 'local'): string =>
  [
    `fluxon build ${app} android ${variant}`,
    ...(['prebuild', 'bump', 'upload', 'push'] as const).filter((id) => options[id]).map((id) => `--${id}`),
    ...(on === 'local' ? [] : [`--on ${on}`]),
  ].join(' ');

/**
 * Where each app's Android builds run, remembered in this window by project and app: a
 * convenience, so it is browser storage, and a choice that can't be read is This PC.
 */
const buildOnKey = (file: string, app: string) => `fluxon.buildOn:${file}:${app}`;

export function rememberedBuildOn(file: string, app: string): BuildOn {
  try {
    const kept = localStorage.getItem(buildOnKey(file, app));

    return (BuildOnIds as readonly (string | null)[]).includes(kept) ? (kept as BuildOn) : 'local';
  } catch {
    return 'local';
  }
}

export function rememberBuildOn(file: string, app: string, on: BuildOn): void {
  try {
    localStorage.setItem(buildOnKey(file, app), on);
  } catch {
    // Not remembered; the choice still holds for this build.
  }
}

/** A `fluxon` job's name on its console tab: `inkstat · Release APK`, or a recipe's name. */
export function projectJobTitle(run: ProjectRun | undefined): string {
  if (!run) {
    return t('yaml.title');
  }

  return run.kind === 'android'
    ? t('yaml.jobAndroid', { app: run.app, variant: t(`yaml.variants.${run.variant}.label`) })
    : run.kind === 'ios'
      ? t('yaml.jobIos', { app: run.app, variant: t(`yaml.iosVariants.${run.variant}.label`) })
      : run.kind === 'test'
        ? t(run.flow ? 'yaml.jobTestFlow' : 'yaml.jobTests', { app: run.app ?? '', flow: run.flow ?? '' })
        : run.name;
}

/** Whether a running job holds what `run` would build: the same app's Android, or the same recipe. */
export const holds = (job: Job, run: ProjectRun): boolean =>
  job.status === 'running' &&
  job.run !== undefined &&
  (run.kind === 'android'
    ? job.run.kind === 'android' && job.run.app === run.app
    : run.kind === 'ios'
      ? job.run.kind === 'ios' && job.run.app === run.app
      : run.kind === 'test'
        ? job.run.kind === 'test' && job.run.device === run.device
        : job.run.kind === 'recipe' && job.run.name === run.name);

/** The two halves of the Builds tab, each a tab of its own (2026-11-30). */
export type BuildPlatform = 'ios' | 'android';

/**
 * The platforms this project builds for, in tab order: a tab only for a platform that has
 * something to run: an app with that platform's block, or a recipe for it; `orb` offers
 * both. Nothing to run (no `fluxon.yaml` yet) is no tabs.
 */
export function projectPlatforms(recipes: Pick<Recipes, 'apps' | 'recipes'> | null, orb: boolean | null): BuildPlatform[] {
  const has = (platform: BuildPlatform) =>
    orb === true ||
    (recipes?.recipes.some((recipe) => recipe.platform === platform) ?? false) ||
    (platform === 'android' && (recipes?.apps.some((app) => app.android) ?? false)) ||
    (platform === 'ios' && (recipes?.apps.some((app) => app.ios) ?? false));

  return (['ios', 'android'] as const).filter(has);
}

/**
 * This window's `fluxon.yaml` as the Builds tab reads it, read again after every job,
 * since a finished job may have been `fluxon init` or an edit to the file.
 */
export function useProjectRecipes() {
  const [recipes, setRecipes] = useState<Recipes | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRecipes(await window.fluxon.builds.projectRecipes());
      setError(null);
    } catch (caught) {
      setError(message(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useAppEvent('job.changed', (job) => {
    if (job.status !== 'running') {
      void load();
    }
  });

  // Saved in Settings, or written by the setup steps.
  useAppEvent('project.changed', () => void load());

  // `orb`'s own recipes belong only where `orb` is; unreadable, they are offered as before.
  const orb = recipes ? recipes.orb : error ? true : null;

  return { recipes, error, orb };
}

/**
 * One step on an Android build's options, as the board draws it: what it does, and under it
 * when or why. Uploading needs a Play key in fluxon.yaml, so without one it can't be ticked
 * and says what to add; raising the code says whether Play is asked as well.
 */
export function AndroidOption({ option, android, checked, onChange }: { readonly option: OptionId; readonly android: AndroidApp; readonly checked: boolean; readonly onChange: (on: boolean) => void }) {
  const noPlay = option === 'upload' && !android.track;
  const fromStore = android.storeNumbers && android.track !== undefined;
  // From the store, the number needn't reach main: without Push the file is put back (androidBuild.ts `putBack`).
  const id = option === 'upload' ? (noPlay ? 'uploadNoKey' : 'upload') : fromStore && (option === 'bump' || option === 'push') ? (option === 'bump' ? 'bumpStore' : 'pushStore') : option;

  return <StepOption checked={checked && !noPlay} disabled={noPlay} label={t(`steps.android.${id}.label`, { track: android.track ?? '' })} hint={t(`steps.android.${id}.hint`)} onChange={onChange} />;
}

/** One step on an iOS build's options. Uploading needs an App Store Connect key in fluxon.yaml. */
export function IosOption({ option, ios, checked, onChange }: { readonly option: IosOptionId; readonly ios: IosApp; readonly checked: boolean; readonly onChange: (on: boolean) => void }) {
  const noKey = option === 'upload' && ios.key === 'none';
  const id = option === 'upload' ? (noKey ? 'uploadNoKey' : 'upload') : option === 'bump' && ios.storeNumbers ? 'bumpStore' : option;

  return <StepOption checked={checked && !noKey} disabled={noKey} label={t(`steps.ios.${id}.label`)} hint={t(`steps.ios.${id}.hint`)} onChange={onChange} />;
}

/**
 * A step as a card in the run's chain: its own tick, its words and, under them, the smaller line
 * saying when or why. The checkbox stays a real one (hidden, still focused and read) under the
 * drawn tick; a line joins two neighbouring cards, cyan when both will run.
 */
export function StepOption({ checked, disabled, label, hint, onChange }: { readonly checked: boolean; readonly disabled?: boolean; readonly label: string; readonly hint?: string; readonly onChange: (on: boolean) => void }) {
  return (
    <label className={['build-step', checked ? 'on' : '', disabled ? 'disabled' : ''].filter(Boolean).join(' ')}>
      <input className="build-step-input" type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="build-step-mark" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <path d={Glyphs.copied} />
        </svg>
      </span>
      <span className="build-step-text">
        <span className="build-step-label">{label}</span>
        {hint ? <span className="build-step-hint">{hint}</span> : null}
      </span>
    </label>
  );
}
