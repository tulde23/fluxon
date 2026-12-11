import { describe, expect, it } from 'vitest';

import { failureReason } from '../src/modules/builds/failure.ts';

describe('why a build failed', () => {
  it("takes Gradle's What went wrong block, up to Try", () => {
    const log = [
      'fluxon: gradle',
      '> Task :app:compileReleaseKotlin FAILED',
      '',
      'FAILURE: Build failed with an exception.',
      '',
      '* What went wrong:',
      "Execution failed for task ':app:compileReleaseKotlin'.",
      '> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers$GradleKotlinCompilerWorkAction',
      '   > Compilation error. See log for more details',
      '',
      '* Try:',
      '> Run with --stacktrace option to get the stack trace.',
      'BUILD FAILED in 41s',
    ];

    expect(failureReason(log)).toEqual({
      headline: "Execution failed for task ':app:compileReleaseKotlin'.",
      details: ['> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers$GradleKotlinCompilerWorkAction', '> Compilation error. See log for more details'],
      step: 'gradle',
    });
  });

  it("takes Xcode's compiler errors, not the line that says the archive failed", () => {
    const log = [
      'fluxon: archive',
      'CompileSwift normal arm64 /Users/me/orbit/ios/Orbit/AppDelegate.swift (in target \'Orbit\' from project \'Orbit\')',
      "    cd /Users/me/orbit/ios",
      "/Users/me/orbit/ios/Orbit/AppDelegate.swift:42:7: error: cannot find 'RCTBridge' in scope",
      "/Users/me/orbit/ios/Orbit/AppDelegate.swift:42:7: error: cannot find 'RCTBridge' in scope",
      '** ARCHIVE FAILED **',
    ];
    const reason = failureReason(log);

    expect(reason?.headline).toBe("/Users/me/orbit/ios/Orbit/AppDelegate.swift:42:7: error: cannot find 'RCTBridge' in scope");
    expect(reason?.details).toEqual([]);
    expect(reason?.step).toBe('archive');
    expect(reason?.guess).toBeUndefined();
  });

  it("puts a store's refusal first, whatever else the log says", () => {
    const log = [
      'fluxon: upload',
      'error: exportArchive: something minor',
      'ERROR ITMS-90189: "Redundant Binary Upload. You\'ve already uploaded a build with build number \'89\' for version number \'1.0.1\'."',
      'fluxon: the upload failed',
    ];

    expect(failureReason(log)?.headline).toBe('ERROR ITMS-90189: "Redundant Binary Upload. You\'ve already uploaded a build with build number \'89\' for version number \'1.0.1\'."');
    expect(failureReason(['Play refused: APK specifies a version code that has already been used.'])?.headline).toBe('Play refused: APK specifies a version code that has already been used.');
  });

  it('falls back to the last lines, said to be a guess, and strips colour codes', () => {
    const reason = failureReason(['fluxon: prebuild', 'Installing pods', '\u001b[31mSomething odd happened\u001b[0m', '']);

    expect(reason).toEqual({ headline: 'Something odd happened', details: ['fluxon: prebuild', 'Installing pods'], step: 'prebuild', guess: true });
    expect(failureReason([])).toBeUndefined();
  });

  it('cuts a screen-wide line down', () => {
    const reason = failureReason([`error: ${'x'.repeat(1000)}`]);

    expect(reason?.headline.length).toBeLessThanOrEqual(300);
  });
});
