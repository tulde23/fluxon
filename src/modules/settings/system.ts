/**
 * This PC's CPU and memory, for the status bar's monitor (2026-12-11). Each reading is the
 * busy share since the one before (os.cpus() times), so the first after a while covers that
 * while; the window asks every two seconds while it is shown. Fluxon's own share is Electron's
 * app metrics summed over its processes.
 */
import { cpus, freemem, totalmem } from 'node:os';

import { app } from 'electron';

import { runShellOnMac, text } from '../../engine/exec.ts';
import { type MacSample, MacStatsScript, parseMacStats } from '../../engine/macStats.ts';
import { cpuBusy } from '../../project/macAndroid.ts';
import type { SystemSample } from './api.ts';

let last = cpus();

export function systemSample(): SystemSample {
  const now = cpus();
  const before = last;

  last = now;

  const metrics = app.getAppMetrics();
  // percentCPUUsage is of one core; the PC's share divides by every core.
  const fluxonCpu = metrics.reduce((sum, each) => sum + each.cpu.percentCPUUsage, 0) / 100 / Math.max(1, now.length);
  const fluxonMemory = metrics.reduce((sum, each) => sum + each.memory.workingSetSize, 0) * 1024;

  return {
    at: Date.now(),
    cpu: cpuBusy(before, now),
    cores: now.map((core, index) => cpuBusy(before[index] ? [before[index]!] : [], [core])),
    memoryUsed: totalmem() - freemem(),
    memoryTotal: totalmem(),
    fluxonCpu: Math.min(1, fluxonCpu),
    fluxonMemory,
  };
}

/** The Mac's CPU, memory and busiest processes (engine/macStats.ts): one ssh call, null when it doesn't answer. */
export async function macSystemSample(): Promise<MacSample | null> {
  const result = await runShellOnMac(MacStatsScript, { timeoutMs: 15_000 });

  return result.code === 0 ? (parseMacStats(text(result), Date.now()) ?? null) : null;
}
