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
import { findKeylo, keyloItems, keyloReadText, sameCategory } from '../../project/keylo.ts';
import { KeychainCategory, KeychainSecret } from '../../project/keyStatus.ts';

export { KeychainCategory, KeychainSecret };

/** The password and where it came from, or nothing, which means ask. */
export async function keychainFromKeylo(): Promise<{ readonly password: string; readonly name: string } | undefined> {
  try {
    const keylo = await findKeylo();

    if (!keylo.ok) {
      return undefined;
    }

    const items = await keyloItems(keylo.path);

    if (!items.has(KeychainSecret) || !sameCategory(items.get(KeychainSecret), KeychainCategory)) {
      return undefined;
    }

    const password = await keyloReadText(keylo.path, KeychainSecret);

    return password ? { password, name: KeychainSecret } : undefined;
  } catch {
    return undefined;
  }
}
