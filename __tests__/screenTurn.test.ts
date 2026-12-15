import { describe, expect, it } from 'vitest';

import { parseRotation, parseSimulatorTurn } from '../src/engine/parse.ts';

describe('which way an Android screen is turned', () => {
  it('reads every way Android has printed it', () => {
    expect(parseRotation('      SurfaceOrientation: 1\n')).toBe(1);
    expect(parseRotation('    Viewport INTERNAL: displayId=0, uniqueId=local:4619827259835644672, port=Optional[0], orientation=3, logicalFrame=[0, 0, 2400, 1080]\n')).toBe(3);
    expect(parseRotation('  mCurrentRotation=ROTATION_90\n')).toBe(1);
    expect(parseRotation('  mCurrentRotation=2\n')).toBe(2);
    expect(parseRotation('    mRotation=ROTATION_270 mAltOrientation=false\n')).toBe(3);
  });

  it('says nothing when none is there', () => {
    expect(parseRotation('')).toBeUndefined();
    expect(parseRotation('mOrientation=1')).toBeUndefined();
  });
});

describe("a simulator's turn", () => {
  // As `defaults read com.apple.iphonesimulator DevicePreferences` prints it.
  const prefs = `{
    "2D234BC3-3C81-4BC2-B455-1BF9686C59BF" =     {
        SimulatorWindowOrientation = LandscapeRight;
        SimulatorWindowRotationAngle = "-90";
    };
    "511DA801-6876-4662-B16A-37AD052C02FC" =     {
        SimulatorWindowOrientation = Portrait;
        SimulatorWindowRotationAngle = 0;
    };
    "A1B2C3D4-0000-4000-8000-000000000000" =     {
        SimulatorWindowRotationAngle = 90;
    };
}`;

  it('is the window turned back: LandscapeRight is a quarter turn clockwise', () => {
    expect(parseSimulatorTurn(prefs, '2D234BC3-3C81-4BC2-B455-1BF9686C59BF')).toBe(1);
    expect(parseSimulatorTurn(prefs, '511DA801-6876-4662-B16A-37AD052C02FC')).toBe(0);
    expect(parseSimulatorTurn(prefs, 'a1b2c3d4-0000-4000-8000-000000000000')).toBe(3);
  });

  it('is none for a simulator Simulator has nothing saved for', () => {
    expect(parseSimulatorTurn(prefs, 'FFFFFFFF-0000-4000-8000-000000000000')).toBe(0);
  });
});
