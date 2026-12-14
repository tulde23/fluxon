import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { isOwnJob, windowProject } from '../../ui/project.ts';
import { common } from '../../ui/text.ts';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import {
  type AndroidRunOptions,
  type BuildOn,
  type CodeState,
  type HistoryBuild,
  type IosRunOptions,
  type IosRunVariant,
  isOrbRecipe,
  type Job,
  LogsKept,
  PasswordNeeded,
  type ProjectRun,
  type PullReport,
  shortCommit,
  type TagSuggestion,
} from './api.ts';
import { HistoryPage } from './BuildsSide.tsx';
import { BuildSummary } from './BuildSummary.tsx';
import { buildStory } from './buildStory.ts';
import { appendLines, ChunkLines, emptyLog, logOf, MaxLines, problemsOnly as onlyProblems } from './consoleLog.ts';
import { clock, ConsoleChunkView, hhmm, jobTitle, lastLine, stepOf, type ViewJob, when, whenShort } from './consoleView.tsx';
import { BranchMenu } from './BranchMenu.tsx';
import { type FailureReason, failureReason } from './failure.ts';
import { PasswordDialog } from './PasswordDialog.tsx';
import {
  AndroidOption,
  androidLine,
  type AndroidApp,
  holds,
  IosOption,
  iosLine,
  type IosApp,
  iosVariantDefaults,
  iosVariantOptions,
  iosVariantsFor,
  projectJobTitle,
  rememberBuildOn,
  rememberedBuildOn,
  StepOption,
  useProjectRecipes,
  type Variant,
  variantDefaults,
  variantOptions,
  Variants,
} from './ProjectRecipes.tsx';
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
import { VersionDialog } from './VersionDialog.tsx';
import './builds.css';

/** Whether the console shows the Summary or the raw log, per viewer. */
const ConsoleViewKey = 'fluxon.builds.consoleView';

const t = createT(buildsText);

/**
 * Recipes that stay in the code and in `orb`, but are not offered on this page
 * (2026-10-08). Sync is the Code strip's button. The GitHub release is no longer how a
 * build is shared. Prebuild and Pods run inside TestFlight whenever the build number
 * moved, and inside the simulator builds unless "Skip prebuild" is ticked. Upload again
 * sends a bundle a failed job built, so it is a button on that job and never a row.
 */
const Hidden: ReadonlySet<RecipeId> = new Set(['syncMac', 'androidRelease', 'iosPrebuild', 'iosPods', 'androidUploadAgain', 'androidWearUploadAgain']);

/** What the left column can choose: an app's variant from fluxon.yaml, one of its recipes, or one of orb's. */
type Choice =
  | { readonly kind: 'android'; readonly app: string; readonly variant: Variant }
  | { readonly kind: 'ios'; readonly app: string; readonly variant: IosRunVariant }
  | { readonly kind: 'recipe'; readonly name: string }
  | { readonly kind: 'orb'; readonly id: RecipeId };

const keyOf = (choice: Choice): string => JSON.stringify(choice);

/** Whether a job is a build of what the row chooses: the newest one gives the row its status. */
function isOf(job: Job, choice: Choice): boolean {
  switch (choice.kind) {
    case 'orb':
      return job.recipe === choice.id;
    case 'recipe':
      return job.run?.kind === 'recipe' && job.run.name === choice.name;
    case 'android':
      return job.run?.kind === 'android' && job.run.app === choice.app && job.run.variant === choice.variant;
    case 'ios':
      return job.run?.kind === 'ios' && job.run.app === choice.app && job.run.variant === choice.variant;
  }
}

/** Where the chosen row is remembered, per project: a convenience, so browser storage. */
const ChoiceKey = 'fluxon.builds.choice';

/**
 * Build on either machine, and watch it happen (board 8, 2026-12-10): the same three columns
 * as Tests. What to build down the left, grouped by app; what's running in the middle, a lane
 * per job and the chosen lane's console under them, full width so Gradle's long lines stay
 * readable; the chosen recipe's options on the right with one Build button. Above it all,
 * which code each machine holds, because an iOS build builds whatever the Mac has checked
 * out. History and outputs is a page of its own (BuildsSide.tsx). Unchanged underneath: the
 * job queue and its workspaces, the chunked console, the keychain dialog.
 */
