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
import { type SettingKey, SettingKeys } from '../../shared/settings.ts';
import { isSettingKey, resetValue, saveValue, snapshot } from './service.ts';
import { keysCli } from './keysCli.ts';
import { newCli } from './newCli.ts';
import { projectCli } from './projectCli.ts';
import { checkWords, savedWords, sourceWords } from './words.ts';

const t = loadT<typeof Settings>('settings');

function list(json: boolean): number {
  const { file, settings } = snapshot();

  if (json) {
    console.log(JSON.stringify({ file, settings }, null, 2));

    return 0;
  }

  console.log(t('cli.file', { file }));

  const width = Math.max(...SettingKeys.map((key) => t(`keys.${key}.label`).length));

  for (const state of settings) {
    console.log(
      t('cli.line', {
        label: t(`keys.${state.key}.label`).padEnd(width),
        value: state.value ?? t('nothingFound'),
        source: sourceWords(t, state),
      }),
    );

    for (const note of [savedWords(t, state), state.ignoredEnv ? t('ignoredEnv', { name: state.ignoredEnv }) : undefined]) {
      if (note) {
        console.log(t('cli.savedLine', { note }));
      }
    }
  }

  return 0;
}

function known(key: string | undefined): SettingKey | undefined {
  if (isSettingKey(key)) {
    return key;
  }

  console.error(t('cli.unknownKey', { key: key ?? '', keys: SettingKeys.join(', ') }));

  return undefined;
}

const settings: CliCommand = {
  name: 'settings',
  usage: 'settings [set <key> <value> | unset <key>]   where to find the repo, the SDK and the Mac',
  async run(args, json) {
    const [action, rawKey, ...rest] = args;

    if (action === undefined) {
      return list(json);
    }

    if (action === 'set' && rawKey !== undefined && rest.length > 0) {
      const key = known(rawKey);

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
      const key = known(rawKey);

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
