import { describe, expect, it } from 'vitest';

import { installerFor, installView } from '../src/modules/doctor/install.ts';
import { pathFromRegistry } from '../src/engine/windowsEnv.ts';

const windows = { platform: 'win32', manager: true } as const;

describe('Doctor’s installers', () => {
  it('installs with winget on Windows, always with the installer’s own window', () => {
    const git = installerFor('git', windows, true);

    expect(git).toEqual({
      kind: 'run',
      machine: 'local',
      command: 'winget',
      args: ['install', '--id', 'Git.Git', '--exact', '--interactive', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'],
    });

    for (const id of ['git', 'node', 'gh'] as const) {
      const plan = installerFor(id, windows, true);

      expect(plan?.kind === 'run' && plan.args).toContain('--interactive');
      expect(plan?.kind === 'run' && plan.args.some((arg) => /^(--silent|-h|\/S)$/i.test(arg))).toBe(false);
    }
  });

  it('opens a page where there is no package to trust, or no winget', () => {
    expect(installerFor('flutter', windows, true)).toEqual({ kind: 'page', url: 'https://docs.flutter.dev/get-started/install' });
    expect(installerFor('keylo', windows, true)?.kind).toBe('page');
    expect(installerFor('adb', windows, true)?.kind).toBe('page');
    expect(installerFor('git', { platform: 'win32', manager: false }, true)).toEqual({ kind: 'page', url: 'https://git-scm.com/downloads' });
  });

  it('installs on the Mac with Homebrew, or points at the page when it has none', () => {
    expect(installerFor('macPods', windows, true)).toEqual({ kind: 'run', machine: 'mac', command: 'brew', args: ['install', 'cocoapods'] });
    expect(installerFor('macFlutter', windows, true)).toEqual({ kind: 'run', machine: 'mac', command: 'brew', args: ['install', '--cask', 'flutter'] });
    expect(installerFor('macPods', windows, false)?.kind).toBe('page');
    expect(installerFor('xcode', windows, true)?.kind).toBe('page');
  });

  it('uses Homebrew here when this machine is a Mac', () => {
    expect(installerFor('flutter', { platform: 'darwin', manager: true }, true)).toEqual({ kind: 'run', machine: 'local', command: 'brew', args: ['install', '--cask', 'flutter'] });
  });

  it('offers nothing for what is set up rather than installed', () => {
    for (const id of ['ssh', 'macRepo', 'simulators'] as const) {
      expect(installerFor(id, windows, true)).toBeUndefined();
    }
  });

  it('shows the window the command as one line', () => {
    expect(installView({ kind: 'run', machine: 'mac', command: 'brew', args: ['install', 'cocoapods'] })).toEqual({ kind: 'run', line: 'brew install cocoapods' });
  });
});

describe('PATH after an install', () => {
  it('is the machine’s then the user’s, from the registry, with variables expanded', () => {
    const machine = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\Git\\cmd\r\n';
    const user = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    %USERPROFILE%\\bin;C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Links\r\n';

    expect(pathFromRegistry(machine, user, { SystemRoot: 'C:\\WINDOWS', USERPROFILE: 'C:\\Users\\x' })).toBe(
      'C:\\WINDOWS\\system32;C:\\Program Files\\Git\\cmd;C:\\Users\\x\\bin;C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Links',
    );
  });

  it('matches a variable’s name whatever its case, and leaves one it can’t find', () => {
    expect(pathFromRegistry('    Path    REG_EXPAND_SZ    %systemroot%\\x;%NOPE%\\y', '', { SystemRoot: 'C:\\W' })).toBe('C:\\W\\x;%NOPE%\\y');
  });

  it('is nothing when the registry said nothing', () => {
    expect(pathFromRegistry('', 'ERROR: The system was unable to find the specified registry key or value.', {})).toBeUndefined();
  });
});
