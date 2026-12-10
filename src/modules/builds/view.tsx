import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { message, type ModuleView } from '../../ui/module.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { isOwnJob, windowProject } from '../../ui/project.ts';
import { common } from '../../ui/text.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { CodeState, Job, ProjectRun, PullReport, TagSuggestion } from './api.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { isOrbRecipe, PasswordNeeded, shortCommit } from './api.ts';
import { ProjectRecipesPanel, projectJobTitle, projectPlatforms, useProjectRecipes, type BuildPlatform } from './ProjectRecipes.tsx';
import {
  type BuiltBundle,
  compareAppVersions,
  conflicts,
  isAppVersion,
  isTag,
  type OptionId,
  orbArgs,
  type RecipeId,
  RecipeIds,
  type RecipeOptions,
  Recipes,
  uploadRecipeFor,
} from './recipes.ts';
import { appendLines, emptyLog, logOf, problemsOnly as onlyProblems, type ConsoleChunk, type ConsoleLog } from './consoleLog.ts';
import { BuildHistory, BuildOutputs } from './BuildsSide.tsx';
import { PasswordDialog } from './PasswordDialog.tsx';
import { VersionDialog } from './VersionDialog.tsx';
import './builds.css';

const t = createT(buildsText);

/** A job as the window holds it: its lines are a chunked log (consoleLog.ts), not an array. */
type ViewJob = Job & { readonly log: ConsoleLog };

/**
 * One chunk of a console. Memoised on the chunk, which never changes once full, so a
 * batch re-renders only the last one; `content-visibility` in builds.css lets the
 * browser skip laying out and painting the chunks scrolled out of view.
 */
const ConsoleChunkView = memo(function ConsoleChunkView({ chunk }: { chunk: ConsoleChunk }) {
  return (
    <div className="console-chunk">
      {chunk.lines.map((line, index) => (
        <div key={index} className={`console-line tone-${line.tone}`}>
          {line.head ? (
            <>
              <span className="step-head">{line.text.slice(0, line.head)}</span>
              <span className="step-rest">{line.text.slice(line.head)}</span>
            </>
          ) : (
            line.text
          )}
        </div>
      ))}
    </div>
  );
});

/** A running lane's newest line, so each build says where it is without opening its console. */
const lastLine = (log: ConsoleLog): string => {
  for (let chunk = log.chunks.length - 1; chunk >= 0; chunk -= 1) {
    const lines = log.chunks[chunk]!.lines;

    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const text = lines[index]!.text.trim();

      if (text) {
        return text.length > 140 ? `${text.slice(0, 140)}…` : text;
      }
    }
  }

  return '';
};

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
/**
 * Recipes that stay in the code and in `orb`, but are not offered on this page
 * (2026-10-08). Sync is the Code bar's button. The GitHub release is no longer how a
 * build is shared. Prebuild and Pods run inside TestFlight whenever the build number
 * moved, which is every release, and inside the simulator builds unless "Skip prebuild"
 * is ticked; after a native change at the same number, `orb ios prebuild` in a terminal
 * is still the way.
 */
const Hidden: ReadonlySet<RecipeId> = new Set([
  'syncMac',
  'androidRelease',
  'iosPrebuild',
  'iosPods',
  // Upload again sends a bundle a failed job built, so it is a button on that job's
  // console and never a row: on its own it would have nothing to send.
  'androidUploadAgain',
  'androidWearUploadAgain',
]);

/** Where the side column's open platform tab is remembered. */
const PlatformKey = 'fluxon.builds.platform';

