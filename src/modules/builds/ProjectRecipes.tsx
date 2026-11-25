import { useCallback, useEffect, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { AndroidRunOptions, Job, ProjectRecipes as Recipes, ProjectRun } from './api.ts';

const t = createT(buildsText);

const Variants = ['debug', 'release', 'bundle'] as const;

type Variant = (typeof Variants)[number];
type AndroidApp = NonNullable<Recipes['apps'][number]['android']>;
type OptionId = keyof AndroidRunOptions;

/** The options a variant offers: a prebuild for an Expo app, and for a bundle the release ones. */
export function variantOptions(variant: Variant, framework: string): OptionId[] {
  return [...(framework === 'expo' ? (['prebuild'] as const) : []), ...(variant === 'bundle' ? (['bump', 'upload', 'push'] as const) : [])];
}

/** What a variant starts with ticked: a bundle prebuilds first, as a release should. */
const defaults = (variant: Variant, framework: string): AndroidRunOptions => (variant === 'bundle' && framework === 'expo' ? { prebuild: true } : {});

/** The `fluxon build` line a row runs, as the job will be named. */
export const androidLine = (app: string, variant: Variant, options: AndroidRunOptions): string =>
  [`fluxon build ${app} android ${variant}`, ...(['prebuild', 'bump', 'upload', 'push'] as const).filter((id) => options[id]).map((id) => `--${id}`)].join(' ');

/** A `fluxon` job's name on its console tab: `inkstat · Release APK`, or a recipe's name. */
export function projectJobTitle(run: ProjectRun | undefined): string {
  if (!run) {
    return t('yaml.title');
  }

  return run.kind === 'android' ? t('yaml.jobAndroid', { app: run.app, variant: t(`yaml.variants.${run.variant}.label`) }) : run.name;
}

/** Whether a running job holds what `run` would build: the same app's Android, or the same recipe. */
const holds = (job: Job, run: ProjectRun): boolean =>
  job.status === 'running' &&
  job.run !== undefined &&
  (run.kind === 'android' ? job.run.kind === 'android' && job.run.app === run.app : job.run.kind === 'recipe' && job.run.name === run.name);

/**
 * The project's own builds, from its `fluxon.yaml` (2026-11-24), at the top of the Builds
 * tab: an Android card per app (a debug APK, a release APK, an App Bundle for Play), each
 * built by Fluxon itself, and the project's `recipes`. A project with no `fluxon.yaml`, or
 * one with errors, is told how to fix that; `orb`'s recipes below it are Orbit's alone.
 */
export function ProjectRecipesPanel({ jobs, onStarted }: { readonly jobs: readonly Job[]; readonly onStarted: (job: Job) => void }) {
  const [recipes, setRecipes] = useState<Recipes | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Which row is open, and what each row has ticked, by `<app>/<variant>`.
  const [open, setOpen] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, AndroidRunOptions>>({});

  const load = useCallback(async () => {
    try {
      setRecipes(await window.fluxon.builds.projectRecipes());
    } catch (caught) {
      setError(message(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A finished job may have been `fluxon init` or an edit to the file: look again.
  useAppEvent('job.changed', (job) => {
    if (job.status !== 'running') {
      void load();
    }
  });

  const start = async (run: ProjectRun) => {
    setError(null);

    try {
      onStarted(await window.fluxon.builds.startProject(run));
    } catch (caught) {
      setError(message(caught));
    }
  };

  if (!recipes) {
    return error ? <p className="problem small">{error}</p> : null;
  }

  if (!recipes.file || recipes.problems > 0) {
    return (
      <section className="card recipes project-recipes">
        <h3>{t('yaml.title')}</h3>
        <p className="muted small">{recipes.file ? t('yaml.problems', { count: recipes.problems }) : t('yaml.none')}</p>
      </section>
    );
  }

  const android = recipes.apps.filter((app) => app.android);

  return (
    <>
      {android.map((app) => (
        <section key={app.key} className="card recipes project-recipes">
          <h3>{t('yaml.androidTitle', { app: app.key })}</h3>
          {Variants.map((variant) => {
            const id = `${app.key}/${variant}`;
            const offered = variantOptions(variant, app.framework);
            const options = chosen[id] ?? defaults(variant, app.framework);
            const run: ProjectRun = { kind: 'android', app: app.key, variant, ...(offered.length > 0 ? { options } : {}) };
            const busy = jobs.some((job) => holds(job, run));
            const label = t(`yaml.variants.${variant}.label`);
            const line = androidLine(app.key, variant, offered.length > 0 ? options : {});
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
                      <span className="name">{label}</span>
                      <span className="has-options small muted">{t('hasOptions')}</span>
                    </button>
                  ) : (
                    <span className="recipe-toggle static">
                      <span className="name">{label}</span>
                    </span>
                  )}
                  <IconButton
                    tone="primary"
                    label={busy ? t('busy') : t('runRecipe', { recipe: label })}
                    hint={`${t(`yaml.variants.${variant}.hint`)} ${line}`}
                    disabled={busy}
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
      ))}

      {recipes.recipes.length > 0 && (
        <section className="card recipes project-recipes">
          <h3>{t('yaml.recipesTitle')}</h3>
          {recipes.recipes.map((recipe) => {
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
                    label={busy ? t('busy') : t('runRecipe', { recipe: recipe.name })}
                    hint={recipe.run}
                    disabled={busy}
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

/** Whether `orb`'s own recipes belong in this project's tab: only where `orb` is. */
export const useOrb = () => {
  const [orb, setOrb] = useState<boolean | null>(null);

  useEffect(() => {
    void window.fluxon.builds.projectRecipes().then(
      (found) => setOrb(found.orb),
      () => setOrb(true),
    );
  }, []);

  return orb;
};
