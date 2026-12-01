/**
 * What Settings → Keys' Test found (2026-12-01): each step, in order, and whether it
 * worked. Steps come from key-check.cjs as JSON lines, or from keysService.ts itself for
 * App Store Connect and the Mac keychain. A detail is never a value: a date, an address,
 * a package or bundle id, a host, or a service's refusal.
 */
export const KeyTestSteps = ['read', 'keytool', 'keystore', 'alias', 'keyPassword', 'keyPasswordMatch', 'serviceAccount', 'token', 'playApp', 'storeApp', 'mac', 'keychain'] as const;

export type KeyTestStep = (typeof KeyTestSteps)[number];

export interface KeyTestLine {
  readonly step: KeyTestStep;
  readonly ok: boolean;
  readonly detail?: string;
}

const known = new Set<string>(KeyTestSteps);

/** key-check.cjs's stdout as steps; any other line (keylo's own, a warning) is skipped. */
export function parseKeyTest(output: string): KeyTestLine[] {
  const lines: KeyTestLine[] = [];

  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();

    if (!line.startsWith('{')) {
      continue;
    }

    try {
      const value = JSON.parse(line) as { step?: unknown; ok?: unknown; detail?: unknown };

      if (typeof value.step === 'string' && known.has(value.step) && typeof value.ok === 'boolean') {
        lines.push({ step: value.step as KeyTestStep, ok: value.ok, ...(typeof value.detail === 'string' ? { detail: value.detail.slice(0, 300) } : {}) });
      }
    } catch {
      // Not ours.
    }
  }

  return lines;
}
