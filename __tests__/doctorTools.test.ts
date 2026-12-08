import { describe, expect, it } from 'vitest';

import { needsOf, toolCheck, versionIn } from '../src/modules/doctor/service.ts';

describe("the doctor's tool checks", () => {
  it('needs Flutter only for a Flutter app, and on the Mac only for one with an iOS side', () => {
    expect(needsOf([])).toEqual({ flutter: false, macFlutter: false, macPods: false, maestro: false, macMaestro: false });
    expect(needsOf([{ framework: 'flutter', ios: {} }])).toEqual({ flutter: true, macFlutter: true, macPods: true, maestro: false, macMaestro: false });
    expect(needsOf([{ framework: 'flutter' }])).toEqual({ flutter: true, macFlutter: false, macPods: false, maestro: false, macMaestro: false });
  });

  it('needs Maestro only for a project whose apps have device tests', () => {
    expect(needsOf([{ framework: 'expo', tests: 'client/.maestro' }]).maestro).toBe(true);
    expect(needsOf([{ framework: 'expo' }]).maestro).toBe(false);
    // On the Mac only when the tested app has an iOS side, whose simulators the tests run on.
    expect(needsOf([{ framework: 'expo', tests: 'client/.maestro' }]).macMaestro).toBe(false);
    expect(needsOf([{ framework: 'expo', ios: {}, tests: 'client/.maestro' }]).macMaestro).toBe(true);
  });

  it('needs CocoaPods for an Expo, React Native or Flutter iOS app, never a native one', () => {
    expect(needsOf([{ framework: 'expo', ios: {} }]).macPods).toBe(true);
    expect(needsOf([{ framework: 'react-native', ios: {} }]).macPods).toBe(true);
    expect(needsOf([{ framework: 'ios', ios: {} }, { framework: 'android' }]).macPods).toBe(false);
  });

  it('is missing when the project needs it, and only noted when not', () => {
    expect(toolCheck('local', 'flutter', '3.38.1', false)).toEqual({ machine: 'local', id: 'flutter', status: 'ok', value: '3.38.1' });
    expect(toolCheck('local', 'flutter', undefined, true)).toEqual({ machine: 'local', id: 'flutter', status: 'missing' });
    expect(toolCheck('mac', 'macFlutter', undefined, false)).toEqual({ machine: 'mac', id: 'macFlutter', status: 'optional' });
    // Ran, but said no version it could read: still there.
    expect(toolCheck('local', 'git', '', true)).toEqual({ machine: 'local', id: 'git', status: 'ok' });
  });

  it('reads each tool’s version, and nothing from one that failed', () => {
    expect(versionIn('git', 0, 'git version 2.51.0.windows.1\n')).toBe('2.51.0.windows.1');
    expect(versionIn('node', 0, 'v22.20.0\r\n')).toBe('22.20.0');
    expect(versionIn('gh', 0, 'gh version 2.81.0 (2025-10-01)\nhttps://github.com/cli/cli/releases/tag/v2.81.0\n')).toBe('2.81.0');
    expect(versionIn('pods', 0, '1.16.2\n')).toBe('1.16.2');
    expect(versionIn('flutter', 0, 'A new version of Flutter is available!\n{\n  "frameworkVersion": "3.38.1",\n  "channel": "stable"\n}\n')).toBe('3.38.1');
    expect(versionIn('flutter', 0, 'Flutter 3.38.1 • channel stable')).toBe('3.38.1');
    expect(versionIn('flutter', 1, "'flutter' is not recognized as an internal or external command")).toBeUndefined();
    expect(versionIn('pods', 127, 'sh: pod: command not found')).toBeUndefined();
  });
});
