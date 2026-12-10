import { useCallback, useEffect, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import { type Artifacts, isOrbRecipe, type Job } from './api.ts';
import { projectJobTitle } from './ProjectRecipes.tsx';

const t = createT(buildsText);

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const took = (from: string, to?: string) => {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));

  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
};

const titleOf = (job: Job) => (isOrbRecipe(job.recipe) ? t(`recipes.${job.recipe}.label`) : projectJobTitle(job.run));

/**
 * Builds' history (2026-12-10, history.ts): every finished build of this project, kept across
 * restarts. A build still held this session opens its log; a fluxon.yaml build can start again
 * with the same options; a bundle that built and didn't upload offers Upload again.
 */
export function BuildHistory({ held, onOpen, onStarted }: { readonly held: ReadonlySet<string>; readonly onOpen: (id: string) => void; readonly onStarted: (job: Job) => void }) {
  const [list, setList] = useState<readonly Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    window.fluxon.builds.history().then(setList, (failed: unknown) => setError(message(failed)));
  }, []);

  useEffect(load, [load]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && load());

  const act = async (work: () => Promise<Job>) => {
    try {
      onStarted(await work());
      setError(null);
    } catch (failed) {
      setError(message(failed));
    }
  };

  return (
    <section className="card build-history">
      <p className="muted small">{t('history.intro')}</p>
      {error ? <p className="problem small">{error}</p> : null}
      {list && list.length === 0 ? <p className="muted small">{t('history.empty')}</p> : null}
      <ul>
        {(list ?? []).map((job) => (
          <li key={job.id} className={`build-history-row ${job.status}`}>
            <span className={`tab-dot ${job.status}`} aria-hidden="true" />
            <span className="build-history-text">
              <span>{titleOf(job)}</span>
              <span className="muted small">
                {[t(`history.state.${job.status}`), when(job.startedAt), job.endedAt ? t('history.took', { time: took(job.startedAt, job.endedAt) }) : undefined].filter(Boolean).join(' · ')}
              </span>
            </span>
            {held.has(job.id) ? <IconButton label={t('history.open')} hint={t('history.openHint')} path={Glyphs.lines} onClick={() => onOpen(job.id)} /> : null}
            {job.bundle && held.has(job.id) ? (
              <IconButton tone="primary" label={t('history.upload')} hint={t('history.uploadHint')} path={Glyphs.upload} onClick={() => void act(() => window.fluxon.builds.uploadAgain(job.id))} />
            ) : null}
            {job.run && job.run.kind !== 'test' ? (
              <IconButton label={t('history.again')} hint={t('history.againHint')} path={Glyphs.refresh} onClick={() => void act(() => window.fluxon.builds.startProject(job.run!))} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** What the builds left on this PC: the APKs Devices can install, and the last release's manifest. */
export function BuildOutputs() {
  const [found, setFound] = useState<Artifacts | null | undefined>(undefined);
  const load = useCallback(() => {
    window.fluxon.builds.artifacts().then(setFound, () => setFound(null));
  }, []);

  useEffect(load, [load]);
  useAppEvent('job.changed', (job) => job.status !== 'running' && load());

  return (
    <section className="card build-outputs">
      <p className="muted small">{t('outputs.intro')}</p>
      {found && found.release ? (
        <p className="small">
          {t('outputs.release', { version: found.release.version ?? '?', commit: found.release.commit?.slice(0, 7) ?? '?' })}
          {found.release.dirty ? <span className="warning"> · {t('outputs.dirty')}</span> : null}
        </p>
      ) : null}
      {found === null || (found && found.apks.length === 0) ? <p className="muted small">{t('outputs.empty')}</p> : null}
      <ul>
        {(found?.apks ?? []).map((apk) => (
          <li key={apk.file} className="build-output-row" data-tip={apk.file}>
            <span className="mono small build-output-file">{apk.file.split(/[\\/]/).slice(-2).join('/')}</span>
            <span className="muted small">
              {[t(`outputs.${apk.formFactor}`), size(apk.bytes), when(apk.modified)].join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
