import { describe, expect, it } from 'vitest';

import { lineTone } from '../src/modules/builds/lineTone.ts';

// Every line here was copied out of a real log from 2026-09-29: the failed archive in
// /tmp/ios.log, a CocoaPods run over ssh, and a Wear build.
const tone = (line: string) => lineTone(line).tone;

describe('build log line tones', () => {
  it('marks errors, located or not', () => {
    expect(tone("/Users/me/orbit/client/ios/Orbit/AppDelegate.swift:12:5: error: cannot find 'X' in scope")).toBe('error');
    expect(tone('fatal error: virtual filesystem overlay file not found')).toBe('error');
    expect(tone("error: unable to rename temporary '/Users/me/…/REAKeyboardEventObserver-124a3863.o.tmp'")).toBe('error');
    expect(tone('** ARCHIVE FAILED **')).toBe('error');
    expect(tone('e: file:///watch/wear/app/src/main/Foo.kt:3:1 Unresolved reference')).toBe('error');
    expect(tone('FAILURE: Build failed with an exception.')).toBe('error');
    expect(tone('  ✖   xcodebuild archive failed.')).toBe('error');
  });

  it('marks warnings', () => {
    expect(tone('/Users/me/…/LayoutAnimationsUtils.h:90:34: warning: implicit conversion loses integer precision')).toBe('warning');
    expect(tone("warning: next compile won't be incremental; could not write dependency graph")).toBe('warning');
    expect(tone('    WARNING: CocoaPods requires your terminal to be using UTF-8 encoding.')).toBe('warning');
    expect(tone('[!] ExpoContacts has added 2 script phases. Please inspect before executing a build.')).toBe('warning');
  });

  it('marks outcomes that went well', () => {
    expect(tone('** ARCHIVE SUCCEEDED **')).toBe('success');
    expect(tone('BUILD SUCCESSFUL in 2s')).toBe('success');
    expect(tone('  ✔   Pods installed')).toBe('success');
    expect(tone('Pod installation complete! There are 127 dependencies from the Podfile and 126 total pods installed.')).toBe('success');
  });

  it("marks orb's notes", () => {
    expect(tone('  ℹ   Pods next: orb ios pods')).toBe('info');
  });

  it('dims the compiler command lines under a step, whatever flags they carry', () => {
    expect(tone('    cd /Users/me/development/orbit/client/ios/Pods')).toBe('noise');
    expect(tone('    Using response file: /Users/me/Library/Developer/Xcode/DerivedData/…')).toBe('noise');
    expect(tone('    /Applications/Xcode.app/…/clang -x c++ -Werror=return-type -fno-exceptions -o failed.o')).toBe('noise');
  });

  it('highlights the verb of a step and nothing else', () => {
    const xcode = 'CompileC /Users/me/Library/Developer/Xcode/DerivedData/Orbit/…/SharedTransitions.o';
    const gradle = '> Task :app:compileDebugKotlin UP-TO-DATE';

    expect(lineTone(xcode)).toEqual({ tone: 'step', head: 'CompileC'.length });
    expect(lineTone(gradle)).toEqual({ tone: 'step', head: '> Task :app:compileDebugKotlin'.length });
  });

  it('leaves prose alone', () => {
    expect(tone('In file included from /Users/me/…/SharedTransitions.cpp:4:')).toBe('plain');
    expect(tone('Command exit status: 1')).toBe('plain');
    expect(tone('1 warning generated.')).toBe('plain');
  });

  describe('an Android build', () => {
    it('marks the task that broke, and javac errors', () => {
      expect(tone('> Task :app:compileReleaseKotlin FAILED')).toBe('error');
      expect(tone('/client/android/app/src/main/java/app/stayorbit/MainApplication.java:14: error: cannot find symbol')).toBe('error');
    });

    it('marks javac and Gradle warnings', () => {
      expect(tone('/client/modules/orbit-motion/android/src/main/java/Foo.java:22: warning: [deprecation] getParcelableExtra')).toBe('warning');
      expect(tone('w: file:///client/modules/orbit-motion/android/src/main/java/OrbitLocationService.kt:88:13 Unused variable')).toBe('warning');
      expect(tone("Deprecated Gradle features were used in this build, making it incompatible with Gradle 9.0.")).toBe('warning');
    });

    it('dims the native compiler and javac notes', () => {
      expect(tone('C/C++: ninja: Entering directory `/client/node_modules/react-native-screens/android/.cxx/RelWithDebInfo/x86_64')).toBe('noise');
      expect(tone('Note: Some input files use or override a deprecated API.')).toBe('noise');
    });

    it('highlights the project and task names', () => {
      expect(lineTone('> Configure project :app')).toEqual({ tone: 'step', head: '> Configure project :app'.length });
      expect(lineTone('> Task :app:mergeReleaseResources UP-TO-DATE')).toEqual({ tone: 'step', head: '> Task :app:mergeReleaseResources'.length });
    });
  });
});
