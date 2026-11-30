import { spawn } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { onFinished } from '../src/engine/exec.ts';

const finished = (script: string, drainMs?: number) =>
  new Promise<{ code: number; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['-e', script], { windowsHide: true });

    child.stdout.resume();
    child.stderr.resume();
    onFinished(child, (code) => resolve({ code, ms: Date.now() - started }), drainMs);
  });

describe('onFinished', () => {
  it('reports the exit code of a process that closes normally', async () => {
    expect((await finished('process.exit(3)')).code).toBe(3);
  });

  // What gradlew does: the daemon it starts keeps the pipes and outlives it.
  it('finishes when a descendant still holds the pipes', async () => {
    const orphan = `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: true, windowsHide: true }).unref(); setTimeout(() => process.exit(0), 200);`;
    const result = await finished(orphan, 300);

    expect(result.code).toBe(0);
    expect(result.ms).toBeLessThan(5_000);
  });
});
