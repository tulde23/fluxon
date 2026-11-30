import { describe, expect, it } from 'vitest';

import { projectPlatforms } from '../src/modules/builds/ProjectRecipes.tsx';

const app = (android: boolean) => ({
  key: 'phone',
  framework: 'expo',
  ...(android ? { android: { id: 'app.example', signer: 'local' as const, storeNumbers: false } } : {}),
});

const recipe = (platform: 'ios' | 'android') => ({ name: `${platform} thing`, run: 'make', platform });

describe('the Builds platform tabs', () => {
  it('offers iOS then Android when the project builds both', () => {
    expect(projectPlatforms({ apps: [app(true)], recipes: [recipe('ios')] }, false)).toEqual(['ios', 'android']);
  });

  it('has one tab for a project that builds one platform', () => {
    expect(projectPlatforms({ apps: [app(true)], recipes: [] }, false)).toEqual(['android']);
    expect(projectPlatforms({ apps: [app(false)], recipes: [recipe('ios')] }, false)).toEqual(['ios']);
  });

  it('counts an Android recipe even with no Android app', () => {
    expect(projectPlatforms({ apps: [], recipes: [recipe('android')] }, false)).toEqual(['android']);
  });

  it("gives both to a project with orb, whose recipes cover both", () => {
    expect(projectPlatforms({ apps: [], recipes: [] }, true)).toEqual(['ios', 'android']);
  });

  it('has no tabs with nothing to run, or before anything is known', () => {
    expect(projectPlatforms({ apps: [app(false)], recipes: [] }, false)).toEqual([]);
    expect(projectPlatforms(null, null)).toEqual([]);
  });
});
