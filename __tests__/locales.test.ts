import { describe, expect, it } from 'vitest';

import common from '../locales/en-US/common.json';
import doctor from '../locales/en-US/doctor.json';
import settings from '../locales/en-US/settings.json';
import type { CheckId } from '../src/modules/doctor/api.ts';
import { checkWords, sourceWords } from '../src/modules/settings/words.ts';
import { createT } from '../src/shared/i18n.ts';
import { type SettingCheckStatus, SettingKeys, type SettingSource } from '../src/shared/settings.ts';
import type { DeviceKind, DeviceState } from '../src/shared/types.ts';

/*
 * Every value the engine can send has words. The views' typed keys already insist on
 * this for what they spell out; these lists are what the engine produces, so a new
 * check id or state added there fails here first.
 */
const Checks: readonly CheckId[] = ['adb', 'emulator', 'avds', 'keylo', 'git', 'node', 'gh', 'flutter', 'ssh', 'xcode', 'simulators', 'macAdb', 'macRepo', 'macFlutter', 'macPods'];
const Kinds: readonly DeviceKind[] = ['emulator', 'simulator', 'physical'];
const States: readonly DeviceState[] = ['running', 'shutdown', 'booting', 'offline', 'unauthorized'];
const CheckStatuses: readonly SettingCheckStatus[] = ['ok', 'empty', 'notAbsolute', 'notFound', 'unsafe', 'unreachable'];
const Sources: readonly SettingSource[] = ['project', 'env', 'setting', 'default'];

describe('locales/en-US', () => {
  it('has a label and a hint for every check', () => {
    for (const id of Checks) {
      expect(doctor.checks[id].label.length).toBeGreaterThan(0);
      expect(doctor.checks[id].hint.length).toBeGreaterThan(0);
    }
  });

  it('names every kind and state', () => {
    expect(Object.keys(common.kind).sort()).toEqual([...Kinds].sort());
    expect(Object.keys(common.state).sort()).toEqual([...States].sort());
  });

  it('words every setting, source and check result', () => {
    const t = createT(settings);

    for (const key of SettingKeys) {
      expect(t(`keys.${key}.label`).length).toBeGreaterThan(0);
      expect(t(`keys.${key}.hint`).length).toBeGreaterThan(0);

      for (const status of CheckStatuses) {
        expect(checkWords(t, { key, status, detail: 'Connection refused' }).length).toBeGreaterThan(0);
      }

      for (const source of Sources) {
        expect(sourceWords(t, { key, value: 'x', source, envName: 'ANDROID_HOME' })).not.toContain('{{');
      }
    }
  });
});
