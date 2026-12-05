import { useCallback, useEffect, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { type AndroidRunOptions, type BuildOn, BuildOnIds, type IosRunOptions, type IosRunVariant, type Job, PasswordNeeded, type ProjectRecipes as Recipes, type ProjectRun } from './api.ts';

const t = createT(buildsText);

/** One run's identity, to tell which ▶ is starting. */
const runKey = (run: ProjectRun): string => JSON.stringify(run);

const Variants = ['debug', 'release', 'bundle'] as const;

type Variant = (typeof Variants)[number];

/** Each variant's mark beside its name, drawn like orb's rows: a bug, an install arrow, a package for Play. */
const VariantGlyphs: Record<Variant, string> = {
  debug: 'M8 6a4 4 0 0 1 8 0M7 9h10v6a5 5 0 0 1-10 0zM12 9v11M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2',
  release: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  bundle: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
};
type AndroidApp = NonNullable<Recipes['apps'][number]['android']>;
type IosApp = NonNullable<Recipes['apps'][number]['ios']>;
type OptionId = keyof AndroidRunOptions;
type IosOptionId = keyof IosRunOptions;

/** An app's iOS builds (2026-11-30): Debug and Release for the Simulator, and TestFlight. */
const IosVariants: readonly IosRunVariant[] = ['simulator', 'simulator-release', 'testflight'];

/** The iOS variants an app offers: Flutter builds Release only for a device, so no Release Simulator build. */
export const iosVariantsFor = (framework: string): readonly IosRunVariant[] => (framework === 'flutter' ? IosVariants.filter((variant) => variant !== 'simulator-release') : IosVariants);

/** orb's iOS marks: a laptop for the Simulator, with a bolt for Release, a paper plane for TestFlight. */
const IosGlyphs: Record<IosRunVariant, string> = {
  simulator: 'M4 5h16v10H4zM2 19h20',
  'simulator-release': 'M4 5h16v10H4zM2 19h20M13 7l-3 4h4l-3 4',
  testflight: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
};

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
export function variantDefaults(variant: Variant, framework: string, track: string | undefined): AndroidRunOptions {
  if (variant !== 'bundle') {
    return {};
  }

  return { ...(framework === 'expo' ? { prebuild: true } : {}), ...(track ? { bump: true, upload: true, push: true } : {}) };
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

function rememberBuildOn(file: string, app: string, on: BuildOn): void {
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
const holds = (job: Job, run: ProjectRun): boolean =>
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
 * The project's own builds, from its `fluxon.yaml` (2026-11-24), at the top of the Builds
 * tab: an Android card per app (a debug APK, a release APK, an App Bundle for Play), each
 * built by Fluxon itself, and the project's `recipes`. Only `platform`'s are shown, the
 * tab the side column has open. A project with no `fluxon.yaml`, or one with errors, is
 * told how to fix that whichever tab is open; `orb`'s recipes below it are Orbit's alone.
 */
export function ProjectRecipesPanel({
  recipes,
  loadError,
  platform,
  jobs,
  onStarted,
  onNeedsPassword,
}: {
  readonly recipes: Recipes | null;
  readonly loadError: string | null;
  readonly platform: BuildPlatform | undefined;
  readonly jobs: readonly Job[];
  readonly onStarted: (job: Job) => void;

  /** A TestFlight build that needs the Mac's password, which Keylo doesn't hold: the window asks. */
  readonly onNeedsPassword: (run: ProjectRun) => void;
}) {
  const [error, setError] = useState<string | null>(null);

  // The run being started, and whether it's taken long enough to say why: starting reads the
  // signing keys from Keylo, which can wait on Windows Hello (or Touch ID) behind this window.
  const [starting, setStarting] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

  // Which row is open, and what each row has ticked, by `<app>/<variant>` (`ios:` before an iOS one).
  const [open, setOpen] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, AndroidRunOptions & IosRunOptions>>({});
  const [buildOn, setBuildOn] = useState<Record<string, BuildOn>>({});

  const start = async (run: ProjectRun) => {
    if (starting) {
      return;
    }

    setError(null);
    setStarting(runKey(run));
    const timer = setTimeout(() => setSlow(true), 800);

    try {
      onStarted(await window.fluxon.builds.startProject(run));
    } catch (caught) {
      if (run.kind === 'ios' && message(caught).includes(PasswordNeeded)) {
        onNeedsPassword(run);

        return;
      }

      setError(message(caught));
    } finally {
      clearTimeout(timer);
      setStarting(null);
      setSlow(false);
    }
  };

  if (!recipes) {
    return loadError ? <p className="problem small">{loadError}</p> : null;
  }

  if (!recipes.file || recipes.problems > 0) {
    return (
      <section className="card recipes project-recipes">
        <h3>{t('yaml.title')}</h3>
        <p className="muted small">{recipes.file ? t('yaml.problems', { count: recipes.problems }) : t('yaml.none')}</p>
      </section>
    );
  }

  const android = platform === 'android' ? recipes.apps.filter((app) => app.android) : [];
  const ios = platform === 'ios' ? recipes.apps.filter((app) => app.ios) : [];
  const own = recipes.recipes.filter((recipe) => recipe.platform === platform);

  return (
    <>
      {android.map((app) => {
        // Only a project with a checkout on the Mac can build there.
        const on: BuildOn = recipes.mac ? (buildOn[app.key] ?? rememberedBuildOn(recipes.file ?? '', app.key)) : 'local';
        const place = (next: BuildOn) => {
          rememberBuildOn(recipes.file ?? '', app.key, next);
          setBuildOn((current) => ({ ...current, [app.key]: next }));
        };

        return (
          <section key={app.key} className="card recipes project-recipes">
            <div className="android-head">
              <h3>{t('yaml.androidTitle', { app: app.key })}</h3>
              {recipes.mac && (
                <div className="build-on" role="radiogroup" aria-label={t('yaml.buildOn.label')}>
                  {BuildOnIds.map((where) => (
                    <button
                      key={where}
                      type="button"
                      role="radio"
                      aria-checked={on === where}
                      className={on === where ? 'active' : undefined}
                      data-tip={t(`yaml.buildOn.${where}.label`)}
                      data-tip-hint={t(`yaml.buildOn.${where}.hint`)}
                      onClick={() => on !== where && place(where)}
                    >
                      {t(`yaml.buildOn.${where}.label`)}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {Variants.map((variant) => {
              const id = `${app.key}/${variant}`;
              const offered = variantOptions(variant, app.framework);
              const options = chosen[id] ?? variantDefaults(variant, app.framework, app.android?.track);
              const run: ProjectRun = { kind: 'android', app: app.key, variant, ...(offered.length > 0 ? { options } : {}), ...(on === 'local' ? {} : { on }) };
              const busy = jobs.some((job) => holds(job, run));
              const label = t(`yaml.variants.${variant}.label`);
              const icon = (
                <svg className="recipe-icon android" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={VariantGlyphs[variant]} />
                </svg>
              );
              const line = androidLine(app.key, variant, offered.length > 0 ? options : {}, on);
              const expanded = open === id;
              const set = (option: OptionId, on: boolean) => setChosen((current) => ({ ...current, [id]: { ...options, [option]: on } }));

              return (
                <div key={variant} className={expanded ? 'recipe open' : 'recipe'}>
                  <div className="recipe-row">
                    {offered.length > 0 ? (
                      <button className="recipe-toggle" onClick={() => setOpen(expanded ? null : id)} aria-expanded={expanded} data-tip={label}>
                        <svg className="chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={expanded ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                        </svg>
                        {icon}
                        <span className="name">{label}</span>
                        <span className="has-options small muted">{t('hasOptions')}</span>
                      </button>
                    ) : (
                      <span className="recipe-toggle static">
                        {icon}
                        <span className="name">{label}</span>
                      </span>
                    )}
                    <IconButton
                      tone="primary"
                      label={starting === runKey(run) ? t('starting') : busy ? t('busy') : t('runRecipe', { recipe: label })}
                      hint={`${t(`yaml.variants.${variant}.hint`)} ${line}`}
                      disabled={busy || starting !== null}
                      spinning={starting === runKey(run)}
                      onClick={() => void start(run)}
                      path={Glyphs.run}
                    />
                  </div>
                  {expanded && (
                    <div className="recipe-form">
                      <p className="muted small">{t(`yaml.variants.${variant}.hint`)}</p>
                      {offered.map((option) => (
                        <AndroidOption key={option} option={option} android={app.android as AndroidApp} checked={options[option] === true} onChange={(on) => set(option, on)} />
                      ))}
                      <code className="address block">{line}</code>
                    </div>
                  )}
                </div>
              );
            })}
            {app.android && (
              <p className="muted small project-signer">
                {app.android.signer === 'keylo' ? t('yaml.signer.keylo', { key: app.android.key ?? '' }) : t(`yaml.signer.${app.android.signer}`)}
              </p>
            )}
          </section>
        );
      })}

      {ios.map((app) => (
        <section key={app.key} className="card recipes project-recipes">
          <h3>{t('yaml.iosTitle', { app: app.key })}</h3>
          {iosVariantsFor(app.framework).map((variant) => {
            const target = app.ios as IosApp;
            const id = `ios:${app.key}/${variant}`;
            const offered = iosVariantOptions(variant, app.framework);
            const options = chosen[id] ?? iosVariantDefaults(variant, app.framework, target.key !== 'none');
            const run: ProjectRun = { kind: 'ios', app: app.key, variant, ...(offered.length > 0 ? { options } : {}) };
            const busy = jobs.some((job) => holds(job, run));
            const label = t(`yaml.iosVariants.${variant}.label`);
            const icon = (
              <svg className="recipe-icon ios" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={IosGlyphs[variant]} />
              </svg>
            );
            const line = iosLine(app.key, variant, offered.length > 0 ? options : {});
            const expanded = open === id;
            const set = (option: IosOptionId, on: boolean) => setChosen((current) => ({ ...current, [id]: { ...options, [option]: on } }));

            return (
              <div key={variant} className={expanded ? 'recipe open' : 'recipe'}>
                <div className="recipe-row">
                  {offered.length > 0 ? (
                    <button className="recipe-toggle" onClick={() => setOpen(expanded ? null : id)} aria-expanded={expanded} data-tip={label}>
                      <svg className="chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={expanded ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                      </svg>
                      {icon}
                      <span className="name">{label}</span>
                      <span className="has-options small muted">{t('hasOptions')}</span>
                    </button>
                  ) : (
                    <span className="recipe-toggle static">
                      {icon}
                      <span className="name">{label}</span>
                    </span>
                  )}
                  <IconButton
                    tone="primary"
                    label={starting === runKey(run) ? t('starting') : busy ? t('busy') : t('runRecipe', { recipe: label })}
                    hint={`${t(`yaml.iosVariants.${variant}.hint`)} ${line}`}
                    disabled={busy || starting !== null}
                    spinning={starting === runKey(run)}
                    onClick={() => void start(run)}
                    path={Glyphs.run}
                  />
                </div>
                {expanded && (
                  <div className="recipe-form">
                    <p className="muted small">{t(`yaml.iosVariants.${variant}.hint`)}</p>
                    {offered.map((option) => (
                      <IosOption key={option} option={option} ios={target} checked={options[option] === true} onChange={(on) => set(option, on)} />
                    ))}
                    <code className="address block">{line}</code>
                  </div>
                )}
              </div>
            );
          })}
          <p className="muted small project-signer">
            {app.ios?.key === 'keylo' ? t('yaml.appStore.keylo', { key: app.ios.keyName ?? '' }) : t(`yaml.appStore.${app.ios?.key === 'parts' ? 'parts' : 'none'}`)}
          </p>
        </section>
      ))}

      {own.length > 0 && (
        <section className="card recipes project-recipes">
          <h3>{t('yaml.recipesTitle')}</h3>
          {own.map((recipe) => {
            const run: ProjectRun = { kind: 'recipe', name: recipe.name };
            const busy = jobs.some((job) => holds(job, run));

            return (
              <div key={recipe.name} className="recipe">
                <div className="recipe-row">
                  <span className="recipe-toggle static">
                    <span className="name">{recipe.name}</span>
                    <span className="has-options small muted">{recipe.platform === 'ios' ? t('yaml.onMac') : t('yaml.onThisPc')}</span>
                  </span>
                  <IconButton
                    tone="primary"
                    label={starting === runKey(run) ? t('starting') : busy ? t('busy') : t('runRecipe', { recipe: recipe.name })}
                    hint={recipe.run}
                    disabled={busy || starting !== null}
                    spinning={starting === runKey(run)}
                    onClick={() => void start(run)}
                    path={Glyphs.run}
                  />
                </div>
              </div>
            );
          })}
        </section>
      )}

      {error && <p className="problem small">{error}</p>}
      {starting && slow && <p className="muted small" role="status">{t('startingKeylo')}</p>}
    </>
  );
}

/**
 * One option on an Android row. Uploading needs a Play key in fluxon.yaml, so without one
 * it can't be ticked and says what to add; the version code says where it comes from.
 */
function AndroidOption({ option, android, checked, onChange }: { readonly option: OptionId; readonly android: AndroidApp; readonly checked: boolean; readonly onChange: (on: boolean) => void }) {
  const noPlay = option === 'upload' && !android.track;
  const words =
    option === 'upload'
      ? android.track
        ? t('yaml.options.upload', { track: android.track })
        : t('yaml.options.uploadNoKey')
      : option === 'bump'
        ? t(android.storeNumbers && android.track ? 'yaml.options.bumpStore' : 'yaml.options.bump')
        : t(`yaml.options.${option}`);

  return (
    <label className={noPlay ? 'toggle disabled' : 'toggle'}>
      <input type="checkbox" checked={checked && !noPlay} disabled={noPlay} onChange={(event) => onChange(event.target.checked)} />
      {words}
    </label>
  );
}

/**
 * One option on an iOS row. Uploading needs an App Store Connect key in fluxon.yaml, so
 * without one it can't be ticked and says what to add.
 */
function IosOption({ option, ios, checked, onChange }: { readonly option: IosOptionId; readonly ios: IosApp; readonly checked: boolean; readonly onChange: (on: boolean) => void }) {
  const noKey = option === 'upload' && ios.key === 'none';
  const words =
    option === 'upload'
      ? t(noKey ? 'yaml.iosOptions.uploadNoKey' : 'yaml.iosOptions.upload')
      : option === 'bump'
        ? t(ios.storeNumbers ? 'yaml.iosOptions.bumpStore' : 'yaml.iosOptions.bump')
        : t(`yaml.iosOptions.${option}`);

  return (
    <label className={noKey ? 'toggle disabled' : 'toggle'}>
      <input type="checkbox" checked={checked && !noKey} disabled={noKey} onChange={(event) => onChange(event.target.checked)} />
      {words}
    </label>
  );
}
