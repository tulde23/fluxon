import { describe, expect, it } from 'vitest';

import { buildWords } from '../src/modules/builds/buildCli.ts';

/*
 * `fluxon build [app] <platform> <variant>` (2026-12-04): looking for the word `android`
 * read an app called android, as Tauri's Android project is, as the platform.
 */
describe('build [app] <platform> <variant>', () => {
  it('reads the words by position, so an app may be called android or ios', () => {
    expect(buildWords(['android', 'android', 'debug'])).toEqual({ app: 'android', platform: 'android', variant: 'debug' });
    expect(buildWords(['ios', 'android', 'release'])).toEqual({ app: 'ios', platform: 'android', variant: 'release' });
    expect(buildWords(['android', 'ios', 'simulator'])).toEqual({ app: 'android', platform: 'ios', variant: 'simulator' });
    expect(buildWords(['ios', 'ios', 'testflight'])).toEqual({ app: 'ios', platform: 'ios', variant: 'testflight' });
  });

  it('leaves the app out when there are two words', () => {
    expect(buildWords(['android', 'bundle'])).toEqual({ platform: 'android', variant: 'bundle' });
    expect(buildWords(['ios', 'simulator-release'])).toEqual({ platform: 'ios', variant: 'simulator-release' });
    expect(buildWords(['phone', 'android', 'debug'])).toEqual({ app: 'phone', platform: 'android', variant: 'debug' });
  });

  it('refuses anything else', () => {
    expect(buildWords(['android'])).toBeUndefined();
    expect(buildWords(['android', 'simulator'])).toBeUndefined();
    expect(buildWords(['ios', 'debug'])).toBeUndefined();
    expect(buildWords(['android', 'debug', 'android'])).toBeUndefined();
    expect(buildWords(['a', 'b', 'android', 'debug'])).toBeUndefined();
    expect(buildWords(['web', 'debug'])).toBeUndefined();
  });
});
