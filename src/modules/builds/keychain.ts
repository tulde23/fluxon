/**
 * The Mac's login password, for unlocking its keychain before signing, from Keylo.
 *
 * Saved once as `mac/keychain` in Keylo's iOS category (it belongs to the Mac, not to a
 * project, so it isn't under a project's name). When it's there, a signing job takes it
 * from Keylo and says so in its console; when it isn't, or Keylo can't be reached, or
 * the identity check is declined, the job asks for it in the dialog as before. Either
 * way it goes once to the ssh session's stdin and is kept nowhere.
 *
 * Read in the main process: a password from Keylo never reaches the window.
 */
import { type IosPlan, type IosSecrets, readIosSecrets } from '../../project/iosBuild.ts';
import { findKeylo, keyloItems, keyloReadText } from '../../project/keylo.ts';
import { KeychainSecret } from '../../project/keyStatus.ts';

export { KeychainSecret };

/** The password and where it came from, or nothing, which means ask. */
export async function keychainFromKeylo(): Promise<{ readonly password: string; readonly name: string } | undefined> {
  try {
    const keylo = await findKeylo();

    if (!keylo.ok) {
      return undefined;
    }

    const items = await keyloItems(keylo.path);

    if (!items.has(KeychainSecret)) {
      return undefined;
    }

    const password = await keyloReadText(keylo.path, KeychainSecret);

    return password ? { password, name: KeychainSecret } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Everything an iOS build reads from Keylo, in one `keylo get … --json` (2026-12-16): the App Store
 * Connect key's parts, and with `keychain` the Mac's password too, which used to be a
 * `keylo get` each, so four Windows Hello prompts where one does. Read in the main process,
 * before the job starts, so the window can still be told to ask for the password when Keylo
 * hasn't got it. `password` is undefined then; `secrets` goes to the job (`runIosJob`).
 */
export async function iosSecretsFromKeylo(
  plan: IosPlan,
  keychain: boolean,
): Promise<{ readonly secrets?: IosSecrets; readonly password?: { readonly password: string; readonly name: string } }> {
  try {
    const keylo = await findKeylo();
    const items = keychain && keylo.ok ? await keyloItems(keylo.path) : undefined;
    const more = items?.has(KeychainSecret) ? [KeychainSecret] : [];

    // No password in Keylo: the window asks for it first, and the key is read once it's given.
    if (keychain && more.length === 0) {
      return {};
    }

    if (!plan.key && more.length === 0) {
      return {};
    }

    const secrets = await readIosSecrets(plan.key, keylo, more);
    const password = secrets.values.get(KeychainSecret);

    return { secrets, ...(password ? { password: { password, name: KeychainSecret } } : {}) };
  } catch {
    return {};
  }
}
