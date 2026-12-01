import { describe, expect, it } from 'vitest';

import settings from '../locales/en-US/settings.json';
import { KeyTestSteps, parseKeyTest } from '../src/project/keyTest.ts';
import { createT } from '../src/shared/i18n.ts';

describe('a key test', () => {
  it("reads key-check.cjs's steps and skips anything else", () => {
    const out = [
      'keylo: reading 3 secrets',
      '{"step":"read","ok":true}',
      '{"step":"keystore","ok":false,"detail":"keystore password was incorrect"}',
      '{"step":"nonsense","ok":true}',
      '{not json',
    ].join('\r\n');

    expect(parseKeyTest(out)).toEqual([
      { step: 'read', ok: true },
      { step: 'keystore', ok: false, detail: 'keystore password was incorrect' },
    ]);
  });

  it('has words for every step, worked or not', () => {
    const t = createT(settings);

    for (const step of KeyTestSteps) {
      for (const outcome of ['ok', 'bad'] as const) {
        const words = t(`keylo.test.steps.${step}.${outcome}` as 'keylo.test.steps.read.ok', { detail: 'x' });

        expect(words.length).toBeGreaterThan(0);
        expect(words).not.toContain('{{');
      }
    }
  });
});