function Builds() {
  const [code, setCode] = useState<readonly CodeState[] | null>(null);
  const [codeBusy, setCodeBusy] = useState<'refresh' | 'match' | 'pull' | null>(null);
  const [pulls, setPulls] = useState<readonly PullReport[] | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [branchNote, setBranchNote] = useState<string | null>(null);
  const [jobs, setJobs] = useState<ViewJob[]>([]);
  const [history, setHistory] = useState<readonly HistoryBuild[]>([]);
  const [selectedJob, setSelectedJob] = useState<string | null>(null);

  // A build from History in the console (2026-12-11): the chosen row's latest when it isn't a
  // lane this session, with its kept log (`noLog` when it wasn't kept).
  const [past, setPast] = useState<(ViewJob & { readonly noLog?: boolean }) | null>(null);
  const pastTicket = useRef(0);
  const [page, setPage] = useState<'build' | 'history'>('build');
  const [choice, setChoice] = useState<Choice | null>(() => {
    try {
      const kept = localStorage.getItem(ChoiceKey);

      return kept ? (JSON.parse(kept) as Choice) : null;
    } catch {
      return null;
    }
  });

  // orb's recipes: what each has ticked. Pruning the release a new one replaces is the usual
  // case; TestFlight and Play refuse a number they have seen, and main has to know which.
  const [options, setOptions] = useState<Partial<Record<RecipeId, RecipeOptions>>>({
    androidRelease: { pruneOld: true },
    iosRelease: { pushBuildNumber: true },
    androidBundle: { bump: true, pushBuildNumber: true },
    androidWearBundle: { bump: true, pushBuildNumber: true },
  });

  // fluxon.yaml's rows: what each has ticked, by its key, and where each app's Android builds run.
  const [chosen, setChosen] = useState<Record<string, AndroidRunOptions & IosRunOptions>>({});
  const [buildOn, setBuildOn] = useState<Record<string, BuildOn>>({});
  const [suggestion, setSuggestion] = useState<TagSuggestion | 'loading' | { error: string }>('loading');

  // The signing recipe, or fluxon.yaml TestFlight build, waiting on the password dialog; never the password.
  const [askingPassword, setAskingPassword] = useState<RecipeId | null>(null);
  const [askingRun, setAskingRun] = useState<ProjectRun | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [slow, setSlow] = useState(false);
  const [raisingVersion, setRaisingVersion] = useState(false);
  const [againError, setAgainError] = useState<{ jobId: string; text: string } | null>(null);
  const [follow, setFollow] = useState(true);
  const [problemsOnly, setProblemsOnly] = useState(false);

  // Summary (buildStory.ts) or the raw lines; remembered, Summary first.
  const [consoleView, setConsoleViewState] = useState<'summary' | 'log'>(() => (localStorage.getItem(ConsoleViewKey) === 'log' ? 'log' : 'summary'));
  const setConsoleView = (view: 'summary' | 'log') => {
    localStorage.setItem(ConsoleViewKey, view);
    setConsoleViewState(view);
  };

  // A line the Summary asked to see in the log: its whole-log index.
  const [jumpTo, setJumpTo] = useState<number | null>(null);
  const linesBox = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<'log' | 'command' | 'reason' | null>(null);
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

  // A pull or a branch switch from the project bar moves this checkout: show it.
  useAppEvent('checkout.changed', () => void refreshCode());

  /** The next tag, from the newest published release; fills the tag field only when it is empty. */
  const refreshSuggestion = useCallback(async () => {
    setSuggestion('loading');

    try {
      const found = await window.fluxon.builds.suggestTag();

      setSuggestion(found);
      setOptions((current) => (current.androidRelease?.tag || !found.next ? current : { ...current, androidRelease: { ...current.androidRelease, tag: found.next } }));
    } catch (error) {
      setSuggestion({ error: message(error) });
    }
  }, []);

  const loadHistory = useCallback(() => {
    window.fluxon.builds.history().then(setHistory, () => undefined);
  }, []);

  // This window's project: the queue is every project's, and this tab shows its own jobs.
  const projectRoot = useRef<string | undefined>(undefined);

  useEffect(() => {
    void refreshCode();
    void refreshSuggestion();
    loadHistory();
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
      setJobs((current) => current.map((job) => (job.id === batch.jobId ? { ...job, log: appendLines(job.log, batch.lines, MaxLines, Date.now()) } : job))),
    );
    const offJob = window.fluxon.events.on('job.changed', (job: Job) => {
      if (!isOwnJob(job, projectRoot.current) || job.run?.kind === 'test') {
        return;
      }

      setJobs((current) =>
        current.some((existing) => existing.id === job.id)
          ? // Replaced rather than merged, keeping only the lines: main sends the whole job,
            // and a field it has dropped (a bundle uploaded since) must go here too.
            current.map((existing) => (existing.id === job.id ? { ...job, log: existing.log } : existing))
          : [...current, { ...job, log: emptyLog }],
      );

      // A new job with no lane chosen gets chosen; one started beside a lane being read doesn't pull the view away.
      setSelectedJob((current) => current ?? job.id);

      if (job.status !== 'running') {
        void refreshCode();
        loadHistory();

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
  }, [refreshCode, refreshSuggestion, loadHistory]);

  // Test runs are jobs too, but the Tests tab is theirs.
  const builds = jobs.filter((each) => each.run?.kind !== 'test');
  const job: (ViewJob & { readonly noLog?: boolean }) | null = past ?? builds.find((candidate) => candidate.id === selectedJob) ?? null;
  const anyRunning = builds.some((candidate) => candidate.status === 'running');

  // Every running lane shows its time, not only the one on screen.
  useEffect(() => {
    if (!anyRunning) {
      return;
    }

    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);

    return () => clearInterval(timer);
  }, [anyRunning]);

  const shown = useMemo(() => (job ? (problemsOnly ? onlyProblems(job.log) : job.log) : emptyLog), [job, problemsOnly]);

  // Why the console's build failed: what History kept with it, else read from its log now.
  const failed = job?.status === 'failed' ? job : null;
  const reason = useMemo<FailureReason | undefined>(
    () => (failed ? ((failed as HistoryBuild).summary?.reason ?? failureReason(failed.log.chunks.flatMap((chunk) => chunk.lines.map((line) => line.text)))) : undefined),
    [failed?.id, failed?.log.count], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const story = useMemo(
    () => (job && consoleView === 'summary' ? buildStory(job.log, job) : null),
    [job?.id, job?.log, job?.status, job?.endedAt, consoleView], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    if (follow && consoleView === 'log' && jumpTo === null) {
      bottom.current?.scrollIntoView({ block: 'end' });
    }
  }, [shown.count, follow, selectedJob, past?.id, consoleView, jumpTo]);

  // Show in log: the line's chunk and place in it, centred and lit for a moment.
  useEffect(() => {
    if (jumpTo === null || consoleView !== 'log') {
      return;
    }

    const chunk = linesBox.current?.querySelector(`.console-chunk[data-seq="${Math.floor(jumpTo / ChunkLines)}"]`);
    const line = chunk?.children[jumpTo % ChunkLines];

    if (line instanceof HTMLElement) {
      line.scrollIntoView({ block: 'center' });
      line.classList.add('jumped');
      const timer = setTimeout(() => line.classList.remove('jumped'), 2400);

      setJumpTo(null);

      return () => clearTimeout(timer);
    }

    setJumpTo(null);
  }, [jumpTo, consoleView]);

  const showLine = (index: number) => {
    setProblemsOnly(false);
    setFollow(false);
    setConsoleView('log');
    setJumpTo(index);
  };

  /** The running job an orb recipe would have to wait for, the same rule main enforces. */
  const blocker = (recipe: RecipeId) => builds.find((candidate) => candidate.status === 'running' && (isOrbRecipe(candidate.recipe) ? conflicts(candidate.recipe, recipe) : false));
  const macBusy = builds.some((candidate) => candidate.status === 'running' && (isOrbRecipe(candidate.recipe) ? Recipes[candidate.recipe].uses.includes('mac') : candidate.machine === 'mac'));

  // orb's recipes are Orbit's: offered only in a project that has orb.
  const { recipes: projectRecipes, error: projectError, orb } = useProjectRecipes();
  const yamlReady = projectRecipes !== null && projectRecipes.file !== null && projectRecipes.problems === 0;

  /*
   * A platform fluxon.yaml builds shows none of orb's rows (2026-11-30): its builds do what
   * orb's did, and both at once read as the same builds twice. orb's rows stay for a platform
   * the yaml doesn't build yet, and for a yaml with problems, so a broken file never leaves
   * nothing to run.
   */
  const yamlBuilds = (group: 'android' | 'ios') => yamlReady && (projectRecipes?.apps.some((app) => (group === 'android' ? app.android : app.ios)) ?? false);
  const orbGroups = orb === false ? [] : (['android', 'ios'] as const).filter((group) => !yamlBuilds(group));

  // Every row the left column offers, in its order: the first is chosen when nothing (or a gone row) is.
  const rows: Choice[] = useMemo(() => {
    const yaml: Choice[] = yamlReady
      ? (projectRecipes?.apps ?? []).flatMap((app): Choice[] => [
          ...(app.android ? Variants.map((variant): Choice => ({ kind: 'android', app: app.key, variant })) : []),
          ...(app.ios ? iosVariantsFor(app.framework).map((variant): Choice => ({ kind: 'ios', app: app.key, variant })) : []),
        ])
      : [];
    const own: Choice[] = yamlReady ? (projectRecipes?.recipes ?? []).map((recipe): Choice => ({ kind: 'recipe', name: recipe.name })) : [];
    const orbs: Choice[] = orbGroups.flatMap((group) => RecipeIds.filter((id) => Recipes[id].group === group && !Hidden.has(id)).map((id): Choice => ({ kind: 'orb', id })));

    return [...yaml, ...own, ...orbs];
  }, [projectRecipes, yamlReady, orbGroups.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = choice && rows.some((row) => keyOf(row) === keyOf(choice)) ? choice : (rows[0] ?? null);

  /** A row's newest build, running or not: a lane this session first, else History's. */
  const latestOf = (row: Choice): { readonly lane?: ViewJob; readonly kept?: HistoryBuild } | null => {
    const lane = [...builds].filter((each) => isOf(each, row)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    const kept = history.filter((each) => isOf(each, row)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

    if (lane && (!kept || lane.startedAt >= kept.startedAt)) {
      return { lane };
    }

    return kept ? { kept } : null;
  };

  /**
   * Puts a row's newest build in the console, so choosing TestFlight shows why its last one
   * failed: its lane when it has one, else its log from History, scrolled to the end.
   */
  const showLatest = (row: Choice) => {
    const latest = latestOf(row);
    const ticket = ++pastTicket.current;

    setFollow(true);

    if (latest?.lane) {
      setPast(null);
      setSelectedJob(latest.lane.id);

      return;
    }

    const kept = latest?.kept;

    // A row never built: the console says so, rather than keeping the last row's build.
    if (!kept) {
      setPast(null);
      setSelectedJob(null);

      return;
    }

    setPast({ ...kept, log: emptyLog });
    window.fluxon.builds.historyLog(kept.id).then(
      (lines) => ticket === pastTicket.current && setPast({ ...kept, log: lines ? appendLines(emptyLog, lines) : emptyLog, ...(lines ? {} : { noLog: true }) }),
      () => ticket === pastTicket.current && setPast({ ...kept, log: emptyLog, noLog: true }),
    );
  };

  // On opening, with no lane this session, the chosen row's last build is what the console shows.
  const shownOnce = useRef(false);

  useEffect(() => {
    if (shownOnce.current || history.length === 0 || builds.length > 0 || !current) {
      return;
    }

    shownOnce.current = true;
    showLatest(current);
  }, [history.length, builds.length, current === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (next: Choice) => {
    setChoice(next);
    setStartError(null);
    showLatest(next);

    try {
      localStorage.setItem(ChoiceKey, JSON.stringify(next));
    } catch {
      // Only a convenience: the row is still chosen.
    }
  };

  /** A row's status: building now, or when its newest build ended and how. */
  const statusOf = (row: Choice): { readonly text: string; readonly tone: string } | null => {
    if (builds.some((each) => each.status === 'running' && isOf(each, row))) {
      return { text: t('what.building'), tone: 'running' };
    }

    const known = new Set(history.map((each) => each.id));
    const last = [...builds.filter((each) => !known.has(each.id)), ...history]
      .filter((each) => each.status !== 'running' && each.status !== 'cancelled' && isOf(each, row))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

    if (!last?.endedAt) {
      return null;
    }

    return last.status === 'succeeded' ? { text: t('what.lastOk', { time: whenShort(last.endedAt) }), tone: 'ok' } : { text: t('what.lastFailed', { time: whenShort(last.endedAt) }), tone: 'bad' };
  };

  const optionsFor = (recipe: RecipeId) => options[recipe] ?? {};
  const setOption = (recipe: RecipeId, change: Partial<RecipeOptions>) => setOptions((now) => ({ ...now, [recipe]: { ...now[recipe], ...change } }));

  const started = (found: Job) => {
    pastTicket.current++;
    setPast(null);
    setSelectedJob(found.id);
    setFollow(true);
  };

  /**
   * Runs an orb recipe. One that signs on the Mac asks for the password first, in a dialog,
   * and comes back here with it; the password is passed on once and kept nowhere.
   */
  const startOrb = async (recipe: RecipeId, password?: string) => {
    const spec = Recipes[recipe];
    const picked = optionsFor(recipe);

    setStartError(null);

    if (spec.needsTag && !(picked.tag && isTag(picked.tag))) {
      setStartError(t('tagInvalid'));

      return;
    }

    // The release a prune deletes is the one the suggestion was made from, named beside the checkbox.
    const previous = recipe === 'androidRelease' && typeof suggestion === 'object' && 'repo' in suggestion ? suggestion.latest : undefined;

    try {
      started(await window.fluxon.builds.start(recipe, { ...picked, previous }, spec.needsKeychain ? password : undefined));
    } catch (error) {
      // Keylo doesn't have the Mac's password (or the identity check was declined): ask.
      if (spec.needsKeychain && !password && message(error).includes(PasswordNeeded)) {
        setAskingPassword(recipe);

        return;
      }

      setStartError(message(error));
    }
  };

  /** Runs one of fluxon.yaml's builds; starting reads the signing keys from Keylo, which can wait on Windows Hello. */
  const startRun = async (run: ProjectRun) => {
    if (starting) {
      return;
    }

    setStartError(null);
    setStarting(true);
    const timer = setTimeout(() => setSlow(true), 800);

    try {
      started(await window.fluxon.builds.startProject(run));
    } catch (caught) {
      if (run.kind === 'ios' && message(caught).includes(PasswordNeeded)) {
        setAskingRun(run);
      } else {
        setStartError(message(caught));
      }
    } finally {
      clearTimeout(timer);
      setStarting(false);
      setSlow(false);
    }
  };

  /** Upload again, from a bundle job that built its bundle and failed to send it. */
  const uploadAgain = async (from: ViewJob) => {
    setAgainError(null);

    try {
      started(await window.fluxon.builds.uploadAgain(from.id));
    } catch (error) {
      setAgainError({ jobId: from.id, text: message(error) });
    }
  };

  /** The strip's Pull and refresh: fetch and fast-forward both machines, then read them again. */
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

      setPulls((now) => now?.map((other) => (other.machine === next.machine ? next : other)) ?? [next]);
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

      setCode((now) => now?.map((state) => (state.machine === 'mac' ? mac : state)) ?? null);
    } catch (error) {
      setCodeError(message(error));
    } finally {
      setCodeBusy(null);
    }
  };

  const copyText = async (text: string, what: 'log' | 'command' | 'reason') => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(null), 1500);
  };

  /** A closed lane hands the view to its neighbour, the way a browser tab does. */
  const close = (id: string) => {
    const at = builds.findIndex((candidate) => candidate.id === id);
    const rest = builds.filter((candidate) => candidate.id !== id);

    setJobs((now) => now.filter((candidate) => candidate.id !== id));
    setSelectedJob((now) => (now === id ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : now));
    void window.fluxon.builds.dismiss(id);
  };

  const local = code?.find((state) => state.machine === 'local');
  const mac = code?.find((state) => state.machine === 'mac');
  const differs = Boolean(local?.commit && mac?.commit && (local.commit !== mac.commit || local.branch !== mac.branch));

  // The version to raise from: the higher of the two checkouts', so neither is offered a step back.
  const version = [local?.version, mac?.version]
    .filter((found): found is string => found !== undefined && isAppVersion(found))
    .sort(compareAppVersions)
    .at(-1);

  const hourAgo = Date.now() - 3600 * 1000;
  const finishedThisHour = new Set([...builds, ...history].filter((each) => each.status !== 'running' && each.endedAt && Date.parse(each.endedAt) >= hourAgo).map((each) => each.id)).size;
  const building = builds.filter((each) => each.status === 'running').length;

  // Lanes: running first, then the newest finished.
  const lanes = [...builds].sort((a, b) => (a.status === 'running') !== (b.status === 'running') ? (a.status === 'running' ? -1 : 1) : b.startedAt.localeCompare(a.startedAt));

  const strip = (
    <div className="builds-strip">
      <span className="builds-label">{t('strip.code')}</span>
      {code?.map((state) => {
        const isMac = state.machine === 'mac';
        const parts = state.reachable
          ? [
              common(`machines.${state.machine}`),
              state.branch ?? '?',
              shortCommit(state.commit),
              ...(isMac ? [] : state.version ? [state.version] : []),
              ...(isMac && state.version && state.version !== local?.version ? [state.version] : []),
            ]
          : [common(`machines.${state.machine}`), t('strip.unreachable')];

        const inner = (
          <>
            <span className={`dot ${state.reachable ? 'ok' : 'bad'}`} aria-hidden="true" />
            {parts.map((part, index) => (
              <span key={index} className={index === 2 ? 'mono' : undefined}>
                {index > 0 ? '\u00a0· ' : ''}
                {part}
              </span>
            ))}
            {isMac && state.reachable ? <span className={differs ? 'warn-text' : undefined}> · {differs ? t('strip.differs') : t('strip.same')}</span> : null}
            {state.reachable && (state.dirty ?? 0) > 0 ? <span className="warn-text small"> · {t('strip.uncommitted', { count: state.dirty ?? 0 })}</span> : null}
            {!isMac && state.unpushed === null ? <span className="muted small"> · {t('code.noUpstream')}</span> : null}
            {!isMac && (state.unpushed ?? 0) > 0 ? <span className="muted small"> · {t('code.unpushed', { count: state.unpushed ?? 0 })}</span> : null}
          </>
        );

        // This PC's chip is its branch, so it opens the branch menu; the Mac follows this PC's
        // branch and is moved by Put the Mac on this branch.
        if (!isMac && state.reachable) {
          return (
            <BranchMenu key={state.machine} branch={state.branch ?? '?'} disabled={codeBusy !== null} onSaid={setBranchNote}>
              {inner}
            </BranchMenu>
          );
        }

        return (
          <span key={state.machine} className={isMac && differs ? 'builds-code-chip differs' : 'builds-code-chip'} data-tip={state.reachable ? state.subject : state.error} data-tip-hint={isMac && differs ? t('strip.differsHint') : undefined}>
            {inner}
          </span>
        );
      })}
      {differs ? (
        <>
          <IconButton tone="primary" label={codeBusy === 'match' ? t('code.matching') : t('code.match')} hint={t('code.matchHint')} disabled={codeBusy !== null || macBusy} onClick={() => void matchMac()} path={Glyphs.branch} />
          <IconButton label={t('code.sync')} hint={t('code.syncHint')} disabled={blocker('syncMac') !== undefined} onClick={() => void startOrb('syncMac')} path={Glyphs.upload} />
        </>
      ) : null}
      <IconButton label={codeBusy === 'pull' ? t('code.pulling') : t('code.refresh')} hint={t('code.refreshHint')} disabled={codeBusy !== null} spinning={codeBusy === 'pull'} onClick={() => void pullCode()} path={Glyphs.download} />
      {version ? (
        <IconButton
          label={t('version.raise')}
          hint={anyRunning ? t('version.busyHint', { command: builds.find((candidate) => candidate.status === 'running')?.command ?? '' }) : t('version.raiseHint')}
          disabled={codeBusy !== null || anyRunning}
          onClick={() => setRaisingVersion(true)}
          path={Glyphs.version}
        />
      ) : null}
      {codeError ? <span className="problem small">{common('error', { error: codeError })}</span> : null}
      {branchNote ? (
        <span className="builds-branch-note small" role="status">
          {branchNote}
          <IconButton label={t('pull.dismiss')} path={Glyphs.close} onClick={() => setBranchNote(null)} />
        </span>
      ) : null}
      <span className="spacer" />
      {page === 'build' ? (
        <IconButton showLabel label={t('strip.history')} hint={t('strip.historyHint')} path={Glyphs.lines} onClick={() => setPage('history')} />
      ) : null}
    </div>
  );

  const pullNotes = pulls ? (
    <div className="builds-pulls">
      {pulls.map((report) => (
        <span key={report.machine} className={`pull-note ${pullTone(report)}`}>
          {pullWords(report)}
          {report.outcome === 'blocked' && !report.detail && (report.blockers?.length ?? 0) > 0 ? (
            <IconButton tone="danger" showLabel label={t('pull.discard')} hint={t('pull.discardHint')} disabled={codeBusy !== null} onClick={() => void discardAndPull(report)} path={Glyphs.erase} />
          ) : null}
        </span>
      ))}
      <IconButton label={t('pull.dismiss')} path={Glyphs.close} onClick={() => setPulls(null)} />
    </div>
  ) : null;

  return (
    <div className="builds">
      {/* History and outputs is a page of its own, as board 9 draws it: no code strip above it. */}
      {page === 'build' ? strip : null}
      {page === 'build' ? pullNotes : null}

      {page === 'history' ? (
        <HistoryPage
          jobs={builds}
          onBack={() => setPage('build')}
          onStarted={(found) => {
            started(found);
            setPage('build');
          }}
        />
      ) : (
        <div className="builds-cols">
          <aside className="builds-what" aria-label={t('what.label')}>
            {projectError ? <p className="problem small">{projectError}</p> : null}
            {projectRecipes && (!projectRecipes.file || projectRecipes.problems > 0) ? (
              <p className="muted small builds-what-note">{projectRecipes.file ? t('yaml.problems', { count: projectRecipes.problems }) : t('yaml.none')}</p>
            ) : null}

            {yamlReady
              ? projectRecipes?.apps.map((app) => (
                  <div key={app.key} className="builds-app">
                    <div className="builds-app-head">
                      <span className="strong">{app.key}</span>
                      <span className="muted small">{frameworkName(app.framework)}</span>
                    </div>
                    {app.android ? (
                      <>
                        <div className="builds-label builds-sub">{t('what.platforms.android')}</div>
                        {Variants.map((variant) => (
                          <Row key={variant} row={{ kind: 'android', app: app.key, variant }} platform="android" label={t(`yaml.variants.${variant}.label`)} current={current} status={statusOf} onChoose={choose} />
                        ))}
                      </>
                    ) : null}
                    {app.ios ? (
                      <>
                        <div className="builds-label builds-sub">{t('what.platforms.ios')}</div>
                        {iosVariantsFor(app.framework).map((variant) => (
                          <Row key={variant} row={{ kind: 'ios', app: app.key, variant }} platform="ios" label={t(`yaml.iosVariants.${variant}.label`)} current={current} status={statusOf} onChoose={choose} />
                        ))}
                      </>
                    ) : null}
                  </div>
                ))
              : null}

            {yamlReady && (projectRecipes?.recipes.length ?? 0) > 0 ? (
              <div className="builds-app">
                <div className="builds-label builds-sub">{t('what.recipes')}</div>
                {projectRecipes?.recipes.map((recipe) => (
                  <Row key={recipe.name} row={{ kind: 'recipe', name: recipe.name }} platform={recipe.platform} label={recipe.name} current={current} status={statusOf} onChoose={choose} />
                ))}
              </div>
            ) : null}

            {orbGroups.length > 0 ? (
              <div className="builds-app">
                <div className="builds-app-head">
                  <span className="strong">{t('what.orb')}</span>
                  <span className="muted small">{t('yaml.orbNote')}</span>
                </div>
                {orbGroups.map((group) => (
                  <div key={group}>
                    <div className="builds-label builds-sub">{t(`what.platforms.${group}`)}</div>
                    {RecipeIds.filter((id) => Recipes[id].group === group && !Hidden.has(id)).map((id) => (
                      <Row key={id} row={{ kind: 'orb', id }} platform={group} label={t(`recipes.${id}.label`)} current={current} status={statusOf} onChoose={choose} />
                    ))}
                  </div>
                ))}
              </div>
            ) : null}

            <p className="muted small builds-what-note">{t('what.note')}</p>
          </aside>

          <main className="builds-running">
            <div className="builds-running-head">
              {/* "Running" only while something is: with nothing building, the console may be showing History. */}
              <h1>{building > 0 ? t('running.title') : t('running.idleTitle')}</h1>
              <span className="muted small">
                {building > 0
                  ? t('running.count', { building, finished: finishedThisHour })
                  : finishedThisHour > 0
                    ? t('running.idleFinished', { finished: finishedThisHour })
                    : t('running.idle')}
              </span>
            </div>
            {lanes.length === 0 ? <p className="muted small">{t('running.none')}</p> : null}
            {/* One panel: the jobs are its tabs, and the chosen one opens into its console. */}
            <div className="builds-run-panel">
            {lanes.length > 0 ? (
              <div className="builds-lanes" role="listbox" aria-label={t('running.lanes')}>
                {lanes.map((lane) => (
                  <Lane
                    key={lane.id}
                    lane={lane}
                    selected={!past && lane.id === selectedJob}
                    onSelect={() => {
                      pastTicket.current++;
                      setPast(null);
                      setSelectedJob(lane.id);
                    }}
                    onClose={() => close(lane.id)}
                  />
                ))}
              </div>
            ) : null}

            <section className="builds-console" aria-label={job ? jobTitle(job) : t('console.empty')}>
              <div className="builds-console-head">
                {job ? (
                  <>
                    {/* The chosen tab already names it; a build from History has no tab. */}
                    {past || !lanes.some((lane) => lane.id === job.id) ? <strong>{jobTitle(job)}</strong> : null}
                    {past ? <span className="builds-from-history small">{t('console.fromHistory', { when: when(job.startedAt) })}</span> : null}
                    <span className="muted small">{whereOf(job)}</span>
                    <span className={`job-status ${job.status}`}>{t(`console.status.${job.status}`, { elapsed: clock(job.startedAt, job.endedAt), code: job.exitCode ?? '?' })}</span>
                    {job.status === 'failed' && job.bundle && !past ? <AgainButton bundle={job.bundle} waitingFor={blocker(uploadRecipeFor(job.bundle.form))} onClick={() => void uploadAgain(job)} /> : null}
                    {againError?.jobId === job.id ? <span className="problem small">{againError.text}</span> : null}
                  </>
                ) : null}
                <span className="spacer" />
                {consoleView === 'log' ? (
                  <>
                    <label className="toggle small">
                      <input type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />
                      {t('console.problems')}
                    </label>
                    <label className="toggle small">
                      <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
                      {t('console.follow')}
                    </label>
                  </>
                ) : null}
                <div className="builds-view-switch" role="group" aria-label={t('console.view')}>
                  {(['summary', 'log'] as const).map((view) => (
                    <button key={view} type="button" aria-pressed={consoleView === view} className={consoleView === view ? 'active' : ''} onClick={() => setConsoleView(view)}>
                      {t(`console.views.${view}`)}
                    </button>
                  ))}
                </div>
                <IconButton
                  label={copied === 'log' ? t('console.copied') : t('console.copy')}
                  disabled={!job}
                  onClick={() => void copyText(shown.chunks.flatMap((chunk) => chunk.lines.map((line) => line.text)).join('\n'), 'log')}
                  path={copied === 'log' ? Glyphs.copied : Glyphs.copy}
                  pressed={copied === 'log'}
                />
                {job?.status === 'running' ? <IconButton tone="danger" label={t('console.cancel')} path={Glyphs.stop} onClick={() => void window.fluxon.builds.cancel(job.id)} /> : null}
              </div>
              <div
                ref={linesBox}
                className={consoleView === 'summary' && job ? 'console-lines summary-host' : 'console-lines'}
                onWheel={(event) => {
                  // Scrolling up to read is a request to stop following, as in a terminal.
                  if (event.deltaY < 0) {
                    setFollow(false);
                  }
                }}
              >
                {!job ? <p className="muted">{current && builds.length + history.length > 0 ? t('console.noneFor', { title: titleOf(current) }) : t('console.empty')}</p> : null}
                {job?.noLog ? <p className="muted">{t('page.noLog', { count: LogsKept })}</p> : null}
                {story && job && !job.noLog ? (
                  <BuildSummary
                    story={story}
                    now={Date.now()}
                    lead={failed && reason ? <WhyItFailed reason={reason} copied={copied === 'reason'} onCopy={(text) => void copyText(text, 'reason')} onShowLog={() => setConsoleView('log')} /> : undefined}
                    onShowLine={showLine}
                  />
                ) : (
                  <>
                    {job && problemsOnly && shown.count === 0 ? <p className="muted">{t('console.noProblems')}</p> : null}
                    {shown.chunks.map((chunk) => (
                      <ConsoleChunkView key={chunk.seq} chunk={chunk} />
                    ))}
                  </>
                )}
                <div ref={bottom} />
              </div>
              {job ? (
                <div className="console-foot muted small">
                  <code className="console-command">{common(`machines.${job.machine}`)} · {job.command}</code>
                  <span className="spacer" />
                  {t('console.lines', { count: job.log.count })}
                </div>
              ) : null}
            </section>
            </div>
          </main>

          <aside className="builds-options" aria-label={current ? titleOf(current) : t('chosen.none')}>
            {current ? (
              <Options
                choice={current}
                recipes={projectRecipes}
                builds={builds}
                history={history}
                version={local?.version}
                orbOptions={optionsFor}
                setOrbOption={setOption}
                suggestion={suggestion}
                chosen={chosen}
                setChosen={setChosen}
                buildOn={buildOn}
                setBuildOn={setBuildOn}
                blocker={blocker}
                starting={starting}
                copied={copied === 'command'}
                onCopy={(text) => void copyText(text, 'command')}
                onRunOrb={(id) => void startOrb(id)}
                onRun={(run) => void startRun(run)}
              />
            ) : (
              <p className="muted small">{t('chosen.none')}</p>
            )}
            {startError ? <p className="problem small">{startError}</p> : null}
            {starting && slow ? (
              <p className="muted small" role="status">
                {t('startingKeylo')}
              </p>
            ) : null}
          </aside>
        </div>
      )}

      {askingPassword ? (
        <PasswordDialog
          title={t('passwordTitle', { recipe: t(`recipes.${askingPassword}.label`) })}
          onCancel={() => setAskingPassword(null)}
          onSubmit={(password) => {
            const recipe = askingPassword;

            setAskingPassword(null);
            void startOrb(recipe, password);
          }}
        />
      ) : null}
      {askingRun ? (
        <PasswordDialog
          title={t('passwordTitle', { recipe: projectJobTitle(askingRun) })}
          onCancel={() => setAskingRun(null)}
          onSubmit={(password) => {
            const run = askingRun;

            setAskingRun(null);
            window.fluxon.builds.startProject(run, password).then(started, (error: unknown) => setStartError(message(error)));
          }}
        />
      ) : null}
      {raisingVersion && version ? (
        <VersionDialog
          current={version}
          onClose={(changed) => {
            setRaisingVersion(false);

            if (changed) {
              void refreshCode();
            }
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Why a build failed, in place of its log (2026-12-11): the step it stopped at, the line that
 * says why, and what follows it, read by failure.ts. The full log is one button away.
 */
function WhyItFailed({ reason, copied, onCopy, onShowLog }: { readonly reason: FailureReason; readonly copied: boolean; readonly onCopy: (text: string) => void; readonly onShowLog: () => void }) {
  const text = [reason.headline, ...reason.details].join('\n');

  return (
    <div className="builds-why" role="region" aria-label={t('console.why.title')}>
      <div className="builds-why-head">
        <strong>{t('console.why.title')}</strong>
        {reason.step ? <span className="builds-why-step small">{t('console.why.step', { step: reason.step })}</span> : null}
      </div>
      {reason.guess ? <p className="muted small">{t('console.why.guess')}</p> : null}
      <p className={reason.guess ? 'builds-why-line mono' : 'builds-why-line mono bad'}>{reason.headline}</p>
      {reason.details.length > 0 ? <pre className="builds-why-details mono">{reason.details.join('\n')}</pre> : null}
      <div className="builds-why-actions">
        <IconButton showLabel label={t('console.why.showLog')} path={Glyphs.lines} onClick={onShowLog} />
        <IconButton showLabel label={copied ? t('console.copied') : t('console.why.copy')} path={copied ? Glyphs.copied : Glyphs.copy} pressed={copied} onClick={() => onCopy(text)} />
      </div>
    </div>
  );
}

/** A framework as people name it: Expo, React Native, Flutter; one Fluxon doesn't know is shown as written. */
const Frameworks = ['expo', 'react-native', 'flutter', 'android', 'ios'] as const;
const frameworkName = (framework: string): string =>
  (Frameworks as readonly string[]).includes(framework) ? t(`what.frameworks.${framework as (typeof Frameworks)[number]}`) : framework;

/** A row's name, as its options panel titles it: `phone · App Bundle`, a recipe's name, orb's label. */
function titleOf(choice: Choice): string {
  switch (choice.kind) {
    case 'android':
      return t('yaml.jobAndroid', { app: choice.app, variant: t(`yaml.variants.${choice.variant}.label`) });
    case 'ios':
      return t('yaml.jobIos', { app: choice.app, variant: t(`yaml.iosVariants.${choice.variant}.label`) });
    case 'recipe':
      return choice.name;
    case 'orb':
      return t(`recipes.${choice.id}.label`);
  }
}

/** Where a job runs and the step it's on: `This PC · step 3 · gradle`. */
function whereOf(job: ViewJob): string {
  const machine = common(`machines.${job.machine}`);
  const step = stepOf(job.log);

  return step.last ? t('running.where', { machine, step: t('running.step', { count: step.count, step: step.last }) }) : machine;
}

/**
 * Each row's picture, by what the build is for, the same on both platforms: a bug for a debug
 * build, a box for a release kept here, an upload for one going to a store, a watch for a watch's.
 */
const VariantGlyphs: Record<Variant, string> = { debug: Glyphs.bug, release: Glyphs.box, bundle: Glyphs.upload };
const IosVariantGlyphs: Record<IosRunVariant, string> = { simulator: Glyphs.bug, 'simulator-release': Glyphs.box, testflight: Glyphs.upload };
const OrbGlyphs: Record<RecipeId, string> = {
  androidPhone: Glyphs.box,
  androidWatch: Glyphs.watch,
  androidBoth: Glyphs.box,
  androidDebug: Glyphs.bug,
  androidBundle: Glyphs.upload,
  androidWearBundle: Glyphs.upload,
  androidUploadAgain: Glyphs.upload,
  androidWearUploadAgain: Glyphs.upload,
  androidRelease: Glyphs.version,
  syncMac: Glyphs.swap,
  iosPrebuild: Glyphs.code,
  iosPods: Glyphs.apps,
  iosSimulator: Glyphs.bug,
  iosSimulatorRelease: Glyphs.box,
  iosWatch: Glyphs.watch,
  iosRelease: Glyphs.upload,
};

function glyphOf(row: Choice): string {
  switch (row.kind) {
    case 'android':
      return VariantGlyphs[row.variant];
    case 'ios':
      return IosVariantGlyphs[row.variant];
    case 'recipe':
      return Glyphs.terminal;
    case 'orb':
      return OrbGlyphs[row.id];
  }
}

/** One row of the left column: its glyph in its platform's colour, its name, and how it stands. */
function Row({
  row,
  platform,
  label,
  current,
  status,
  onChoose,
}: {
  readonly row: Choice;
  readonly platform: 'android' | 'ios';
  readonly label: string;
  readonly current: Choice | null;
  readonly status: (row: Choice) => { readonly text: string; readonly tone: string } | null;
  readonly onChoose: (row: Choice) => void;
}) {
  const selected = current !== null && keyOf(current) === keyOf(row);
  const said = status(row);

  return (
    <button type="button" className={selected ? 'builds-row selected' : 'builds-row'} aria-current={selected ? 'true' : undefined} onClick={() => onChoose(row)}>
      <svg className={`builds-row-glyph ${platform}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={glyphOf(row)} />
      </svg>
      <span className="builds-row-name">{label}</span>
      {said ? <span className={`builds-row-status ${said.tone}`}>{said.text}</span> : null}
    </button>
  );
}

/** A job as a lane: its state, name and time, where and which step, a bar, and its newest line. */
function Lane({ lane, selected, onSelect, onClose }: { readonly lane: ViewJob; readonly selected: boolean; readonly onSelect: () => void; readonly onClose: () => void }) {
  const line = lastLine(lane.log);

  return (
    <div
      role="option"
      tabIndex={0}
      aria-selected={selected}
      className={`builds-lane ${lane.status}${selected ? ' selected' : ''}`}
      onClick={onSelect}
      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && onSelect()}
    >
      <span className="builds-lane-top">
        <span className={`tab-dot ${lane.status}`} aria-label={t(`console.state.${lane.status}`)} />
        <span className="strong builds-lane-name">{jobTitle(lane)}</span>
        <span className="muted small builds-lane-time">{clock(lane.startedAt, lane.endedAt)}</span>
        {lane.status !== 'running' ? (
          <button
            type="button"
            className="tab-close"
            aria-label={t('running.close')}
            data-tip={t('running.close')}
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
          >
            ×
          </button>
        ) : null}
      </span>
      <span className="muted small builds-lane-where">{lane.status === 'running' ? whereOf(lane) : `${common(`machines.${lane.machine}`)} · ${t(`console.state.${lane.status}`)} · ${lane.endedAt ? hhmm(lane.endedAt) : ''}`}</span>
      {/* Along the tab's top edge; the newest line only on the tabs not showing their console. */}
      <span className={`builds-bar ${lane.status}`} aria-hidden="true">
        <span />
      </span>
      {selected ? null : <span className="mono small builds-lane-line">{line}</span>}
    </div>
  );
}

/**
 * The chosen row's options and its Build button (board 8's right column): what it makes, where
 * an Android build runs, the steps it takes, the key it signs with and the version it builds,
 * whether it's building now, and the same build as a command to copy.
 */
function Options({
  choice,
  recipes,
  builds,
  history,
  version,
  orbOptions,
  setOrbOption,
  suggestion,
  chosen,
  setChosen,
  buildOn,
  setBuildOn,
  blocker,
  starting,
  copied,
  onCopy,
  onRunOrb,
  onRun,
}: {
  readonly choice: Choice;
  readonly recipes: ReturnType<typeof useProjectRecipes>['recipes'];
  readonly builds: readonly ViewJob[];
  readonly history: readonly HistoryBuild[];
  readonly version: string | undefined;
  readonly orbOptions: (recipe: RecipeId) => RecipeOptions;
  readonly setOrbOption: (recipe: RecipeId, change: Partial<RecipeOptions>) => void;
  readonly suggestion: TagSuggestion | 'loading' | { error: string };
  readonly chosen: Record<string, AndroidRunOptions & IosRunOptions>;
  readonly setChosen: (change: (now: Record<string, AndroidRunOptions & IosRunOptions>) => Record<string, AndroidRunOptions & IosRunOptions>) => void;
  readonly buildOn: Record<string, BuildOn>;
  readonly setBuildOn: (change: (now: Record<string, BuildOn>) => Record<string, BuildOn>) => void;
  readonly blocker: (recipe: RecipeId) => Job | undefined;
  readonly starting: boolean;
  readonly copied: boolean;
  readonly onCopy: (text: string) => void;
  readonly onRunOrb: (id: RecipeId) => void;
  readonly onRun: (run: ProjectRun) => void;
}) {
  const key = keyOf(choice);
  const title = titleOf(choice);
  const running = builds.find((each) => each.status === 'running' && isOf(each, choice));

  // The number the newest build of this row set or kept, from what its log said.
  const lastNumber = history.find((each) => isOf(each, choice) && each.summary?.number)?.summary?.number;

  let hint = '';
  let body: ReactNode = null;
  let info: ReactNode = null;
  let line = '';
  let run: ProjectRun | undefined;
  let waitingFor: Job | undefined;
  let copyLabel = t('chosen.copy');

  if (choice.kind === 'android') {
    const app = recipes?.apps.find((each) => each.key === choice.app);
    const android = app?.android as AndroidApp | undefined;

    if (app && android) {
      const offered = variantOptions(choice.variant, app.framework);
      const options = chosen[key] ?? variantDefaults(choice.variant, app.framework, android.track, android.storeNumbers);
      const on: BuildOn = recipes?.mac ? (buildOn[app.key] ?? rememberedBuildOn(recipes.file ?? '', app.key)) : 'local';
      const place = (next: BuildOn) => {
        rememberBuildOn(recipes?.file ?? '', app.key, next);
        setBuildOn((now) => ({ ...now, [app.key]: next }));
      };

      hint = t(`yaml.variants.${choice.variant}.hint`);
      run = { kind: 'android', app: app.key, variant: choice.variant, ...(offered.length > 0 ? { options } : {}), ...(on === 'local' ? {} : { on }) };
      line = androidLine(app.key, choice.variant, offered.length > 0 ? options : {}, on);
      body = (
        <>
          {recipes?.mac ? (
            <div className="builds-field">
              <span className="builds-label">{t('chosen.buildOn')}</span>
              <div className="builds-seg wide" role="radiogroup" aria-label={t('chosen.buildOn')}>
                {(['auto', 'local', 'mac'] as const).map((where) => (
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
              <span className="muted small">{t('chosen.buildOnNote')}</span>
            </div>
          ) : null}
          {offered.length > 0 ? (
            <fieldset className="builds-steps">
              <legend className="builds-label">{t('chosen.steps')}</legend>
              {offered.map((option) => (
                <AndroidOption key={option} option={option} android={android} checked={options[option] === true} onChange={(value) => setChosen((now) => ({ ...now, [key]: { ...options, [option]: value } }))} />
              ))}
            </fieldset>
          ) : null}
        </>
      );
      info = (
        <>
          <span>{android.signer === 'keylo' ? t('yaml.signer.keylo', { key: android.key ?? '' }) : t(`yaml.signer.${android.signer}`)}</span>
          {version || lastNumber ? (
            <span>{[version ? t('chosen.version', { version }) : '', lastNumber ? t('chosen.lastCode', { number: lastNumber }) : ''].filter(Boolean).join(' · ')}</span>
          ) : null}
        </>
      );
    }
  } else if (choice.kind === 'ios') {
    const app = recipes?.apps.find((each) => each.key === choice.app);
    const ios = app?.ios as IosApp | undefined;

    if (app && ios) {
      const offered = iosVariantOptions(choice.variant, app.framework);
      const options = chosen[key] ?? iosVariantDefaults(choice.variant, app.framework, ios.key !== 'none');

      hint = t(`yaml.iosVariants.${choice.variant}.hint`);
      run = { kind: 'ios', app: app.key, variant: choice.variant, ...(offered.length > 0 ? { options } : {}) };
      line = iosLine(app.key, choice.variant, offered.length > 0 ? options : {});
      body =
        offered.length > 0 ? (
          <fieldset className="builds-steps">
            <legend className="builds-label">{t('chosen.steps')}</legend>
            {offered.map((option) => (
              <IosOption key={option} option={option} ios={ios} checked={options[option] === true} onChange={(value) => setChosen((now) => ({ ...now, [key]: { ...options, [option]: value } }))} />
            ))}
          </fieldset>
        ) : null;
      info = (
        <>
          <span>{t('chosen.onMac')}</span>
          {choice.variant === 'testflight' ? <span>{ios.key === 'keylo' ? t('yaml.appStore.keylo', { key: ios.keyName ?? '' }) : t(`yaml.appStore.${ios.key === 'parts' ? 'parts' : 'none'}`)}</span> : null}
          {version || lastNumber ? (
            <span>{[version ? t('chosen.version', { version }) : '', lastNumber ? t('chosen.lastBuild', { number: lastNumber }) : ''].filter(Boolean).join(' · ')}</span>
          ) : null}
        </>
      );
    }
  } else if (choice.kind === 'recipe') {
    const recipe = recipes?.recipes.find((each) => each.name === choice.name);

    if (recipe) {
      run = { kind: 'recipe', name: recipe.name };
      hint = t('chosen.recipe', { run: recipe.run });
      line = recipe.run;
      copyLabel = t('chosen.copyOther');
      info = <span>{recipe.platform === 'ios' ? t('yaml.onMac') : t('yaml.onThisPc')}</span>;
    }
  } else {
    const spec = Recipes[choice.id];
    const picked = orbOptions(choice.id);
    const latest = typeof suggestion === 'object' && 'repo' in suggestion ? suggestion.latest : undefined;

    hint = t(`recipes.${choice.id}.hint`);
    waitingFor = blocker(choice.id);
    copyLabel = t('chosen.copyOther');

    try {
      line = `orb ${orbArgs(choice.id, picked).join(' ')}`;
    } catch {
      line = `orb ${orbArgs(choice.id === 'androidRelease' ? 'androidBoth' : choice.id).join(' ')} …`;
    }

    body = (
      <>
        {spec.needsTag ? (
          <label className="stack">
            <span className="builds-label">{t('tag')}</span>
            <input className="field mono" placeholder={t('tagPlaceholder')} value={picked.tag ?? ''} onChange={(event) => setOrbOption(choice.id, { tag: event.target.value.trim() })} />
            <ReleaseNote suggestion={suggestion} tag={picked.tag} onUse={(tag) => setOrbOption(choice.id, { tag })} />
          </label>
        ) : null}
        {spec.options.length > 0 ? (
          <fieldset className="builds-steps">
            <legend className="builds-label">{t('chosen.steps')}</legend>
            {spec.options.map((option: OptionId) =>
              option === 'pruneOld' && !latest ? (
                <p key={option} className="muted small">
                  {t('release.pruneNothing')}
                </p>
              ) : (
                <StepOption key={option} checked={picked[option] === true} label={option === 'pruneOld' && latest ? t('release.pruneNamed', { tag: latest }) : t(`options.${option}`)} onChange={(value) => setOrbOption(choice.id, { [option]: value })} />
              ),
            )}
          </fieldset>
        ) : null}
      </>
    );
  }

  const busy = running !== undefined || waitingFor !== undefined || (run !== undefined && builds.some((each) => holds(each, run as ProjectRun)));

  return (
    <div className="builds-options-body">
      <div>
        <h2>{title}</h2>
        {hint ? <p className="muted small">{hint}</p> : null}
      </div>
      {body}
      {info ? <div className="builds-info small">{info}</div> : null}
      <div className="builds-options-foot">
        {running ? <span className="muted small">{t('chosen.building', { time: hhmm(running.startedAt) })}</span> : null}
        {!running && waitingFor ? <span className="muted small">{t('chosen.waiting', { command: waitingFor.command })}</span> : null}
        <IconButton
          showLabel
          tone="primary"
          label={starting ? t('starting') : t('chosen.build', { recipe: title })}
          hint={line}
          path={Glyphs.run}
          disabled={busy || starting || (choice.kind !== 'orb' && run === undefined)}
          spinning={starting}
          onClick={() => (choice.kind === 'orb' ? onRunOrb(choice.id) : run && onRun(run))}
        />
        {line ? <IconButton showLabel label={copied ? t('chosen.copied') : copyLabel} hint={line} path={copied ? Glyphs.copied : Glyphs.copy} pressed={copied} onClick={() => onCopy(line)} /> : null}
      </div>
    </div>
  );
}

/**
 * Upload again, on a Play bundle job whose bundle was built and whose upload failed
 * (2026-10-13: `Play refused: fetch failed`, twice). It sends that file as it is, as a
 * new job, and pushes the version code afterwards when the failed job had been asked to.
 * Waits, like Build, while something holds the same checkout.
 */
function AgainButton({ bundle, waitingFor, onClick }: { readonly bundle: BuiltBundle; readonly waitingFor?: Job; readonly onClick: () => void }) {
  const hint = waitingFor ? t('busyHint', { command: waitingFor.command }) : t(bundle.pushBuildNumber ? 'again.hintPush' : 'again.hint', { file: bundle.file });

  return <IconButton showLabel tone="primary" label={t('again.button')} hint={hint} path={Glyphs.upload} disabled={waitingFor !== undefined} onClick={onClick} />;
}

/** Where the suggested tag came from, and a way back to it after editing. */
function ReleaseNote({ suggestion, tag, onUse }: { suggestion: TagSuggestion | 'loading' | { error: string }; tag?: string; onUse: (tag: string) => void }) {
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
      {suggestion.next && tag !== suggestion.next ? (
        <button className="link" onClick={() => onUse(suggestion.next ?? '')}>
          {t('release.use', { tag: suggestion.next })}
        </button>
      ) : null}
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

      return (report.conflicts?.length ?? 0) > 0 ? t('pull.divergedConflicts', { machine, branch, ahead, behind, files: files(report.conflicts) }) : t('pull.divergedClean', { machine, branch, ahead, behind });
    case 'blocked':
      return report.detail ? t('pull.changed', { machine }) : t('pull.blocked', { machine, commits: commits(behind), files: files(report.blockers) });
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
