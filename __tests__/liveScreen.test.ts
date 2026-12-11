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
