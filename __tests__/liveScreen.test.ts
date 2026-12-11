import { describe, expect, it } from 'vitest';

import { followedLane } from '../src/modules/tests/LiveScreen.tsx';

describe('the live screen follows', () => {
  it('the pinned lane while it runs, else the lane that moved last, else the first running', () => {
    expect(followedLane(['a', 'b'], 'b', 'a')).toBe('b');
    expect(followedLane(['a', 'b'], null, 'b')).toBe('b');
    expect(followedLane(['a', 'b'], 'gone', null)).toBe('a');
    expect(followedLane(['a'], null, 'finished')).toBe('a');
    expect(followedLane([], 'a', 'a')).toBeNull();
  });
});
