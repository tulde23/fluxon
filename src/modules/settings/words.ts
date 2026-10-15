/**
 * The sentences for a setting's source and a check's result, shared by the window and
 * the CLI. Each passes in its own `t` over settings.json (the window's from a JSON
 * import, the CLI's read from disk), so this file imports the text's type and nothing
 * else, and stays loadable under Node's type stripping.
 */
import type Settings from '../../../locales/en-US/settings.json';
import type { Translate } from '../../shared/i18n.ts';
import type { SettingCheck, SettingState } from '../../shared/settings.ts';

type T = Translate<typeof Settings>;

/** "default", "saved setting", "from ANDROID_HOME". */
export function sourceWords(t: T, state: SettingState): string {
  return state.source === 'env' ? t('source.env', { name: state.envName ?? '' }) : t(`source.${state.source}`);
}

/** Why a saved value is not the one in use, or nothing when it is (or there is none). */
export function savedWords(t: T, state: SettingState): string | undefined {
  if (state.saved === undefined || state.savedStatus === 'inEffect') {
    return undefined;
  }

  return state.savedStatus === 'overridden'
    ? t('savedStatus.overridden', { value: state.saved, name: state.envName ?? '' })
    : t('savedStatus.invalid', { value: state.saved });
}

/**
 * What a check found. The failures that differ by setting (not the repository, not an
 * SDK, not a safe host) are worded per setting; the rest are the same for all of them.
 */
export function checkWords(t: T, check: SettingCheck): string {
  const { key, status } = check;

  switch (status) {
    case 'ok':
      return t(`keys.${key}.ok`);
    case 'notFound':
      return key === 'macHost' ? t('result.unreachableBare') : t(`keys.${key}.notFound`);
    case 'unsafe':
      return key === 'macHost' || key === 'macRepo' || key === 'githubAccount' ? t(`keys.${key}.unsafe`) : t('result.notAbsolute');
    case 'unreachable':
      // For the GitHub account, gh answered but the account cannot see the repository.
      if (key === 'githubAccount') {
        return t('keys.githubAccount.noAccess', { repo: check.detail ?? '' });
      }

      return check.detail ? t('result.unreachable', { detail: check.detail }) : t('result.unreachableBare');
    case 'empty':
    case 'notAbsolute':
      return t(`result.${status}`);
  }
}
