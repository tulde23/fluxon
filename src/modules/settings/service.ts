/**
 * The settings' effective values, and checking, saving and forgetting them. Words come
 * from the window and the CLI; this answers in data (`SettingCheck`).
 *
 * A value is shaped first (trimmed, a folder resolved, a Mac path without its trailing
 * slash), then judged. A folder on this PC is judged on disk, so Save refuses one that
 * is not what it claims. A Mac value is judged by its shape alone when saved, because
 * the Mac may be asleep and a setting has to be fixable while it is; Test asks the Mac.
 */
import { runShellOn, runShellOnMac, text } from '../../engine/exec.ts';
import { isAbsolute } from 'node:path';

import { isRepoFolder, repoSetting } from '../../engine/repo.ts';
import { isSdkFolder, sdkSetting } from '../../engine/sdk.ts';
import { canSee, fetchToken, forgetGitHub, originRepo, runGh, signedInAccounts } from '../../engine/gh.ts';
import { isGitHubLogin, repoSlug } from '../../engine/ghAccounts.ts';
import {
  clearSetting,
  githubAccountSetting,
  macHostSetting,
  saveSetting,
  settingsFile,
  tidyFolder,
} from '../../engine/settings.ts';
import {
  type AppSettingKey,
  AppSettingKeys,
  isSafeHost,
  isSafeMacPath,
  normaliseMacPath,
  type SettingCheck,
  type SettingKey,
  SettingKeys,
  type SettingState, ProjectSettingKeys, type ProjectSettingKey } from '../../shared/settings.ts';
import { currentProject, inProject, outsideProject } from '../../engine/projectScope.ts';
import { macRepoSetting, projectName, projectRecord, projectsFile, scopeOf, updateProject } from '../../engine/projects.ts';
import type { SaveResult, SettingsSnapshot } from './api.ts';

const States: Record<SettingKey, () => SettingState> = {
  repo: repoSetting,
  androidSdk: sdkSetting,
  macHost: macHostSetting,
  macRepo: macRepoSetting,
  githubAccount: githubAccountSetting,
};

export const isSettingKey = (value: unknown): value is SettingKey =>
  typeof value === 'string' && (SettingKeys as readonly string[]).includes(value);

export const isAppKey = (key: SettingKey): key is AppSettingKey => (AppSettingKeys as readonly string[]).includes(key);

/** Why the app can't save or clear a key: only the Mac checkout, which is a project's own. */
export const NotAppWide = 'The Mac checkout is set per project: in Settings, under This project, or with "fluxon settings project set macRepo <path>" in the project folder.';

/**
 * The app's values (the settings file's, `AppSettingKeys`), and in a window its project's
 * too. The app's are read as nobody's, so a project's own GitHub account never shows as
 * the app's.
 */
export function snapshot(): SettingsSnapshot {
  const settings = outsideProject(() => AppSettingKeys.map((key) => States[key]()));
  const scope = currentProject();

  if (!scope) {
    return { file: settingsFile(), settings };
  }

  // Read from the record as it is now, not the scope the request began with: a save
  // earlier in this request has changed it.
  const record = projectRecord(scope.root) ?? { root: scope.root, lastOpened: '' };

  return {
    file: settingsFile(),
    settings,
    project: {
      root: scope.root,
      name: projectName(scope.root),
      file: projectsFile(),
      settings: inProject(scopeOf(record), () =>
        ProjectSettingKeys.map((key) => {
          const own = record[key];
          const { saved: _app, savedStatus: _status, ...effective } = States[key]();

          return { ...effective, ...(own ? { saved: own, savedStatus: 'inEffect' as const } : {}) };
        }),
      ),
    },
  };
}

const isProjectKey = (key: SettingKey): key is ProjectSettingKey => (ProjectSettingKeys as readonly string[]).includes(key);

/** Saves for this window's project, into its record (engine/projects.ts), never the settings file. */
export function saveProjectValue(key: SettingKey, raw: string): SaveResult {
  const scope = currentProject();

  if (!scope || !isProjectKey(key)) {
    throw new Error('Only the Mac checkout and the GitHub account are set per project, from a project\'s window');
  }

  const check = judge(key, raw);

  if (check.status === 'ok' && check.value) {
    updateProject(scope.root, { [key]: check.value });

    if (key === 'githubAccount') {
      forgetGitHub();
    }
  }

  return { check, snapshot: snapshot() };
}

/** Clears what this window's project set: the app's GitHub account applies to it again, and it has no Mac checkout. */
export function resetProjectValue(key: SettingKey): SettingsSnapshot {
  const scope = currentProject();

  if (!scope || !isProjectKey(key)) {
    throw new Error('Only the Mac checkout and the GitHub account are set per project, from a project\'s window');
  }

  updateProject(scope.root, { [key]: null });

  if (key === 'githubAccount') {
    forgetGitHub();
  }

  return snapshot();
}

