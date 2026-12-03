import { describe, expect, it } from 'vitest';

import { projectFlags, reopenArguments } from '../src/engine/appLaunch.ts';
import { releaseFile, Swap } from '../src/modules/settings/update.ts';

describe('which release file updates which copy', () => {
  it('gives an installed copy the installer and a portable one the portable .exe, as electron-builder names them', () => {
    expect(releaseFile('installed', '0.1.9')).toBe('fluxon-setup-0.1.9.exe');
    expect(releaseFile('portable', '0.1.9')).toBe('fluxon-0.1.9.exe');
  });
});

describe('an update reopening every window', () => {
  it('names each open project, and reads every one back at the next start', () => {
    const roots = ['D:\Development\Private\Orbit', 'D:\Some Folder\InkStat'];
    const argv = ['C:\fluxon.exe', ...reopenArguments(roots)];

    expect(projectFlags(argv)).toEqual(roots);
    expect(projectFlags(['C:\fluxon.exe', '--project=', '--other'])).toEqual([]);
  });

  it('swaps the .exe only after Fluxon has quit, retrying while the file is held, and always starts one', () => {
    // Polled, never Wait-Process, so the step's window keeps moving while it waits.
    expect(Swap).toContain('Until { -not (Get-Process -Id ([int]$id)');
    expect(Swap).not.toContain('-Wait');
    expect(Swap).toMatch(/for \(\$try = 0; \$try -lt 120/);
    expect(Swap).toContain(String.raw`-split '\|'`);
    expect(Swap).toContain('Start-Process -FilePath $Target');
  });
});
