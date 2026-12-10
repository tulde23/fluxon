/**
 * The builds module in the main process. A recipe id and its options are all the
 * window can send; `orbArgs` turns them into the one `orb` command they name, and
 * refuses what does not fit. The password for signing passes through, once, to the
 * ssh session's stdin, and is never stored, logged or echoed.
 */
import { dialog, shell } from 'electron';

import buildsText from '../../../locales/en-US/builds.json';
import { createT } from '../../shared/i18n.ts';
import { publish } from '../../engine/events.ts';
import type { MainModule } from '../../shared/module.ts';
import projectText from '../../../locales/en-US/project.json';
import { AndroidRunOptionIds, type BuildOn, BuildOnIds, BuildsChannels as C, BuildsEvents, IosRunOptionIds, type Job, PasswordNeeded, type ProjectRun } from './api.ts';
import { problemValues } from '../../project/androidBuild.ts';
import { keychainFromKeylo } from './keychain.ts';
import { RecipeIds, type RecipeId, type RecipeOptions, Recipes } from './recipes.ts';
import {
  allCode,
  artifacts,
  cancelJob,
  dismissJob,
  gradleDaemons,
  listJobs,
  matchMac,
  pullBoth,
  discardAndPullOn,
  setVersion,
  startJob,
  stopGradleDaemonsById,
  suggestTag,
  uploadAgain,
  planProjectJob,
  projectRecipes,
  startPlannedJob,
  placementNote,
  testsFolderOf,
  testAppOf,
} from './service.ts';
import { readFile } from 'node:fs/promises';

import { deviceFolder, inRun, readRunReport, saveScreenshots, SerialPattern } from '../../project/maestro.ts';
import { isAbsolute, join, relative, sep } from 'node:path';
import { repoRoot } from '../../engine/repo.ts';
import { ownerOf } from '../../main/owner.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';

const t = createT(buildsText);
const words = createT(projectText);

/** What the window may ask to run from fluxon.yaml: checked here, as every value from it is. */
function projectRun(raw: unknown): ProjectRun {
  const value = raw as Partial<Record<string, unknown>> | null;
  const name = (field: unknown) => typeof field === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(field);

  if (value?.kind === 'android' && name(value.app) && (value.variant === 'debug' || value.variant === 'release' || value.variant === 'bundle')) {
    // Only the known options, as booleans: anything else is dropped, never passed on.
    const raw = (value.options ?? {}) as Record<string, unknown>;
    const chosen = Object.fromEntries(AndroidRunOptionIds.filter((id) => raw[id] === true).map((id) => [id, true]));

    // Where it builds: one of the three, or here.
    const on = (BuildOnIds as readonly unknown[]).includes(value.on) && value.on !== 'local' ? { on: value.on as BuildOn } : {};

    return { kind: 'android', app: value.app as string, variant: value.variant, ...(Object.keys(chosen).length > 0 ? { options: chosen } : {}), ...on };
  }

  if (value?.kind === 'ios' && name(value.app) && (value.variant === 'simulator' || value.variant === 'simulator-release' || value.variant === 'testflight')) {
    const raw = (value.options ?? {}) as Record<string, unknown>;
    const chosen = Object.fromEntries(IosRunOptionIds.filter((id) => raw[id] === true).map((id) => [id, true]));

    return { kind: 'ios', app: value.app as string, variant: value.variant, ...(Object.keys(chosen).length > 0 ? { options: chosen } : {}) };
  }

  if (value?.kind === 'recipe' && name(value.name)) {
    return { kind: 'recipe', name: value.name as string };
  }

  // A device by its adb serial, and a flow by its file name: maestro.ts checks both again.
  if (value?.kind === 'test' && typeof value.device === 'string' && SerialPattern.test(value.device) && (value.app === undefined || name(value.app))) {
    const flow = typeof value.flow === 'string' && value.flow.length <= 120 ? { flow: value.flow } : {};
    // Lists of short strings only; maestro.ts holds each flow to the folder's and each tag to TagPattern.
    const strings = (field: unknown, most: number): string[] | undefined =>
      Array.isArray(field) && field.length > 0 && field.length <= most && field.every((each) => typeof each === 'string' && each.length > 0 && each.length <= 120) ? (field as string[]) : undefined;
    const flows = strings(value.flows, 500);
    const tags = strings(value.tags, 20);
    const shown = typeof value.name === 'string' ? value.name.replace(/[^\p{L}\p{N} ._()-]+/gu, '').slice(0, 80) : '';

    return {
      kind: 'test',
      device: value.device,
      ...(value.app ? { app: value.app as string } : {}),
      ...flow,
      ...(value.platform === 'ios' ? { platform: 'ios' as const } : {}),
      ...(flows ? { flows } : {}),
      ...(tags ? { tags } : {}),
      ...(value.retry === true ? { retry: true } : {}),
      ...(value.clearState === true ? { clearState: true } : {}),
      ...(value.record === 'failed' || value.record === 'all' ? { record: value.record } : {}),
      ...(shown ? { name: shown } : {}),
    };
  }

  throw new Error('Not a recipe in fluxon.yaml');
}