/** A value as it would be stored. */
export function shape(key: SettingKey, value: string): string {
  return key === 'macRepo' ? normaliseMacPath(value) : key === 'macHost' || key === 'githubAccount' ? value.trim() : tidyFolder(value);
}

/**
 * What can be known without asking the Mac: empty, the wrong shape, or (on this PC) not
 * the folder it should be. `ok` from here means "worth saving", and for a local folder
 * also "right".
 */
export function judge(key: SettingKey, raw: string): SettingCheck {
  const value = shape(key, raw);

  if (!value) {
    return { key, status: 'empty' };
  }

  switch (key) {
    case 'repo':
    case 'androidSdk': {
      if (!isAbsolute(value)) {
        return { key, status: 'notAbsolute', value };
      }

      return { key, status: (key === 'repo' ? isRepoFolder(value) : isSdkFolder(value)) ? 'ok' : 'notFound', value };
    }
    case 'macHost':
      return { key, status: isSafeHost(value) ? 'ok' : 'unsafe', value };
    case 'macRepo':
      return { key, status: isSafeMacPath(value) ? 'ok' : 'unsafe', value };
    case 'githubAccount':
      return { key, status: isGitHubLogin(value) ? 'ok' : 'unsafe', value };
  }
}

/** The last line ssh wrote, which is the one that says why. */
const lastLine = (stderr: string): string | undefined => stderr.trim().split(/\r?\n/).at(-1) || undefined;

/**
 * A value judged, and for the Mac's two, tried: the host with `ssh … true`, the path
 * by looking for a `fluxon.yaml`, or Orbit's `client/app.json`, there over the host in effect. With no value, what
 * is in effect now is checked.
 */
export async function checkSetting(key: SettingKey, value?: string): Promise<SettingCheck> {
  const candidate = value?.trim() ? value : (States[key]().value ?? '');
  const judged = judge(key, candidate);

  if (judged.status !== 'ok' || !judged.value) {
    return judged;
  }

  if (key === 'macHost') {
    // `judge` has passed it through `isSafeHost`: a plain argument to ssh, never an option.
    const result = await runShellOn(judged.value, 'true', { timeoutMs: 15_000 });

    return result.code === 0 ? judged : { key, status: 'unreachable', value: judged.value, detail: lastLine(result.stderr) };
  }

  if (key === 'macRepo') {
    // Unquoted so `~` expands, which `isSafeMacPath` makes safe: no character in it
    // means anything to the shell.
    const result = await runShellOnMac(`{ test -f ${judged.value}/fluxon.yaml || test -f ${judged.value}/client/app.json; } && echo found`, { timeoutMs: 15_000 });

    if (text(result).includes('found')) {
      return judged;
    }

    // ssh's own failures exit 255; anything else is the test answering no.
    return result.code === 255
      ? { key, status: 'unreachable', value: judged.value, detail: lastLine(result.stderr) }
      : { key, status: 'notFound', value: judged.value };
  }

  if (key === 'githubAccount') {
    // Signed in to gh, then able to see the repository. The token stays in this process.
    const token = await fetchToken(judged.value);

    if (!token) {
      return { key, status: 'notFound', value: judged.value };
    }

    const repo = await originRepo();

    return (await canSee(runGh, token, repo))
      ? judged
      : { key, status: 'unreachable', value: judged.value, detail: repoSlug(repo) };
  }

  return judged;
}

/**
 * The values a setting can be chosen from, offered beside its field: for the GitHub
 * account, the accounts signed in to gh. Nothing for the rest, and nothing when gh is
 * not installed; the field still takes any value `judge` passes.
 */
export async function settingChoices(key: SettingKey): Promise<string[]> {
  if (key !== 'githubAccount') {
    return [];
  }

  return ((await signedInAccounts()) ?? []).filter((account) => account.ok).map((account) => account.login);
}

/** Saves a value `judge` passes. One it does not is refused, and the check says why. */
export function saveValue(key: SettingKey, raw: string): SaveResult {
  if (!isAppKey(key)) {
    throw new Error(NotAppWide);
  }

  const check = outsideProject(() => judge(key, raw));

  if (check.status === 'ok' && check.value) {
    saveSetting(key, check.value);

    if (key === 'githubAccount') {
      forgetGitHub();
    }
  }

  return { check, snapshot: snapshot() };
}

export function resetValue(key: SettingKey): SettingsSnapshot {
  if (!isAppKey(key)) {
    throw new Error(NotAppWide);
  }

  clearSetting(key);

  if (key === 'githubAccount') {
    forgetGitHub();
  }

  return snapshot();
}
