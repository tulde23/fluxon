import { describe, expect, it } from 'vitest';

import { currentStep, liveFrameMs, phaseOf } from '../src/modules/tests/LiveScreen.tsx';

describe('a running lane', () => {
  it('reads each screen less often as more devices run', () => {
    expect(liveFrameMs(1)).toBe(1000);
    expect(liveFrameMs(2)).toBe(1000);
    expect(liveFrameMs(3)).toBe(2000);
    expect(liveFrameMs(6)).toBe(3000);
  });

  it("says what Fluxon last said it was doing", () => {
    expect(phaseOf(['fluxon: copy the flows to the Mac', 'scp …', 'fluxon: run Maestro', 'Running on iPhone 16'])).toBe('run Maestro');
    expect(phaseOf(['nothing of ours'])).toBeUndefined();
  });

  it("marks the step Maestro's console names", () => {
    const steps = ['Launch app "dev.keylo.app"', 'Tap on id: unlock', 'Take screenshot screen'];

    expect(currentStep(steps, 'Tap on id: unlock')).toBe(1);
    expect(currentStep(steps, 'take screenshot screen...')).toBe(2);
    expect(currentStep(steps, undefined)).toBe(-1);
    expect(currentStep(steps, 'Scroll')).toBe(-1);
  });
});

describe("a running card's log", () => {
  it("reads Fluxon's phases, Maestro's commands and the rest", async () => {
    const { readLogLine } = await import('../src/modules/tests/LaneLog.tsx');

    expect(readLogLine('fluxon: copy the flows to the Mac')).toEqual({ kind: 'phase', text: 'copy the flows to the Mac' });
    expect(readLogLine('Take screenshot screen... COMPLETED')).toEqual({ kind: 'command', text: 'Take screenshot screen', status: 'completed' });
    expect(readLogLine('Tap on id: unlock... FAILED')).toMatchObject({ kind: 'command', status: 'failed' });
    expect(readLogLine('Running on iPhone 16')).toMatchObject({ kind: 'plain', text: 'Running on iPhone 16' });
  });
});
