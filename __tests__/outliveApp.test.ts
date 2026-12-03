import { describe, expect, it } from 'vitest';

import { swapCommandLine, swapWaits } from '../src/modules/settings/outliveApp.ts';

describe('starting the update step outside Fluxon', () => {
  it('quotes every path, so folders with spaces arrive whole', () => {
    const line = swapCommandLine({
      script: String.raw`C:\Temp\fluxon-update-x\swap.ps1`,
      mode: 'installed',
      source: String.raw`C:\Temp\fluxon-update-x\fluxon-setup-0.1.15.exe`,
      target: String.raw`C:\Users\Jason Tully\AppData\Local\Programs\Fluxon\Fluxon.exe`,
      waits: [101],
      reopen: String.raw`--project=D:\Some Folder\A|--project=D:\B`,
      message: 'Updating Fluxon to "0.1.20".',
    });

    expect(line).toContain(String.raw`-File "C:\Temp\fluxon-update-x\swap.ps1"`);
    expect(line).toContain(String.raw`-Target "C:\Users\Jason Tully\AppData\Local\Programs\Fluxon\Fluxon.exe"`);
    expect(line).toContain('-Waits "101"');
    expect(line).toContain(String.raw`-Reopen "--project=D:\Some Folder\A|--project=D:\B"`);
    // The window's words arrive as one argument, with any quote of theirs made harmless.
    expect(line).toContain(`-Message "Updating Fluxon to '0.1.20'."`);
    expect(swapCommandLine({ script: 's', mode: 'portable', source: 'a', target: 'b', waits: [1, 2], reopen: '', message: 'm' })).toContain('-Reopen "none"');
  });

  it("waits for a portable copy's launcher, never an installed copy's parent", () => {
    expect(swapWaits('portable', 10, 20)).toEqual([10, 20]);
    expect(swapWaits('installed', 10, 20)).toEqual([10]);
  });
});
