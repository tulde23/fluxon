import { describe, expect, it } from 'vitest';

import { keyloCheck } from '../src/modules/doctor/service.ts';

describe('Doctor’s Keylo check', () => {
  it('shows the version of a Keylo new enough', () => {
    expect(keyloCheck({ ok: true, path: 'keylo', version: '2.5.1' })).toEqual({ machine: 'local', id: 'keylo', status: 'ok', value: '2.5.1' });
  });

  it('counts too old a Keylo as missing, with its version', () => {
    expect(keyloCheck({ ok: false, old: { path: 'keylo', version: '2.3.31' } })).toEqual({ machine: 'local', id: 'keylo', status: 'missing', value: '2.3.31' });
  });

  it('is missing when there is no Keylo', () => {
    expect(keyloCheck({ ok: false })).toEqual({ machine: 'local', id: 'keylo', status: 'missing' });
  });
});
