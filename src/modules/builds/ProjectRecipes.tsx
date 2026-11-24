import { useCallback, useEffect, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { Job, ProjectRecipes as Recipes, ProjectRun } from './api.ts';

const t = createT(buildsText);

const Variants = ['debug', 'release', 'bundle'] as const;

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
            const run: ProjectRun = { kind: 'android', app: app.key, variant };
            const busy = jobs.some((job) => holds(job, run));
            const label = t(`yaml.variants.${variant}.label`);

            return (
              <div key={variant} className="recipe">
                <div className="recipe-row">
                  <span className="recipe-toggle static">
                    <span className="name">{label}</span>
                  </span>
                  <IconButton
                    tone="primary"
                    label={busy ? t('busy') : t('runRecipe', { recipe: label })}
                    hint={`${t(`yaml.variants.${variant}.hint`)} fluxon build ${app.key} android ${variant}`}
                    disabled={busy}
                    onClick={() => void start(run)}
                    path={Glyphs.run}
                  />
                </div>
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