function recipe(value: unknown): RecipeId {
  if (typeof value !== 'string' || !(RecipeIds as readonly string[]).includes(value)) {
    throw new Error('Not a recipe');
  }

  return value as RecipeId;
}

/** Only the known option names, as booleans, and a tag as a string. */
function options(value: unknown): RecipeOptions {
  const raw = (value ?? {}) as Record<string, unknown>;
  const flags = ['clean', 'phoneOnly', 'watchOnly', 'skipPrebuild', 'bump', 'upload', 'publishOnly', 'pruneOld', 'link', 'noUpload', 'uploadOnly', 'pushBuildNumber', 'small'] as const;

  return {
    ...Object.fromEntries(flags.map((flag) => [flag, raw[flag] === true])),
    tag: typeof raw['tag'] === 'string' ? raw['tag'] : undefined,
    previous: typeof raw['previous'] === 'string' ? raw['previous'] : undefined,
  };
}

export const buildsMain: MainModule = {
  register(ipc, emit) {
    ipc.handle(C.code, () => allCode());
    ipc.handle(C.gradleDaemons, () => gradleDaemons());
    ipc.handle(C.stopGradle, (_event, pids: unknown) =>
      stopGradleDaemonsById(Array.isArray(pids) ? pids.filter((pid): pid is number => Number.isInteger(pid) && pid > 0) : []));
    ipc.handle(C.matchMac, () => matchMac());
    ipc.handle(C.pull, () => pullBoth());
    ipc.handle(C.discardAndPull, (_event, machine: unknown, files: unknown) => {
      if (machine !== 'local' && machine !== 'mac') {
        throw new Error('Not a machine');
      }

      // Only names: main compares them with what it finds in the way before discarding.
      if (!Array.isArray(files) || files.length > 500 || !files.every((file) => typeof file === 'string' && file.length > 0 && file.length <= 1024)) {
        throw new Error('Not a list of files');
      }

      return discardAndPullOn(machine, files as string[]);
    });
    // A signing recipe started without a password takes it from Keylo, saying so in its
    // console; without one there, the window is told to ask (keychain.ts).
    ipc.handle(C.start, async (_event, id: unknown, opts: unknown, password: unknown) => {
      const chosen = recipe(id);
      const given = typeof password === 'string' && password.length > 0 && password.length <= 256 ? password : undefined;
      const fromKeylo = Recipes[chosen].needsKeychain && !given ? await keychainFromKeylo() : undefined;

      if (Recipes[chosen].needsKeychain && !given && !fromKeylo) {
        throw new Error(PasswordNeeded);
      }

      const sink = {
        output: (jobId: string, lines: string[]) => emit(BuildsEvents.output, { jobId, lines }),
        job: (job: Job) => publish('job.changed', job),
      };

      return startJob(chosen, options(opts), given ?? fromKeylo?.password, sink, fromKeylo ? [t('passwordFromKeylo', { name: fromKeylo.name })] : []);
    });
    ipc.handle(C.projectRecipes, () => projectRecipes());
    // A TestFlight build signs on the Mac, so it takes the password the way orb's release
    // does: given by the dialog, else Keylo's, else the window is told to ask.
    ipc.handle(C.startProject, async (_event, raw: unknown, password: unknown) => {
      const planned = await planProjectJob(projectRun(raw));

      if ('problem' in planned) {
        throw new Error(words(`build.${planned.problem}`, problemValues(planned)));
      }

      const signer = planned.android?.signer;
      const given = typeof password === 'string' && password.length > 0 && password.length <= 256 ? password : undefined;
      const needsPassword = planned.ios?.keychain === true && process.platform !== 'darwin';
      const fromKeylo = needsPassword && !given ? await keychainFromKeylo() : undefined;

      if (needsPassword && !given && !fromKeylo) {
        throw new Error(PasswordNeeded);
      }

      const notes = [
        ...(signer ? [`fluxon: ${signer.from === 'keylo' ? words('build.signedKeylo', { name: signer.name }) : words(`build.signed.${signer.from}`)}`] : []),
        ...(planned.ios ? [`fluxon: ${words(process.platform === 'darwin' ? 'build.iosHere' : 'build.iosOnMac')}`] : []),
        ...(fromKeylo ? [t('passwordFromKeylo', { name: fromKeylo.name })] : []),
        ...((placed) => (placed ? [`fluxon: ${placed}`] : []))(planned.placement ? placementNote(planned.placement, (key, values) => words(key as never, values)) : undefined),
      ];

      return startPlannedJob(planned, { output: (jobId, lines) => emit(BuildsEvents.output, { jobId, lines }), job: (job) => publish('job.changed', job) }, notes, given ?? fromKeylo?.password);
    });
    ipc.handle(C.uploadAgain, (_event, jobId: unknown) => {
      if (typeof jobId !== 'string') {
        throw new Error('Expected a job');
      }

      return uploadAgain(jobId, {
        output: (id, lines) => emit(BuildsEvents.output, { jobId: id, lines }),
        job: (job) => publish('job.changed', job),
      });
    });
    ipc.handle(C.cancel, (_event, jobId: unknown) => {
      if (typeof jobId !== 'string') {
        throw new Error('Expected a job');
      }

      return cancelJob(jobId);
    });
    ipc.handle(C.revealTests, async (_event, jobId: unknown) => {
      const folder = typeof jobId === 'string' ? testsFolderOf(jobId) : undefined;

      if (!folder) {
        throw new Error('That job ran no tests');
      }

      const failed = await shell.openPath(folder);

      if (failed) {
        throw new Error(failed);
      }
    });
    // A run's report and its files: always that job's folder, and a path the report named inside it.
    const inJob = (jobId: unknown, path: unknown): string => {
      const folder = typeof jobId === 'string' ? testsFolderOf(jobId) : undefined;
      const file = folder && typeof path === 'string' ? inRun(folder, path) : undefined;

      if (!file) {
        throw new Error('Not a file of that test run');
      }

      return file;
    };

    ipc.handle(C.testReport, (_event, jobId: unknown) => {
      const folder = typeof jobId === 'string' ? testsFolderOf(jobId) : undefined;

      return folder ? (readRunReport(folder) ?? null) : null;
    });
    ipc.handle(C.testImage, async (_event, jobId: unknown, path: unknown) => {
      const file = inJob(jobId, path);

      if (!/\.png$/i.test(file)) {
        throw new Error('Not a screenshot');
      }

      return (await readFile(file)).toString('base64');
    });
    ipc.handle(C.openTestFile, async (_event, jobId: unknown, path: unknown) => {
      const failed = await shell.openPath(inJob(jobId, path));

      if (failed) {
        throw new Error(failed);
      }
    });
    // A run's screenshots into the project: the app's screenshots: folder, else one chosen.
    ipc.handle(C.saveTestShots, async (event, jobId: unknown, choose: unknown) => {
      const folder = typeof jobId === 'string' ? testsFolderOf(jobId) : undefined;
      const report = folder ? readRunReport(folder) : undefined;

      if (!folder || !report || report.flows.every((flow) => flow.screenshots.length === 0)) {
        throw new Error(t('tests.noShots'));
      }

      const root = repoRoot();
      const app = typeof jobId === 'string' ? testAppOf(jobId) : undefined;
      const named = readProject(join(root, ProjectFileName)).project?.apps.find((candidate) => candidate.key === app)?.screenshots;
      let destination = named !== undefined && choose !== true ? join(root, named) : undefined;

      if (destination === undefined) {
        const owner = ownerOf(event.sender);
        const options: Electron.OpenDialogOptions = {
          title: t('tests.saveShotsTitle'),
          properties: ['openDirectory', 'createDirectory'],
          defaultPath: named !== undefined ? join(root, named) : root,
        };
        const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);

        if (chosen.canceled || !chosen.filePaths[0]) {
          return null;
        }

        destination = chosen.filePaths[0];
      }

      const written = saveScreenshots(folder, report, destination);
      const into = join(destination, deviceFolder(report.device));
      const shown = relative(root, into);

      // Inside the project it's said as fluxon.yaml would write it; anywhere else, whole.
      return { folder: shown && !shown.startsWith('..') && !isAbsolute(shown) ? shown.split(sep).join('/') : into, count: written.length };
    });
    ipc.handle(C.dismiss, (_event, jobId: unknown) => {
      if (typeof jobId !== 'string') {
        throw new Error('Expected a job');
      }

      dismissJob(jobId);
    });
    ipc.handle(C.jobs, () => listJobs());
    ipc.handle(C.artifacts, () => artifacts());
    ipc.handle(C.suggestTag, () => suggestTag());
    ipc.handle(C.setVersion, (_event, version: unknown) => {
      if (typeof version !== 'string') {
        throw new Error('Expected a version');
      }

      return setVersion(version);
    });
  },
};