function Builds() {
  const [code, setCode] = useState<readonly CodeState[] | null>(null);
  const [codeBusy, setCodeBusy] = useState<'refresh' | 'match' | 'pull' | null>(null);
  const [pulls, setPulls] = useState<readonly PullReport[] | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<ViewJob[]>([]);
  const [selectedJob, setSelectedJob] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<RecipeId | null>(null);
  // Pruning the release a new one replaces is the usual case, so it starts ticked.
  const [options, setOptions] = useState<Partial<Record<RecipeId, RecipeOptions>>>({
    androidRelease: { pruneOld: true },

    // TestFlight refuses a number it has seen, and main has to know which one was used.
    iosRelease: { pushBuildNumber: true },

    // Play refuses a versionCode it has accepted, and only after the upload; and main
    // has to know which one was used, the same as TestFlight's build number.
    androidBundle: { bump: true, pushBuildNumber: true },
    androidWearBundle: { bump: true, pushBuildNumber: true },
  });
  const [suggestion, setSuggestion] = useState<TagSuggestion | 'loading' | { error: string }>('loading');
  // The signing recipe waiting on the password dialog (PasswordDialog.tsx); never the password.
  const [askingPassword, setAskingPassword] = useState<RecipeId | null>(null);
  // A fluxon.yaml TestFlight build waiting on the same dialog (ProjectRecipes.tsx).
  const [askingRun, setAskingRun] = useState<ProjectRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [raisingVersion, setRaisingVersion] = useState(false);
  const [formError, setFormError] = useState<{ recipe: RecipeId; text: string } | null>(null);
  const [againError, setAgainError] = useState<{ jobId: string; text: string } | null>(null);
  const [follow, setFollow] = useState(true);
  const [sideView, setSideView] = useState<'build' | 'history' | 'outputs'>('build');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);

  const refreshCode = useCallback(async () => {
    setCodeBusy('refresh');
    setCodeError(null);

    try {
      setCode(await window.fluxon.builds.code());
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  }, []);

  // A pull or a branch switch from the project switcher moves this checkout: show it.
  useAppEvent('checkout.changed', () => void refreshCode());

  /**
   * The next tag, from the newest published release. It fills the tag field only when
   * that is empty, so a tag somebody typed is never replaced behind their back.
   */
  const refreshSuggestion = useCallback(async () => {
    setSuggestion('loading');

    try {
      const found = await window.fluxon.builds.suggestTag();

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

  // This window's project: the queue is every project's, and this tab shows its own jobs.
  const projectRoot = useRef<string | undefined>(undefined);

  useEffect(() => {
    void refreshCode();
    void refreshSuggestion();
    void windowProject()
      .then((project) => {
        projectRoot.current = project?.root;

        return window.fluxon.builds.jobs();
      })
      .then((all) => {
        const found = all.filter((job) => isOwnJob(job, projectRoot.current));

        setJobs(found.map(({ lines, ...rest }) => ({ ...rest, log: logOf(lines) })));
        setSelectedJob((current) => current ?? found.at(-1)?.id ?? null);
      });

    const offOutput = window.fluxon.builds.onOutput((batch) =>
      setJobs((current) =>
        current.map((job) => (job.id === batch.jobId ? { ...job, log: appendLines(job.log, batch.lines) } : job)),
      ),
    );
    const offJob = window.fluxon.events.on('job.changed', (job: Job) => {
      if (!isOwnJob(job, projectRoot.current)) {
        return;
      }

      setJobs((current) =>
        current.some((existing) => existing.id === job.id)
          ? // Replaced rather than merged, keeping only the lines: main sends the whole job,
            // and a field it has dropped (a bundle uploaded since) must go here too.
            current.map((existing) => (existing.id === job.id ? { ...job, log: existing.log } : existing))
          : [...current, { ...job, log: emptyLog }],
      );

      // A new job with no tab chosen gets chosen; one started beside a tab being read
      // does not pull the view away from it (start() selects its own).
      setSelectedJob((current) => current ?? job.id);

      if (job.status !== 'running') {
        // What a finished build changes here: the Mac's checkout. (The APKs it made are
        // offered on Devices -> App; the card listing them here went on 2026-10-08.)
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
  const blocker = (recipe: RecipeId) =>
    jobs.find((candidate) => candidate.status === 'running' && (isOrbRecipe(candidate.recipe) ? conflicts(candidate.recipe, recipe) : false));
  const macBusy = jobs.some((candidate) => candidate.status === 'running' && (isOrbRecipe(candidate.recipe) ? Recipes[candidate.recipe].uses.includes('mac') : candidate.machine === 'mac'));

  // orb's recipes are Orbit's: offered only in a project that has orb (ProjectRecipes.tsx).
  const { recipes: projectRecipes, error: projectError, orb } = useProjectRecipes();

  /*
   * iOS and Android as two tabs at the top of the side column (2026-11-30), each showing
   * only its own sections, where the column used to be every card in one long scroll.
   * A project that builds for one platform has the one tab. The choice is remembered for
   * the next window; a remembered platform this project doesn't build falls to the first.
   */
  const platforms = projectPlatforms(projectRecipes, orb);
  const [chosenPlatform, setChosenPlatform] = useState<BuildPlatform | null>(() => {
    try {
      const kept = localStorage.getItem(PlatformKey);

      return kept === 'ios' || kept === 'android' ? kept : null;
    } catch {
      return null;
    }
  });
  const platform = chosenPlatform && platforms.includes(chosenPlatform) ? chosenPlatform : platforms[0];

  /*
   * A platform fluxon.yaml builds shows only the yaml's cards, none of orb's rows
   * (2026-11-30): its Android and iOS builds do what orb's did, and both at once read as
   * the same builds twice. orb's rows stay for a platform the yaml doesn't build yet, and
   * for a yaml with problems, so a broken file never leaves nothing to run.
   */
  const yamlBuilds = (group: BuildPlatform) =>
    projectRecipes !== null &&
    projectRecipes.file !== null &&
    projectRecipes.problems === 0 &&
    projectRecipes.apps.some((app) => (group === 'android' ? app.android : app.ios));
  const choosePlatform = (next: BuildPlatform) => {
    setChosenPlatform(next);

    try {
      localStorage.setItem(PlatformKey, next);
    } catch {
      // Only a convenience: the tab still switches.
    }
  };

  /** A closed tab hands the view to its neighbour, the way a browser does. */
  const close = (id: string) => {
    const at = jobs.findIndex((candidate) => candidate.id === id);
    const rest = jobs.filter((candidate) => candidate.id !== id);

    setJobs(rest);
    setSelectedJob((current) => (current === id ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : current));
    void window.fluxon.builds.dismiss(id);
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

  const shown = useMemo(() => (job ? (problemsOnly ? onlyProblems(job.log) : job.log) : emptyLog), [job, problemsOnly]);

  useEffect(() => {
    if (follow) {
      bottom.current?.scrollIntoView({ block: 'end' });
    }
  }, [shown.count, follow, selectedJob]);

  const optionsFor = (recipe: RecipeId) => options[recipe] ?? {};
  const setOption = (recipe: RecipeId, change: Partial<RecipeOptions>) =>
    setOptions((current) => ({ ...current, [recipe]: { ...current[recipe], ...change } }));

  /**
   * Runs a recipe. One that signs on the Mac asks for the password first, in a dialog,
   * and comes back here with it; the password is passed on once and kept nowhere.
   */
  const start = async (recipe: RecipeId, password?: string) => {
    const spec = Recipes[recipe];
    const chosen = optionsFor(recipe);

    setFormError(null);

    if (spec.needsTag && !(chosen.tag && isTag(chosen.tag))) {
      setExpanded(recipe);
      setFormError({ recipe, text: t('tagInvalid') });

      return;
    }

    // The release a prune deletes is the one the suggestion was made from, named in the
    // form beside the checkbox, never worked out afresh after the build.
    const previous = recipe === 'androidRelease' && typeof suggestion === 'object' && 'repo' in suggestion ? suggestion.latest : undefined;

    try {
      const started = await window.fluxon.builds.start(recipe, { ...chosen, previous }, spec.needsKeychain ? password : undefined);

      setSelectedJob(started.id);
      setFollow(true);
    } catch (error) {
      // Keylo doesn't have the Mac's password (or the identity check was declined): ask.
      if (spec.needsKeychain && !password && message(error).includes(PasswordNeeded)) {
        setAskingPassword(recipe);

        return;
      }

      setExpanded(recipe);
      setFormError({ recipe, text: message(error) });
    }
  };

  /** Upload again, from a bundle job that built its bundle and failed to send it. */
  const uploadAgain = async (from: ViewJob) => {
    setAgainError(null);

    try {
      const started = await window.fluxon.builds.uploadAgain(from.id);

      setSelectedJob(started.id);
      setFollow(true);
    } catch (error) {
      setAgainError({ jobId: from.id, text: message(error) });
    }
  };

  /** The bar's Pull and refresh: fetch and fast-forward both machines, then read them again. */
  const pullCode = async () => {
    setCodeBusy('pull');
    setCodeError(null);

    try {
      setPulls(await window.fluxon.builds.pull());
      setCode(await window.fluxon.builds.code());
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  };

  /** Discards exactly the files a pull named as in the way, after asking, then fast-forwards. */
  const discardAndPull = async (report: PullReport) => {
    const files = report.blockers ?? [];
    const machine = common(`machines.${report.machine}`);

    if (files.length === 0 || !(await askConfirm(t('pull.confirmDiscard', { machine, files: files.join(', ') })))) {
      return;
    }

    setCodeBusy('pull');
    setCodeError(null);

    try {
      const next = await window.fluxon.builds.discardAndPull(report.machine, files);

      setPulls((current) => current?.map((other) => (other.machine === next.machine ? next : other)) ?? [next]);
      setCode(await window.fluxon.builds.code());
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  };

  const matchMac = async () => {
    setCodeBusy('match');
    setCodeError(null);

    try {
      const mac = await window.fluxon.builds.matchMac();

      setCode((current) => current?.map((state) => (state.machine === 'mac' ? mac : state)) ?? null);
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  };

  const copy = async () => {
    if (job) {
      await navigator.clipboard.writeText(shown.chunks.flatMap((chunk) => chunk.lines.map((line) => line.text)).join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const local = code?.find((state) => state.machine === 'local');
  const mac = code?.find((state) => state.machine === 'mac');
  const differs = local?.commit && mac?.commit && (local.commit !== mac.commit || local.branch !== mac.branch);
  // The version to raise from: the higher of the two checkouts', so neither is offered a step back.
  const version = [local?.version, mac?.version]
    .filter((found): found is string => found !== undefined && isAppVersion(found))
    .sort(compareAppVersions)
    .at(-1);

  return (
    <div className="builds">
      <div className="builds-side">
        <div className="segmented builds-views" role="radiogroup" aria-label={t('sideViews.label')}>
          {(['build', 'history', 'outputs'] as const).map((id) => (
            <button key={id} type="button" role="radio" aria-checked={sideView === id} className={sideView === id ? 'active' : undefined} onClick={() => setSideView(id)}>
              {t(`sideViews.${id}`)}
            </button>
          ))}
        </div>
        {sideView === 'history' ? (
          <BuildHistory
            held={new Set(jobs.map((job) => job.id))}
            onOpen={setSelectedJob}
            onStarted={(started) => {
              setSelectedJob(started.id);
              setFollow(true);
            }}
          />
        ) : null}
        {sideView === 'outputs' ? <BuildOutputs /> : null}
        <div className="builds-build" hidden={sideView !== 'build'}>
        {platforms.length > 0 && (
          <div className="platform-tabs" role="tablist" aria-label={t('platforms.label')}>
            {platforms.map((each) => (
              <button key={each} type="button" role="tab" aria-selected={platform === each} className={platform === each ? 'active' : undefined} onClick={() => choosePlatform(each)}>
                {t(`platforms.${each}`)}
              </button>
            ))}
          </div>
        )}
        <ProjectRecipesPanel
          recipes={projectRecipes}
          loadError={projectError}
          platform={platform}
          jobs={jobs}
          onStarted={(started) => {
            setSelectedJob(started.id);
            setFollow(true);
          }}
          onNeedsPassword={(run) => {
            setRunError(null);
            setAskingRun(run);
          }}
        />
        {runError && <p className="problem small">{runError}</p>}
        {orb !== false && (['android', 'ios'] as const).filter((group) => group === platform && !yamlBuilds(group)).map((group) => (
          /*
            One line per recipe (2026-10-08): its name and ▶ to run. Clicking the row
            opens it, showing the description and the options when there are any. The
            description under every name made the column a wall of text that had to be
            scrolled to reach iOS; an ⓘ to hover was tried and read as doing nothing.
          */
          <section key={group} className="card recipes">
            <h3>{t(`groups.${group}`)}</h3>
            <p className="muted small orb-note">{t('yaml.orbNote')}</p>
            {RecipeIds.filter((id) => Recipes[id].group === group && !Hidden.has(id)).map((id) => {
              const spec = Recipes[id];
              const hasForm = spec.options.length > 0 || spec.needsTag;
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
                  <div className="recipe-row">
                    <button
                      className="recipe-toggle"
                      onClick={() => setExpanded(expanded === id ? null : id)}
                      aria-expanded={expanded === id}
                      data-tip={t(`recipes.${id}.label`)}
                    >
                      <svg className="chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={expanded === id ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                      </svg>
                      <svg className={`recipe-icon ${group}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={RecipeGlyphs[id]} />
                      </svg>
                      <span className="name">{t(`recipes.${id}.label`)}</span>
                      {hasForm && <span className="has-options small muted">{t('hasOptions')}</span>}
                    </button>
                    <IconButton
                      tone="primary"
                      label={busy ? t('busy') : t('runRecipe', { recipe: t(`recipes.${id}.label`) })}
                      hint={waitingFor ? t('busyHint', { command: waitingFor.command }) : preview}
                      disabled={busy}
                      onClick={() => void start(id)}
                      path={Glyphs.run}
                    />
                  </div>
                  {expanded === id && (
                    <div className="recipe-form">
                      <p className="muted small">{t(`recipes.${id}.hint`)}</p>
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
                      <code className="address block">{preview}</code>
                      {formError?.recipe === id && <p className="problem small">{formError.text}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
        </div>
      </div>

      <div className="console">
        {jobs.length > 0 && (
          <div className="console-tabs console-lanes" role="tablist" aria-label={t('lanes.label')}>
            {jobs.map((candidate) => (
              <div
                key={candidate.id}
                role="tab"
                tabIndex={0}
                aria-selected={candidate.id === selectedJob}
                className={candidate.id === selectedJob ? 'console-tab selected' : 'console-tab'}
                data-tip={`${common(`machines.${candidate.machine}`)} · ${candidate.command}`}
                onClick={() => setSelectedJob(candidate.id)}
                onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && setSelectedJob(candidate.id)}
              >
                <span className={`tab-dot ${candidate.status}`} aria-label={t(`console.state.${candidate.status}`)} />
                <span className="tab-name">{isOrbRecipe(candidate.recipe) ? t(`recipes.${candidate.recipe}.label`) : projectJobTitle(candidate.run)}</span>
                <span className="tab-machine muted small">{common(`machines.${candidate.machine}`)}</span>
                {candidate.status === 'running' ? <span className="tab-line mono small muted">{lastLine(candidate.log)}</span> : null}
                <span className="tab-time muted">{elapsed(candidate.startedAt, candidate.endedAt)}</span>
                {candidate.status !== 'running' && (
                  <button
                    className="tab-close"
                    aria-label={t('console.close')}
                    data-tip={t('console.close')}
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
        {/*
          Which code each machine would build, in the console's toolbar (2026-10-08). It was
          a card above the recipes; up here it shares one bar with the console's own controls,
          and the recipes start at the top. The status bar says it in a few words everywhere.
        */}
        <div className="console-bar code-bar">
          {code?.map((state) => (
            <span key={state.machine} className="code-chip" data-tip={state.subject}>
              <strong>{common(`machines.${state.machine}`)}</strong>
              {state.reachable ? (
                <>
                  <code className="branch">{t('code.branch', { branch: state.branch ?? '?', commit: shortCommit(state.commit) })}</code>
                  {state.version && <code className="branch">{t('version.chip', { version: state.version })}</code>}
                  <span className={state.dirty ? 'warn-text small' : 'muted small'}>
                    {state.dirty ? t('code.dirty', { count: state.dirty }) : t('code.clean')}
                    {state.machine === 'local' && state.unpushed === null && ` · ${t('code.noUpstream')}`}
                    {state.machine === 'local' && (state.unpushed ?? 0) > 0 && ` · ${t('code.unpushed', { count: state.unpushed ?? 0 })}`}
                  </span>
                </>
              ) : (
                <span className="problem small">{t('code.unreachable', { error: state.error ?? '' })}</span>
              )}
            </span>
          ))}
          {/* Only with a Mac checkout to compare: a project without one builds here alone. */}
          {code && mac && (
            <span className={differs ? 'warn-text small' : 'muted small'}>{differs ? t('code.differs') : t('code.same')}</span>
          )}
          {differs && (
            <>
              <IconButton
                tone="primary"
                label={codeBusy === 'match' ? t('code.matching') : t('code.match')}
                hint={t('code.matchHint')}
                disabled={codeBusy !== null || macBusy}
                onClick={() => void matchMac()}
                path={Glyphs.branch}
              />
              <IconButton
                label={t('code.sync')}
                hint={t('code.syncHint')}
                disabled={blocker('syncMac') !== undefined}
                onClick={() => void start('syncMac')}
                path={Glyphs.upload}
              />
            </>
          )}
          {version && (
            <IconButton
              label={t('version.raise')}
              hint={anyRunning ? t('version.busyHint', { command: jobs.find((candidate) => candidate.status === 'running')?.command ?? '' }) : t('version.raiseHint')}
              disabled={codeBusy !== null || anyRunning}
              onClick={() => setRaisingVersion(true)}
              path={Glyphs.version}
            />
          )}
          {codeError && <span className="problem small">{common('error', { error: codeError })}</span>}
          <IconButton
            label={codeBusy === 'pull' ? t('code.pulling') : t('code.refresh')}
            hint={t('code.refreshHint')}
            disabled={codeBusy !== null}
            onClick={() => void pullCode()}
            path={Glyphs.refresh}
          />
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />
            {t('console.problems')}
          </label>
          <label className="toggle">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
            {t('console.follow')}
          </label>
          <IconButton
            label={copied ? t('console.copied') : t('console.copy')}
            disabled={!job}
            onClick={() => void copy()}
            path={copied ? Glyphs.copied : Glyphs.copy}
            pressed={copied}
          />
          {job?.status === 'running' && (
            <IconButton tone="danger" label={t('console.cancel')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(job.id)} />
          )}
        </div>
        {/* What the last Pull and refresh did on each machine, until the next one. */}
        {pulls && (
          <div className="console-bar pull-notes">
            {pulls.map((report) => (
              <span key={report.machine} className={`pull-note ${pullTone(report)}`}>
                {pullWords(report)}
                {report.outcome === 'blocked' && !report.detail && (report.blockers?.length ?? 0) > 0 && (
                  <IconButton
                    tone="danger"
                    showLabel
                    label={t('pull.discard')}
                    hint={t('pull.discardHint')}
                    disabled={codeBusy !== null}
                    onClick={() => void discardAndPull(report)}
                    path={Glyphs.erase}
                  />
                )}
              </span>
            ))}
            <IconButton label={t('pull.dismiss')} path={Glyphs.close} onClick={() => setPulls(null)} />
          </div>
        )}
        {/* The chosen build's command and how it stands, only while there is one. */}
        {job && (
          <div className="console-bar">
            <code className="console-command">{common(`machines.${job.machine}`)} · {job.command}</code>
            <span className={`job-status ${job.status}`}>
              {t(`console.status.${job.status}`, { elapsed: elapsed(job.startedAt, job.endedAt), code: job.exitCode ?? '?' })}
            </span>
            {job.status === 'failed' && job.bundle && (
              <AgainButton bundle={job.bundle} waitingFor={blocker(uploadRecipeFor(job.bundle.form))} onClick={() => void uploadAgain(job)} />
            )}
            {againError?.jobId === job.id && <span className="problem small">{againError.text}</span>}
          </div>
        )}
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
          {job && problemsOnly && shown.count === 0 && <p className="muted">{t('console.noProblems')}</p>}
          {shown.chunks.map((chunk) => (
            <ConsoleChunkView key={chunk.seq} chunk={chunk} />
          ))}
          <div ref={bottom} />
        </div>
        {job && <div className="console-foot muted small">{t('console.lines', { count: job.log.count })}</div>}
      </div>
      {askingPassword && (
        <PasswordDialog
          title={t('passwordTitle', { recipe: t(`recipes.${askingPassword}.label`) })}
          onCancel={() => setAskingPassword(null)}
          onSubmit={(password) => {
            const recipe = askingPassword;

            setAskingPassword(null);
            void start(recipe, password);
          }}
        />
      )}
      {askingRun && (
        <PasswordDialog
          title={t('passwordTitle', { recipe: projectJobTitle(askingRun) })}
          onCancel={() => setAskingRun(null)}
          onSubmit={(password) => {
            const run = askingRun;

            setAskingRun(null);
            window.fluxon.builds.startProject(run, password).then(
              (started) => {
                setSelectedJob(started.id);
                setFollow(true);
              },
              (error: unknown) => setRunError(message(error)),
            );
          }}
        />
      )}
      {raisingVersion && version && (
        <VersionDialog
          current={version}
          onClose={(changed) => {
            setRaisingVersion(false);

            if (changed) {
              void refreshCode();
            }
          }}
        />
      )}
    </div>
  );
}

/**
 * Upload again, on a Play bundle job whose bundle was built and whose upload failed
 * (2026-10-13: `Play refused: fetch failed`, twice). It sends that file as it is, as a
 * new job, and pushes the version code afterwards when the failed job had been asked to.
 * Waits, like a recipe's ▶, while something holds the same checkout.
 */
function AgainButton({
  bundle,
  waitingFor,
  onClick,
}: {
  readonly bundle: BuiltBundle;
  readonly waitingFor?: Job;
  readonly onClick: () => void;
}) {
  const hint = waitingFor
    ? t('busyHint', { command: waitingFor.command })
    : t(bundle.pushBuildNumber ? 'again.hintPush' : 'again.hint', { file: bundle.file });

  return (
    <IconButton tone="primary" label={t('again.button')} hint={hint} path={Glyphs.upload} disabled={waitingFor !== undefined} onClick={onClick} />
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

/*
 * What each recipe makes, as a picture beside its name (2026-10-08): a phone, a watch,
 * both, a bug for the debug build, a package for a Play bundle, a laptop for the
 * simulator, brackets for the watch sources and a paper plane for TestFlight. Coloured
 * by platform in the CSS. Every recipe has one, hidden or not, so a new recipe without
 * a picture fails the typecheck.
 */
const Phone = 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2';
const Watch = 'M9 2h6l1 4H8zM9 22h6l1-4H8zM8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z';
const Package = 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8';
const Laptop = 'M4 5h16v10H4zM2 19h20';

const RecipeGlyphs: Record<RecipeId, string> = {
  androidPhone: Phone,
  androidWatch: Watch,
  androidBoth: 'M4 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM17 9h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM18 6h2M18 18h2',
  androidDebug: 'M8 6a4 4 0 0 1 8 0M7 9h10v6a5 5 0 0 1-10 0zM12 9v11M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2',
  androidBundle: Package,
  androidWearBundle: 'M17 8 10 4 3 8v7l7 4 7-4zM3 8l7 4 7-4M10 12v7M19 12h3v6h-3z',
  // An arrow up out of a box: a bundle already made, sent again.
  androidUploadAgain: 'M12 14V3M7 8l5-5 5 5M3 12v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7',
  androidWearUploadAgain: 'M12 14V3M7 8l5-5 5 5M3 12v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7',
  androidRelease: Package,
  syncMac: 'M12 15V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  iosPrebuild: 'M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  iosPods: Package,
  iosSimulator: Laptop,
  iosSimulatorRelease: 'M4 5h16v10H4zM2 19h20M13 7l-3 4h4l-3 4',
  iosWatch: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  iosRelease: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
};

/** Plain for what went as hoped; warn for what needs a person. */
function pullTone(report: PullReport): string {
  return report.outcome === 'fastForwarded' || report.outcome === 'upToDate' ? 'good' : report.outcome === 'ahead' ? 'muted' : 'warn-text';
}

const commits = (count: number) => (count === 1 ? t('pull.commits.one') : t('pull.commits.other', { count }));

/** One machine's result, in a sentence. */
function pullWords(report: PullReport): string {
  const machine = common(`machines.${report.machine}`);
  const branch = report.branch ?? '?';
  const ahead = report.ahead ?? 0;
  const behind = report.behind ?? 0;
  const files = (list: readonly string[] | undefined) => (list ?? []).join(', ');

  switch (report.outcome) {
    case 'upToDate':
      return t('pull.upToDate', { machine, branch });
    case 'fastForwarded':
      return t('pull.fastForwarded', { machine, branch, commits: commits(behind) });
    case 'ahead':
      return t('pull.ahead', { machine, branch, commits: commits(ahead) });
    case 'diverged':
      if (report.detail) {
        return t('pull.divergedUnknown', { machine, branch, ahead, behind, detail: report.detail });
      }

      return (report.conflicts?.length ?? 0) > 0
        ? t('pull.divergedConflicts', { machine, branch, ahead, behind, files: files(report.conflicts) })
        : t('pull.divergedClean', { machine, branch, ahead, behind });
    case 'blocked':
      return report.detail
        ? t('pull.changed', { machine })
        : t('pull.blocked', { machine, commits: commits(behind), files: files(report.blockers) });
    case 'noUpstream':
      return t('pull.noUpstream', { machine, branch });
    case 'detached':
      return t('pull.detached', { machine });
    case 'unreachable':
    case 'failed':
      return t('pull.failed', { machine, detail: report.detail ?? '' });
  }
}

export const buildsView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: Builds,
};
