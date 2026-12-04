/**
 * `fluxon settings`, `fluxon settings set <key> <value>`, `fluxon settings unset <key>`.
 *
 * The same file and the same judgement as the window's Settings tab, so a value saved
 * here is in the window's next command without a restart, and one refused here would
 * be refused there. `set` judges only what can be known on this PC; the Mac's values
 * are tested from the window, or by `fluxon doctor`.
 */
import type Settings from '../../../locales/en-US/settings.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { currentProject } from '../../engine/projectScope.ts';
import { ProjectSettingKeys, type SettingKey, SettingKeys, type SettingState } from '../../shared/settings.ts';
import { isAppKey, isSettingKey, resetProjectValue, resetValue, saveProjectValue, saveValue, snapshot } from './service.ts';
import { keysCli } from './keysCli.ts';
import { newCli } from './newCli.ts';
import { projectCli } from './projectCli.ts';
import { checkWords, savedWords, sourceWords } from './words.ts';

const t = loadT<typeof Settings>('settings');

function list(json: boolean): number {
  const { file, settings, project } = snapshot();

  if (json) {
    console.log(JSON.stringify({ file, settings, ...(project ? { project } : {}) }, null, 2));

    return 0;
  }

  console.log(t('cli.file', { file }));

  const width = Math.max(...SettingKeys.map((key) => t(`keys.${key}.label`).length));

  print(settings, width);

  // In a project's folder (src/cliScope.ts): what it sets for itself, as This project shows.
  if (project) {
    console.log(t('cli.projectHeading', { name: project.name, root: project.root, file: project.file }));
    print(project.settings, width, true);
  }

  return 0;
}

/** A project row's source: a Mac checkout it hasn't set is not set, since there is no app value or default. */
const projectSource = (state: SettingState): string => (state.key === 'macRepo' && state.source !== 'project' ? t('source.notSet') : sourceWords(t, state));

function print(states: readonly SettingState[], width: number, ofProject = false): void {
  for (const state of states) {
    console.log(
      t('cli.line', {
        label: t(`keys.${state.key}.label`).padEnd(width),
        value: state.value ?? t('nothingFound'),
        source: ofProject ? projectSource(state) : sourceWords(t, state),
      }),
    );

    for (const note of [savedWords(t, state), state.ignoredEnv ? t('ignoredEnv', { name: state.ignoredEnv }) : undefined]) {
      if (note) {
        console.log(t('cli.savedLine', { note }));
      }
    }
  }
}

/**
 * A key the settings file holds, for app-level `set` and `unset`. The Mac checkout is
 * a project's own (2026-12-04), so naming it here says where it is set instead.
 */
function appKey(rawKey: string): SettingKey | undefined {
  const key = known(rawKey);

  if (key && !isAppKey(key)) {
    console.error(t('cli.perProjectOnly', { key }));

    return undefined;
  }

  return key;
}

function known(key: string | undefined): SettingKey | undefined {
  if (isSettingKey(key)) {
    return key;
  }

  console.error(t('cli.unknownKey', { key: key ?? '', keys: SettingKeys.join(', ') }));

  return undefined;
}

/**
 * `settings project set <key> <value>` and `settings project unset <key>`: what Settings →
 * This project saves, for the project the command runs in (its record in projects.json,
 * never the settings file). The Mac checkout is how a project's iOS builds find it.
 */
function projectValue(args: readonly string[]): number {
  const [action, rawKey, ...rest] = args;
  if ((action !== 'set' && action !== 'unset') || rawKey === undefined || (action === 'set' ? rest.length === 0 : rest.length > 0)) {
    return 2;
  }

  const key = known(rawKey);

  if (!key) {
    return 1;
  }

  if (!currentProject()) {
    console.error(t('cli.noProject'));

    return 1;
  }

  if (!(ProjectSettingKeys as readonly string[]).includes(key)) {
    console.error(t('cli.notPerProject', { keys: ProjectSettingKeys.join(', ') }));

    return 1;
  }

  if (action === 'unset') {
    const state = resetProjectValue(key).project?.settings.find((candidate) => candidate.key === key);

    console.log(t('cli.projectUnset', { key, value: state?.value ?? t('nothingFound'), source: state ? projectSource(state) : '' }));

    return 0;
  }

  const { check, snapshot: after } = saveProjectValue(key, rest.join(' '));

  if (check.status !== 'ok') {
    console.error(t('cli.refused', { reason: checkWords(t, check) }));

    return 1;
  }

  console.log(t('cli.projectSaved', { key, value: check.value ?? '', name: after.project?.name ?? '' }));

  return 0;
}

const settings: CliCommand = {
  name: 'settings',
  usage: 'settings [set <key> <value> | unset <key> | project set <key> <value> | project unset <key>]   the app: where to find the repo, the SDK and the Mac; project: what the project here sets for itself (its Mac checkout, its GitHub account)',
  async run(args, json) {
    const [action, rawKey, ...rest] = args;

    if (action === undefined) {
      return list(json);
    }

    if (action === 'project') {
      return projectValue(args.slice(1));
    }

    if (action === 'set' && rawKey !== undefined && rest.length > 0) {
      const key = appKey(rawKey);

      if (!key) {
        return 1;
      }

      // A path with spaces arrives as several arguments when it was not quoted.
      const { check } = saveValue(key, rest.join(' '));

      if (check.status !== 'ok') {
        console.error(t('cli.refused', { reason: checkWords(t, check) }));

        return 1;
      }

      console.log(t('cli.saved', { key, value: check.value ?? '' }));

      return 0;
    }

    if (action === 'unset' && rawKey !== undefined && rest.length === 0) {
      const key = appKey(rawKey);

      if (!key) {
        return 1;
      }

      const state = resetValue(key).settings.find((candidate) => candidate.key === key);

      console.log(
        t('cli.unset', {
          key,
          value: state?.value ?? t('nothingFound'),
          source: state ? sourceWords(t, state) : '',
        }),
      );

      return 0;
    }

    return 2;
  },
};

export const settingsCli: readonly CliCommand[] = [settings, ...projectCli, ...newCli, ...keysCli];
