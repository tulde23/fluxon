/**
 * What the Tests tab's screens share: its words, its times, how a device is named by kind,
 * and which flows a run was asked for.
 */
import testsText from '../../../locales/en-US/tests.json';
import { createT } from '../../shared/i18n.ts';
import type { Device } from '../../shared/types.ts';
import type { Job } from '../builds/api.ts';
import type { Suite, TestRun } from './api.ts';
import { kindOfRun, type Mark } from './model.ts';

export const t = createT(testsText);

/** A run's recording stays this long unless kept (engine/captures.ts `KeepDays`). */
export const KeepDays = 14;

/** The most of a run's log the tab keeps; Builds keeps the same job too. */
export const MaxLogLines = 5_000;

export const MarkGlyph: Record<Mark | 'waiting', string> = { passed: '✓', failed: '✗', flaky: '~', running: '▸', notRun: '–', waiting: '·' };

const pad = (value: number) => String(value).padStart(2, '0');

/** `10:14`, on this PC's clock. */
export function clock(iso: string): string {
  const date = new Date(iso);

  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `Today 10:14`, `Yesterday 17:52`, `Dec 8 16:40`. */
export function whenWords(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const day = (value: Date) => value.toDateString();
  const yesterday = new Date(now);

  yesterday.setDate(now.getDate() - 1);

  if (day(date) === day(now)) {
    return t('history.today', { time: clock(iso) });
  }

  if (day(date) === day(yesterday)) {
    return t('history.yesterday', { time: clock(iso) });
  }

  return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${clock(iso)}`;
}

/** `Dec 8`. */
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** `0:44`. */
export function minutesSeconds(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));

  return `${Math.floor(whole / 60)}:${pad(whole % 60)}`;
}

/** The colour a device's kind is drawn in: Android green, Apple blue, a physical device amber. */
export type KindTone = 'android' | 'apple' | 'warn';

/** A device as the board names it: `emulator`, `phone · USB`, `watch · Wi-Fi`, `simulator · Mac`. */
export function deviceKind(device: Pick<Device, 'kind' | 'platform' | 'formFactor' | 'address'>): { readonly word: string; readonly tone: KindTone } {
  if (device.kind === 'emulator') {
    return { word: t('kinds.emulator'), tone: 'android' };
  }

  if (device.kind === 'simulator') {
    return { word: t('kinds.simulator'), tone: 'apple' };
  }

  if (device.platform === 'ios') {
    return { word: t('kinds.phone'), tone: 'warn' };
  }

  // A device adb reaches over the network: `ip:port`, or the name discovery connects it under.
  const wifi = device.address !== undefined && (device.address.includes(':') || device.address.includes('._adb-tls'));
  const watch = device.formFactor === 'watch';

  return { word: t(watch ? (wifi ? 'kinds.watchWifi' : 'kinds.watchUsb') : wifi ? 'kinds.phoneWifi' : 'kinds.phoneUsb'), tone: 'warn' };
}

/** A run's device by kind, from its serial alone (History has no device to ask). */
export function runKind(run: Pick<TestRun, 'platform' | 'serial'>): { readonly word: string; readonly tone: KindTone } {
  const kind = kindOfRun(run);

  return kind === 'emulator' ? { word: t('kinds.emulator'), tone: 'android' } : kind === 'simulator' ? { word: t('kinds.simulatorShort'), tone: 'apple' } : { word: t('kinds.phone'), tone: 'warn' };
}

/** The flows a run was asked for, by name, in the suite's order: by file, by tag, or all. */
export function flowNamesOf(run: Pick<TestRun, 'flows' | 'tags' | 'cases'>, suite: Suite | undefined): string[] {
  if (!suite) {
    return run.cases.map((found) => found.name);
  }

  const chosen = run.flows
    ? suite.flows.filter((flow) => run.flows!.includes(flow.file))
    : run.tags
      ? suite.flows.filter((flow) => flow.tags.some((tag) => run.tags!.includes(tag)))
      : suite.flows;

  const names = chosen.map((flow) => flow.name);

  // A flow the report names that the suite doesn't (renamed since) still shows.
  return [...names, ...run.cases.map((found) => found.name).filter((name) => !names.includes(name))];
}

/** A job's run as History keeps it, while it's still only a job (running, or not yet re-read). */
export function runOfJob(job: Job, devices: readonly Device[]): TestRun | undefined {
  if (job.run?.kind !== 'test') {
    return undefined;
  }

  const serial = job.run.device;

  return {
    id: job.id,
    job: job.id,
    app: job.run.app ?? '?',
    serial,
    platform: job.run.platform === 'ios' ? 'ios' : 'android',
    deviceName: job.run.name ?? devices.find((device) => device.address === serial)?.name,
    ...(job.run.flows ? { flows: job.run.flows } : job.run.flow ? { flows: [job.run.flow] } : {}),
    ...(job.run.tags ? { tags: job.run.tags } : {}),
    from: 'window',
    status: job.status === 'running' ? 'running' : job.status === 'succeeded' ? 'succeeded' : job.status === 'cancelled' ? 'cancelled' : 'failed',
    startedAt: job.startedAt,
    ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    cases: job.tests?.cases ?? [],
    recording: job.tests?.recording === true,
    ...(job.run.batch ? { batch: job.run.batch } : {}),
    ...(job.run.stepShots ? { stepShots: true } : {}),
  };
}

/** A new batch's id: the moment and a little chance, nothing a path could misread. */
export const newBatchId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
