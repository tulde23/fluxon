import { describe, expect, it } from 'vitest';

import { commitAnswer, parseSessionId } from '../src/engine/androidInstall.ts';

describe('the package manager session answers', () => {
  it('reads the session id from install-create', () => {
    expect(parseSessionId('Success: created install session [907836865]\n')).toBe('907836865');
    expect(parseSessionId('Error: java.lang.IllegalArgumentException')).toBeNull();
  });

  it('takes the deciding line of a commit, not the stack under it', () => {
    expect(commitAnswer('Success\n')).toBe('Success');
    expect(
      commitAnswer(
        'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package app.stayorbit signatures do not match newer version; ignoring!]\n',
      ),
    ).toMatch(/^Failure \[INSTALL_FAILED_UPDATE_INCOMPATIBLE/);
    expect(
      commitAnswer(
        "\nException occurred while executing 'install-commit':\njava.lang.SecurityException: Files still open\n\tat com.android.server.pm.PackageInstallerSession.commit(PackageInstallerSession.java:2113)\n",
      ),
    ).toBe('java.lang.SecurityException: Files still open');
  });
});
