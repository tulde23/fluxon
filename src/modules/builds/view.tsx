import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { Artifacts, CodeState, Job, JobWithLines, TagSuggestion } from './api.ts';
import { shortCommit } from './api.ts';
import { conflicts, isProblem, isTag, type OptionId, orbArgs, type RecipeId, RecipeIds, type RecipeOptions, Recipes } from './recipes.ts';
import { lineTone } from './lineTone.ts';
import './builds.css';

const t = createT(buildsText);

/** The newest lines kept in the window per job; main keeps its own copy for a reload. */
const MaxLines = 20_000;

const elapsed = (from: string, to?: string) => {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  const minutes = Math.floor(seconds / 60);

  return minutes > 0 ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
};

/**
 * Build on either machine, and watch it happen.
 *
 * Every recipe is an `orb` command (recipes.ts); this screen chooses one, shows the
 * exact command, and streams its output into a console that follows the newest line.
 * Builds that share no checkout run side by side, each in its own tab (`Workspace`).
 * Above the recipes, which code each machine holds, because an iOS build builds
 * whatever the Mac has checked out, and that is often not what this PC has.
 */
function Builds() {
  const [code, setCode] = useState<readonly CodeState[] | null>(null);
  const [codeBusy, setCodeBusy] = useState<'refresh' | 'match' | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<Artifacts | null>(null);
  const [jobs, setJobs] = useState<JobWithLines[]>([]);
  const [selectedJob, setSelectedJob] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<RecipeId | null>(null);
  // Pruning the release a new one replaces is the usual case, so it starts ticked.
  const [options, setOptions] = useState<Partial<Record<RecipeId, RecipeOptions>>>({
    androidRelease: { pruneOld: true },

    // TestFlight refuses a number it has seen, and master has to know which one was used.
    iosRelease: { pushBuildNumber: true },

    // Play refuses a versionCode it has accepted, and only after the upload; and master
    // has to know which one was used, the same as TestFlight's build number.
    androidBundle: { bump: true, pushBuildNumber: true },
    androidWearBundle: { bump: true },
  });
  const [suggestion, setSuggestion] = useState<TagSuggestion | 'loading' | { error: string }>('loading');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<{ recipe: RecipeId; text: string } | null>(null);
  const [follow, setFollow] = useState(true);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);

  const refreshCode = useCallback(async () => {
    setCodeBusy('refresh');
    setCodeError(null);

    try {
      setCode(await window.orb.builds.code());
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  }, []);

  /**
   * The next tag, from the newest published release. It fills the tag field only when
   * that is empty, so a tag somebody typed is never replaced behind their back.
   */
  const refreshSuggestion = useCallback(async () => {
    setSuggestion('loading');

    try {
      const found = await window.orb.builds.suggestTag();

      setSuggestion(found);
      setOptions((current) =>
        current.androidRelease?.tag || !found.next
          ? current
          : { ...current, androidRelease: { ...current.androidRelease, tag: found.next } },
      );
    } catch (error) {
      setSuggestion({ error: message(error) });
    }
  }, []);

  useEffect(() => {
    void refreshCode();
    void refreshSuggestion();
    void window.orb.builds.artifacts().then(setArtifacts);
    void window.orb.builds.jobs().then((found) => {
      setJobs([...found]);
      setSelectedJob((current) => current ?? found.at(-1)?.id ?? null);
    });

    const offOutput = window.orb.builds.onOutput((batch) =>
      setJobs((current) =>
        current.map((job) => (job.id === batch.jobId ? { ...job, lines: [...job.lines, ...batch.lines].slice(-MaxLines) } : job)),
      ),
    );
    const offJob = window.orb.builds.onJob((job: Job) => {
      setJobs((current) =>
        current.some((existing) => existing.id === job.id)
          ? current.map((existing) => (existing.id === job.id ? { ...existing, ...job } : existing))
          : [...current, { ...job, lines: [] }],
      );

      // A new job with no tab chosen gets chosen; one started beside a tab being read
      // does not pull the view away from it (start() selects its own).
      setSelectedJob((current) => current ?? job.id);

      if (job.status !== 'running') {
        // What a finished build changes: the APKs in dist/, the Mac's checkout, and
        // after a release, which release is the latest.
        void window.orb.builds.artifacts().then(setArtifacts);
        void refreshCode();

        if (job.recipe === 'androidRelease') {
          setOptions((current) => ({ ...current, androidRelease: { ...current.androidRelease, tag: '' } }));
          void refreshSuggestion();
        }
      }
    });

    return () => {
      offOutput();
      offJob();
    };
  }, [refreshCode, refreshSuggestion]);

  const job = jobs.find((candidate) => candidate.id === selectedJob) ?? null;

  /** The running job a recipe would have to wait for, the same rule main enforces. */
  const blocker = (recipe: RecipeId) => jobs.find((candidate) => candidate.status === 'running' && conflicts(candidate.recipe, recipe));
  const macBusy = jobs.some((candidate) => candidate.status === 'running' && Recipes[candidate.recipe].uses.includes('mac'));

  /** A closed tab hands the view to its neighbour, the way a browser does. */
  const close = (id: string) => {
    const at = jobs.findIndex((candidate) => candidate.id === id);
    const rest = jobs.filter((candidate) => candidate.id !== id);

    setJobs(rest);
    setSelectedJob((current) => (current === id ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : current));
    void window.orb.builds.dismiss(id);
  };

  const anyRunning = jobs.some((candidate) => candidate.status === 'running');

  // Every running tab shows its time, not only the one on screen.
  useEffect(() => {
    if (!anyRunning) {
      return;
    }

    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);

    return () => clearInterval(timer);
  }, [anyRunning]);

  const shown = useMemo(() => (job ? (problemsOnly ? job.lines.filter(isProblem) : job.lines) : []), [job, problemsOnly]);

  useEffect(() => {
    if (follow) {
      bottom.current?.scrollIntoView({ block: 'end' });
    }
  }, [shown.length, follow, selectedJob]);

  const optionsFor = (recipe: RecipeId) => options[recipe] ?? {};
  const setOption = (recipe: RecipeId, change: Partial<RecipeOptions>) =>
    setOptions((current) => ({ ...current, [recipe]: { ...current[recipe], ...change } }));

  const start = async (recipe: RecipeId) => {
    const spec = Recipes[recipe];
    const chosen = optionsFor(recipe);

    setFormError(null);

    if (spec.needsTag && !(chosen.tag && isTag(chosen.tag))) {
      setExpanded(recipe);
      setFormError({ recipe, text: t('tagInvalid') });

      return;
    }

    if (spec.needsKeychain && !password) {
      setExpanded(recipe);
      setFormError({ recipe, text: t('passwordHint') });

      return;
    }

    // The release a prune deletes is the one the suggestion was made from, named in the
    // form beside the checkbox, never worked out afresh after the build.
    const previous = recipe === 'androidRelease' && typeof suggestion === 'object' && 'repo' in suggestion ? suggestion.latest : undefined;

    try {
      const started = await window.orb.builds.start(recipe, { ...chosen, previous }, spec.needsKeychain ? password : undefined);

      setSelectedJob(started.id);
      setFollow(true);
    } catch (error) {
      setExpanded(recipe);
      setFormError({ recipe, text: message(error) });
    } finally {
      // The password is used once and not kept, here or anywhere.
      if (spec.needsKeychain) {
        setPassword('');
      }
    }
  };

  const matchMac = async () => {
    setCodeBusy('match');
    setCodeError(null);

    try {
      const mac = await window.orb.builds.matchMac();

      setCode((current) => current?.map((state) => (state.machine === 'mac' ? mac : state)) ?? null);
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  };

  const copy = async () => {
    if (job) {
      await navigator.clipboard.writeText(shown.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const local = code?.find((state) => state.machine === 'local');
  const mac = code?.find((state) => state.machine === 'mac');
  const differs = local?.commit && mac?.commit && (local.commit !== mac.commit || local.branch !== mac.branch);

  return (
    <div className="builds">
      <div className="builds-side">
        <section className="card">
          <div className="row">
            <h3 className="grow">{t('code.title')}</h3>
            <button className="secondary" onClick={() => void refreshCode()} disabled={codeBusy !== null}>
              {t('code.refresh')}
            </button>
          </div>
          {code?.map((state) => (
            <div key={state.machine} className="code-line">
              <strong>{common(`machines.${state.machine}`)}</strong>
              {state.reachable ? (
                <>
                  <span className={state.dirty ? 'warn-text small' : 'muted small'}>
                    {state.dirty ? t('code.dirty', { count: state.dirty }) : t('code.clean')}
                    {state.machine === 'local' && state.unpushed === null && ` · ${t('code.noUpstream')}`}
                    {state.machine === 'local' && (state.unpushed ?? 0) > 0 && ` · ${t('code.unpushed', { count: state.unpushed ?? 0 })}`}
                  </span>
                  <code className="branch" title={state.subject}>
                    {t('code.branch', { branch: state.branch ?? '?', commit: shortCommit(state.commit) })}
                  </code>
                </>
              ) : (
                <span className="problem small">{t('code.unreachable', { error: state.error ?? '' })}</span>
              )}
            </div>
          ))}
          {code && <p className={differs ? 'warn-text small' : 'muted small'}>{differs ? t('code.differs') : t('code.same')}</p>}
          {differs && (
            <div className="row wrap">
              <button onClick={() => void matchMac()} disabled={codeBusy !== null || macBusy} title={t('code.matchHint')}>
                {codeBusy === 'match' ? t('code.matching') : t('code.match')}
              </button>
              <button className="secondary" onClick={() => void start('syncMac')} disabled={blocker('syncMac') !== undefined} title={t('code.syncHint')}>
                {t('code.sync')}
              </button>
            </div>
          )}
          {codeError && <p className="problem small">{common('error', { error: codeError })}</p>}
        </section>

        {(['android', 'ios'] as const).map((group) => (
          <section key={group} className="card">
            <h3>{t(`groups.${group}`)}</h3>
            {RecipeIds.filter((id) => Recipes[id].group === group && id !== 'syncMac').map((id) => {
              const spec = Recipes[id];
              const hasForm = spec.options.length > 0 || spec.needsTag || spec.needsKeychain;
              const waitingFor = blocker(id);
              const busy = waitingFor !== undefined;
              const chosen = optionsFor(id);
              let preview = '';

              try {
                preview = `orb ${orbArgs(id, chosen).join(' ')}`;
              } catch {
                preview = `orb ${orbArgs(id === 'androidRelease' ? 'androidBoth' : id).join(' ')} …`;
              }

              return (
                <div key={id} className={expanded === id ? 'recipe open' : 'recipe'}>
                  <div className="row">
                    <div className="grow">
                      <div className="name">{t(`recipes.${id}.label`)}</div>
                      <div className="muted small">{t(`recipes.${id}.hint`)}</div>
                    </div>
                    {hasForm && (
                      <button
                        className="icon-toggle"
                        onClick={() => setExpanded(expanded === id ? null : id)}
                        aria-expanded={expanded === id}
                        aria-label={t(`recipes.${id}.label`)}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={expanded === id ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
                        </svg>
                      </button>
                    )}
                    <button onClick={() => void start(id)} disabled={busy} title={waitingFor ? t('busyHint', { command: waitingFor.command }) : preview}>
                      {busy ? t('busy') : t('run')}
                    </button>
                  </div>
                  {expanded === id && (
                    <div className="recipe-form">
                      {spec.needsTag && (
                        <label className="stack">
                          <span className="small muted">{t('tag')}</span>
                          <input className="field mono" placeholder={t('tagPlaceholder')} value={chosen.tag ?? ''} onChange={(event) => setOption(id, { tag: event.target.value.trim() })} />
                          <ReleaseNote
                            suggestion={suggestion}
                            tag={chosen.tag}
                            onUse={(tag) => setOption(id, { tag })}
                          />
                        </label>
                      )}
                      {spec.options.map((option: OptionId) => {
                        const latest = typeof suggestion === 'object' && 'repo' in suggestion ? suggestion.latest : undefined;

                        if (option === 'pruneOld' && !latest) {
                          return (
                            <p key={option} className="muted small">
                              {t('release.pruneNothing')}
                            </p>
                          );
                        }

                        return (
                          <label key={option} className="toggle">
                            <input type="checkbox" checked={chosen[option] === true} onChange={(event) => setOption(id, { [option]: event.target.checked })} />
                            {option === 'pruneOld' && latest ? t('release.pruneNamed', { tag: latest }) : t(`options.${option}`)}
                          </label>
                        );
                      })}
                      {spec.needsKeychain && (
                        <label className="stack">
                          <span className="small muted">{t('password')}</span>
                          <input
                            className="field"
                            type="password"
                            autoComplete="off"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            onKeyDown={(event) => event.key === 'Enter' && void start(id)}
                          />
                          <span className="small muted">{t('passwordHint')}</span>
                        </label>
                      )}
                      <code className="address block">{preview}</code>
                      {formError?.recipe === id && <p className="problem small">{formError.text}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}

        <section className="card">
          <h3>{t('artifacts.title')}</h3>
          {artifacts && artifacts.apks.length > 0 ? (
            artifacts.apks.map((apk) => (
              <div key={apk.file} className="apk">
                <div className="small">
                  {t('artifacts.apk', {
                    when: new Date(apk.modified).toLocaleString(),
                    size: (apk.bytes / 1024 / 1024).toFixed(1),
                    kind: apk.formFactor === 'watch' ? t('artifacts.watch') : t('artifacts.phone'),
                  })}
                </div>
                <code className="address block">{apk.file}</code>
              </div>
            ))
          ) : (
            <p className="muted small">{t('artifacts.none')}</p>
          )}
          {artifacts?.release && (
            <p className="muted small">
              {t('artifacts.release', {
                version: artifacts.release.version ?? '?',
                branch: artifacts.release.branch ?? '?',
                commit: artifacts.release.commit?.slice(0, 7) ?? '?',
                dirty: artifacts.release.dirty ? t('artifacts.dirty') : '',
                when: artifacts.release.builtAt ? new Date(artifacts.release.builtAt).toLocaleString() : '?',
              })}
            </p>
          )}
        </section>
      </div>

      <div className="console">
        {jobs.length > 0 && (
          <div className="console-tabs" role="tablist">
            {jobs.map((candidate) => (
              <div
                key={candidate.id}
                role="tab"
                tabIndex={0}
                aria-selected={candidate.id === selectedJob}
                className={candidate.id === selectedJob ? 'console-tab selected' : 'console-tab'}
                title={`${common(`machines.${candidate.machine}`)} · ${candidate.command}`}
                onClick={() => setSelectedJob(candidate.id)}
                onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && setSelectedJob(candidate.id)}
              >
                <span className={`tab-dot ${candidate.status}`} aria-label={t(`console.state.${candidate.status}`)} />
                <span className="tab-name">{t(`recipes.${candidate.recipe}.label`)}</span>
                <span className="tab-time muted">{elapsed(candidate.startedAt, candidate.endedAt)}</span>
                {candidate.status !== 'running' && (
                  <button
                    className="tab-close"
                    aria-label={t('console.close')}
                    title={t('console.close')}
                    onClick={(event) => {
                      event.stopPropagation();
                      close(candidate.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="console-bar">
          {job && <code className="console-command">{common(`machines.${job.machine}`)} · {job.command}</code>}
          {job && (
            <span className={`job-status ${job.status}`}>
              {t(`console.status.${job.status}`, { elapsed: elapsed(job.startedAt, job.endedAt), code: job.exitCode ?? '?' })}
            </span>
          )}
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />
            {t('console.problems')}
          </label>
          <label className="toggle">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
            {t('console.follow')}
          </label>
          <button className="secondary" onClick={() => void copy()} disabled={!job}>
            {copied ? t('console.copied') : t('console.copy')}
          </button>
          {job?.status === 'running' && (
            <button className="danger" onClick={() => void window.orb.builds.cancel(job.id)}>
              {t('console.cancel')}
            </button>
          )}
        </div>
        <div
          className="console-lines"
          onWheel={(event) => {
            // Scrolling up to read is a request to stop following, as in a terminal.
            if (event.deltaY < 0) {
              setFollow(false);
            }
          }}
        >
          {!job && <p className="muted">{t('console.empty')}</p>}
          {job && problemsOnly && shown.length === 0 && <p className="muted">{t('console.noProblems')}</p>}
          {shown.map((line, index) => {
            const { tone, head } = lineTone(line);

            return (
              <div key={index} className={`console-line tone-${tone}`}>
                {head ? (
                  <>
                    <span className="step-head">{line.slice(0, head)}</span>
                    <span className="step-rest">{line.slice(head)}</span>
                  </>
                ) : (
                  line
                )}
              </div>
            );
          })}
          <div ref={bottom} />
        </div>
        {job && <div className="console-foot muted small">{t('console.lines', { count: job.lines.length })}</div>}
      </div>
    </div>
  );
}

/** Where the suggested tag came from, and a way back to it after editing. */
function ReleaseNote({
  suggestion,
  tag,
  onUse,
}: {
  suggestion: TagSuggestion | 'loading' | { error: string };
  tag?: string;
  onUse: (tag: string) => void;
}) {
  if (suggestion === 'loading') {
    return <span className="small muted">{t('release.checking')}</span>;
  }

  if ('error' in suggestion) {
    return <span className="small problem">{t('release.error', { error: suggestion.error })}</span>;
  }

  if (!suggestion.latest) {
    return <span className="small muted">{t('release.none')}</span>;
  }

  return (
    <span className="small muted row">
      {t('release.latest', { tag: suggestion.latest })}
      {suggestion.next && tag !== suggestion.next && (
        <button className="link" onClick={() => onUse(suggestion.next ?? '')}>
          {t('release.use', { tag: suggestion.next })}
        </button>
      )}
    </span>
  );
}

/** A hammer over a box: something being made. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 13h18v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
    <path d="M8 13V9h8v4" />
    <path d="m14 5 3-3 3 3-3 3z" />
    <path d="M12 9V7l3-3" />
  </svg>
);

export const buildsView: ModuleView = {
  title: t('title'),
  group: 'build',
  icon: Icon,
  View: Builds,
};
