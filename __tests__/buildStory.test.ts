import { describe, expect, it } from 'vitest';

import { stepName } from '../src/modules/builds/api.ts';
import { buildStory, readDiagnostic } from '../src/modules/builds/buildStory.ts';
import { appendLines, emptyLog, logOf } from '../src/modules/builds/consoleLog.ts';

const job = (status: 'running' | 'succeeded' | 'failed' = 'succeeded') => ({ status, startedAt: '2026-12-11T10:00:00.000Z', ...(status === 'running' ? {} : { endedAt: '2026-12-11T10:05:00.000Z' }) });

describe('a build log as a story', () => {
  it('reads steps, their milestones and what the build made', () => {
    const story = buildStory(
      logOf([
        'fluxon: version code',
        'fluxon: Play has 41; this build is 42',
        'fluxon: gradle',
        '> Task :app:compileReleaseKotlin',
        'BUILD SUCCESSFUL in 2m 3s',
        '412 actionable tasks: 80 executed, 332 up-to-date',
        'fluxon: built D:\\keylo\\app-release.apk',
        'fluxon: upload',
        '✔ Uploaded to internal',
      ]),
      job(),
    );

    expect(story.steps.map((step) => [step.name, step.status])).toEqual([
      ['version code', 'done'],
      ['gradle', 'done'],
      ['upload', 'done'],
    ]);
    expect(story.steps[0]!.milestones.map((each) => each.text)).toEqual(['Play has 41; this build is 42']);
    expect(story.steps[1]!.milestones.map((each) => [each.text, each.tone])).toEqual([
      ['BUILD SUCCESSFUL in 2m 3s', 'success'],
      ['412 actionable tasks: 80 executed, 332 up-to-date', 'success'],
      ['built D:\\keylo\\app-release.apk', 'success'],
    ]);
    expect(story.steps[2]!.milestones.map((each) => each.text)).toEqual(['Uploaded to internal']);
    expect(story.outputs).toEqual([{ path: 'D:\\keylo\\app-release.apk', index: 6 }]);
    expect(story.errors).toEqual([]);
  });

  it('makes Gradle\'s "What went wrong" one error, and marks the step it stopped in', () => {
    const story = buildStory(
      logOf([
        'fluxon: gradle',
        '> Task :app:compileReleaseKotlin FAILED',
        'e: file:///C:/app/src/Main.kt:12:5 Unresolved reference: foo',
        '',
        'FAILURE: Build failed with an exception.',
        '',
        '* What went wrong:',
        "Execution failed for task ':app:compileReleaseKotlin'.",
        '> Compilation error. See log for more details',
        '',
        '* Try:',
        '> Run with --stacktrace option to get the stack trace.',
        'BUILD FAILED in 40s',
      ]),
      job('failed'),
    );

    expect(story.steps.map((step) => step.status)).toEqual(['failed']);
    expect(story.steps[0]!.milestones.map((each) => [each.text, each.tone])).toEqual([[':app:compileReleaseKotlin FAILED', 'error']]);
    expect(story.errors.map((each) => [each.message, each.file, each.line, each.details])).toEqual([
      ['Unresolved reference: foo', 'C:/app/src/Main.kt', 12, []],
      ["Execution failed for task ':app:compileReleaseKotlin'.", undefined, undefined, ['> Compilation error. See log for more details']],
    ]);
    expect(story.errors.every((each) => each.step === 'gradle')).toBe(true);
  });

  it('counts an error printed twice once, with its source line, and keeps warnings apart', () => {
    const story = buildStory(
      logOf([
        'fluxon: archive',
        '/Users/me/app/ios/App/AppDelegate.swift:10:3: error: cannot find \'Foo\' in scope',
        '  Foo.start()',
        '  ^~~',
        '/Users/me/app/ios/App/View.swift:4:1: warning: unused variable',
        '** ARCHIVE FAILED **',
        'The following build commands failed:',
        '/Users/me/app/ios/App/AppDelegate.swift:10:3: error: cannot find \'Foo\' in scope',
      ]),
      job('failed'),
    );

    expect(story.errors).toHaveLength(1);
    expect(story.errors[0]).toMatchObject({ message: "cannot find 'Foo' in scope", line: 10, column: 3, count: 2, details: ['  Foo.start()', '  ^~~'] });
    expect(story.warnings.map((each) => each.message)).toEqual(['unused variable']);
    expect(story.steps[0]!.errors).toBe(1);
    expect(story.steps[0]!.warnings).toBe(1);
  });

  it('times the steps it watched arrive, and a running last step stays open', () => {
    let log = appendLines(emptyLog, ['fluxon: prebuild'], undefined, Date.parse('2026-12-11T10:00:01.000Z'));

    log = appendLines(log, ['fluxon: gradle'], undefined, Date.parse('2026-12-11T10:00:31.000Z'));

    const story = buildStory(log, job('running'));

    expect(story.steps.map((step) => [step.name, step.at && step.endAt ? step.endAt - step.at : undefined, step.status])).toEqual([
      ['prebuild', 30_000, 'done'],
      ['gradle', undefined, 'running'],
    ]);
  });

  it('reads across chunks, and a store\'s refusal is an error', () => {
    const filler = Array.from({ length: 600 }, (_, index) => `> Task :lib:task${index}`);
    const story = buildStory(logOf(['fluxon: gradle', ...filler, 'fluxon: upload', 'Play refused: APK specifies a version code that has already been used.']), job('failed'));

    expect(story.steps.map((step) => [step.name, step.index])).toEqual([
      ['gradle', 0],
      ['upload', 601],
    ]);
    expect(story.errors.map((each) => [each.message, each.step, each.index])).toEqual([['Play refused: APK specifies a version code that has already been used.', 'upload', 602]]);
  });

  it('reads a diagnostic\'s place in each tool\'s shape, and strips a bare prefix', () => {
    expect(readDiagnostic('src/Main.java:7: error: \';\' expected')).toEqual({ message: "';' expected", file: 'src/Main.java', line: 7 });
    expect(readDiagnostic('e: /app/Main.kt: (3, 9): Type mismatch')).toEqual({ message: 'Type mismatch', file: '/app/Main.kt', line: 3, column: 9 });
    expect(readDiagnostic('ERROR: Something broke')).toEqual({ message: 'Something broke' });
    expect(readDiagnostic('✖ Prebuild failed')).toEqual({ message: 'Prebuild failed' });
  });

  it('tells the Mac script\'s steps from its narration, which it prints the same way', () => {
    expect(['archive', 'check the archive', 'export', 'upload to App Store Connect', 'push the build number to main', 'hook beforeBuild'].map((each) => stepName(`fluxon: ${each}`))).toEqual([
      'archive',
      'check the archive',
      'export',
      'upload to App Store Connect',
      'push the build number to main',
      'hook beforeBuild',
    ].map((each) => each));
    expect(['fluxon: built /Users/me/App.ipa', 'fluxon: archived 0.1.0 (10)', 'fluxon: the upload failed', 'fluxon: up to date'].map(stepName)).toEqual([undefined, undefined, undefined, undefined]);
  });
});
