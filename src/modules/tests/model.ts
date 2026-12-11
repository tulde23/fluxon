/**
 * What the Tests tab works out from its runs (2026-12-10), free of React and Node so it can
 * be tested on its own: runs grouped into the batches the Run view shows, each flow's mark on
 * a device and its last ten, the flows History calls flaky or failing and why, and a running
 * lane's progress read from Maestro's console lines.
 */
import { flakiness, type RunCase, type TestRun } from './api.ts';

/** A flow's result in a cell, a lane or a trail bar. */
export type Mark = 'passed' | 'failed' | 'flaky' | 'running' | 'notRun';

/** What kind of device a run was on, from its serial: what the board colours a device by. */
export type DeviceKindName = 'emulator' | 'phone' | 'simulator';

export function kindOfRun(run: Pick<TestRun, 'platform' | 'serial'>): DeviceKindName {
  return run.platform === 'ios' ? 'simulator' : /^emulator-\d+$/.test(run.serial) ? 'emulator' : 'phone';
}

export function caseMark(found: RunCase | undefined): Mark {
  return !found ? 'notRun' : found.ok ? (found.flaky ? 'flaky' : 'passed') : 'failed';
}

/** The runs started together: one per device, the Run view's lanes. A run started alone is a batch of its own. */
export interface Batch {
  readonly id: string;
  readonly app: string;
  readonly runs: readonly TestRun[];
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly from: 'window' | 'cli';
  readonly commit?: string;
  readonly flows?: readonly string[];
  readonly tags?: readonly string[];
  readonly running: boolean;
}

/** Runs into batches, newest first; each batch's runs in the order they started. */
export function batchesOf(runs: readonly TestRun[]): Batch[] {
  const groups = new Map<string, TestRun[]>();

  for (const run of runs) {
    const key = run.batch ?? run.id;
    const group = groups.get(key) ?? [];

    group.push(run);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .map(([id, group]): Batch => {
      const sorted = [...group].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      const first = sorted[0]!;
      const running = sorted.some((run) => run.status === 'running');
      const ends = sorted.map((run) => run.endedAt).filter((end): end is string => end !== undefined).sort();
      const commit = sorted.find((run) => run.commit)?.commit;

      return {
        id,
        app: first.app,
        runs: sorted,
        startedAt: first.startedAt,
        ...(!running && ends.length > 0 ? { endedAt: ends.at(-1)! } : {}),
        from: first.from,
        ...(commit ? { commit } : {}),
        ...(first.flows ? { flows: first.flows } : {}),
        ...(first.tags ? { tags: first.tags } : {}),
        running,
      };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** How many flows passed, failed, were flaky, and how many lanes still run. */
export function batchCounts(batch: Pick<Batch, 'runs'>): { passed: number; failed: number; flaky: number; running: number } {
  const cases = batch.runs.flatMap((run) => run.cases);

  return {
    passed: cases.filter((found) => found.ok && !found.flaky).length,
    failed: cases.filter((found) => !found.ok).length,
    flaky: cases.filter((found) => found.ok && found.flaky).length,
    running: batch.runs.filter((run) => run.status === 'running').length,
  };
}

/** How long a batch or run took, in seconds; undefined while it runs or when it never said. */
export function tookSeconds(from: string, to: string | undefined): number | undefined {
  if (!to) {
    return undefined;
  }

  const ms = Date.parse(to) - Date.parse(from);

  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : undefined;
}

/** `6m 40s`, `14s`. */
export function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);

  return minutes > 0 ? `${minutes}m ${String(rest).padStart(2, '0')}s` : `${rest}s`;
}

/** A flow's newest result on a device, and the run it came from (runs newest first). */
export function latestOn(runs: readonly TestRun[], flow: string, serial: string): { readonly run: TestRun; readonly found: RunCase } | undefined {
  for (const run of runs) {
    if (run.serial !== serial) {
      continue;
    }

    const found = run.cases.find((each) => each.name === flow);

    if (found) {
      return { run, found };
    }
  }

  return undefined;
}

/** One device's newest result for a flow, as the Last run column lists them. */
export interface DeviceResult {
  readonly serial: string;
  readonly device: string;
  readonly mark: Exclude<Mark, 'running' | 'notRun'>;
  readonly runId: string;
}

/**
 * A flow's newest result on every device that has run it (2026-12-11), worst first (failed,
 * flaky, passed), for the flows table's one Last run column, which replaced a column per device.
 */
export function lastResults(runs: readonly TestRun[], flow: string): DeviceResult[] {
  const seen = new Set<string>();
  const found: DeviceResult[] = [];

  for (const run of runs) {
    if (seen.has(run.serial)) {
      continue;
    }

    const result = run.cases.find((each) => each.name === flow);

    if (!result) {
      continue;
    }

    seen.add(run.serial);

    const mark = caseMark(result);

    if (mark !== 'running' && mark !== 'notRun') {
      found.push({ serial: run.serial, device: run.deviceName ?? run.serial, mark, runId: run.id });
    }
  }

  const order = { failed: 0, flaky: 1, passed: 2 } as const;

  return found.sort((a, b) => order[a.mark] - order[b.mark]);
}

/** A flow's last `count` results anywhere, oldest first, as the trail draws them (runs newest first). */
export function trail(runs: readonly TestRun[], flow: string, count = 10): Mark[] {
  const marks: Mark[] = [];

  for (const run of runs) {
    const found = run.cases.find((each) => each.name === flow);

    if (found) {
      marks.push(caseMark(found));
    }

    if (marks.length === count) {
      break;
    }
  }

  return marks.reverse();
}

/** Why History lists a flow. */
export interface FlakyFlow {
  readonly flow: string;

  /** Flaky (passed and failed on one commit and device, or only on a retry); failing since a run; or failing for the first time today. */
  readonly kind: 'flaky' | 'failing' | 'newFailure';

  /** For flaky: in how many of its last ten it wasn't a clean pass. */
  readonly unsteady: number;
  readonly of: number;

  /** For failing: when the run of failures began. */
  readonly since?: string;

  /** Where it goes wrong: on one device only, or mostly on one kind. */
  readonly onlyDevice?: string;
  readonly mostlyKind?: DeviceKindName;

  readonly trail: readonly Mark[];

  /** Its failures all gave the same message: Maestro's word on the step. */
  readonly sameStep?: string;

  /** How many passes came right before the failures began, and the commit they began on. */
  readonly passesBefore?: number;
  readonly failingCommit?: string;

  /** The newest commit it passed on: what Compare with last pass compares against. */
  readonly lastPass?: string;
}

/**
 * The flows History lists (runs newest first): flaky ones by `flakiness`, failing ones whose
 * newest result failed. A failure that began today after passes is new; one that has gone on
 * longer is failing since its first failed run.
 */
export function flakyFlows(runs: readonly TestRun[], now: Date = new Date()): FlakyFlow[] {
  const names = [...new Set(runs.flatMap((run) => run.cases.map((found) => found.name)))];
  const today = now.toISOString().slice(0, 10);
  const found: FlakyFlow[] = [];

  for (const flow of names) {
    const judged = flakiness(runs, flow);

    if (judged !== 'flaky' && judged !== 'failing') {
      continue;
    }

    const results = runs.flatMap((run) => run.cases.filter((each) => each.name === flow).map((each) => ({ run, each })));
    const bad = results.filter(({ each }) => !each.ok || each.flaky);
    const failures = results.filter(({ each }) => !each.ok);
    const last10 = results.slice(0, 10);

    // Where: one device only, else the kind most of the bad results were on.
    const badSerials = new Set(bad.map(({ run }) => run.serial));
    const allSerials = new Set(results.map(({ run }) => run.serial));
    const onlyDevice = badSerials.size === 1 && allSerials.size > 1 ? (bad[0]!.run.deviceName ?? bad[0]!.run.serial) : undefined;
    const kinds = new Map<DeviceKindName, number>();

    for (const { run } of bad) {
      kinds.set(kindOfRun(run), (kinds.get(kindOfRun(run)) ?? 0) + 1);
    }

    const [topKind, topCount] = [...kinds.entries()].sort((a, b) => b[1] - a[1])[0] ?? [undefined, 0];
    const mostlyKind = !onlyDevice && topKind && topCount * 2 > bad.length && kinds.size > 1 ? topKind : undefined;

    const messages = new Set(failures.map(({ each }) => each.message ?? ''));
    const sameStep = failures.length >= 2 && messages.size === 1 && [...messages][0] ? [...messages][0] : undefined;

    // The streak of failures at the newest end, and what came before it.
    const streak: typeof results = [];

    for (const result of results) {
      if (result.each.ok) {
        break;
      }

      streak.push(result);
    }

    const beforeStreak = results.slice(streak.length);
    let passesBefore = 0;

    for (const { each } of beforeStreak) {
      if (!each.ok) {
        break;
      }

      passesBefore += 1;
    }

    const lastPass = results.find(({ each }) => each.ok)?.run.commit;
    const firstFailure = streak.at(-1);
    const since = firstFailure?.run.startedAt;
    const kind = judged === 'flaky' ? 'flaky' : since && since.slice(0, 10) === today && passesBefore > 0 ? 'newFailure' : 'failing';

    found.push({
      flow,
      kind,
      unsteady: last10.filter(({ each }) => !each.ok || each.flaky).length,
      of: last10.length,
      ...(kind !== 'flaky' && since ? { since } : {}),
      ...(onlyDevice ? { onlyDevice } : {}),
      ...(mostlyKind ? { mostlyKind } : {}),
      trail: trail(runs, flow),
      ...(sameStep ? { sameStep } : {}),
      ...(kind !== 'flaky' && passesBefore > 0 ? { passesBefore } : {}),
      ...(kind !== 'flaky' && firstFailure?.run.commit ? { failingCommit: firstFailure.run.commit } : {}),
      ...(lastPass ? { lastPass } : {}),
    });
  }

  // Failing first, newest failure first; then flaky by how unsteady.
  const rank = { newFailure: 0, failing: 1, flaky: 2 } as const;

  return found.sort((a, b) => rank[a.kind] - rank[b.kind] || b.unsteady - a.unsteady);
}

/** One flow in a running lane. */
export interface LaneFlow {
  readonly name: string;
  readonly state: Mark | 'waiting';
  readonly seconds?: number;

  /** The failure's message, or the step it's on while running. */
  readonly note?: string;
  readonly retried?: boolean;
}

const Ansi = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Maestro's per-flow results when it runs several: `[Passed] name (12s)`, `[Failed] name (9s) (why)`. */
const FlowResult = /^\s*\[(Passed|Failed|Skipped|Warning)\]\s+(.+?)\s+\((\d+(?:\.\d+)?)\s*(ms|s|m)\)(?:\s+\((.*)\))?\s*$/;

/** fluxon's own closing lines (maestro.ts `testLines`). */
const FluxonResult = /^fluxon: (passed on retry|passed|FAILED) (.+?)(?: \((\d+(?:\.\d+)?) s\))?(?:: (.*))?$/;

/** The flow Maestro has started: ` > Flow name` or `> Flow: name`. */
const FlowStart = /^\s*>\s*Flow:?\s+(.+?)\s*$/;

/** A command as Maestro prints it: `Tap on "Sign in"... COMPLETED`. */
const Command = /^\s*(.+?)(?:\.{3})?\s+(COMPLETED|RUNNING|FAILED|WARNED|SKIPPED|PENDING)\s*$/;

/**
 * A running lane's flows from its log: each flow's result as Maestro or fluxon says it, and
 * for the one running, its newest step. `names` are the flows the run was asked for, in
 * order; a flow the log names that isn't among them is added (a tag run names none up front).
 */
export function parseProgress(lines: readonly string[], names: readonly string[]): { readonly flows: readonly LaneFlow[]; readonly done: number } {
  const order = [...names];
  const state = new Map<string, LaneFlow>();
  let current: string | undefined;
  let retrying = false;

  const put = (name: string, flow: Omit<LaneFlow, 'name'>) => {
    if (!order.includes(name)) {
      order.push(name);
    }

    state.set(name, { name, ...flow });
  };

  for (const raw of lines) {
    const line = raw.replace(Ansi, '');

    if (/^fluxon: retrying/.test(line)) {
      retrying = true;
      continue;
    }

    const fluxon = FluxonResult.exec(line);

    if (fluxon) {
      const [, word, name, secs, why] = fluxon;

      put(name!, {
        state: word === 'FAILED' ? 'failed' : word === 'passed on retry' ? 'flaky' : 'passed',
        ...(secs ? { seconds: Number(secs) } : {}),
        ...(why ? { note: why } : {}),
        ...(word === 'passed on retry' ? { retried: true } : {}),
      });
      continue;
    }

    const result = FlowResult.exec(line);

    if (result) {
      const [, word, name, amount, unit, why] = result;
      const seconds = unit === 'ms' ? Number(amount) / 1000 : unit === 'm' ? Number(amount) * 60 : Number(amount);
      const before = state.get(name!);
      const passed = word === 'Passed' || word === 'Warning';

      put(name!, {
        state: passed ? (retrying && before?.state === 'failed' ? 'flaky' : 'passed') : word === 'Skipped' ? 'notRun' : 'failed',
        seconds,
        ...(why ? { note: why } : before?.note && !passed ? { note: before.note } : {}),
        ...(retrying && before?.state === 'failed' ? { retried: true } : {}),
      });
      current = current === name ? undefined : current;
      continue;
    }

    const start = FlowStart.exec(line);

    if (start) {
      current = start[1]!;

      const before = state.get(current);

      if (!before || before.state === 'waiting' || (retrying && before.state === 'failed')) {
        put(current, { state: 'running', ...(retrying ? { retried: true } : {}) });
      }

      continue;
    }

    const command = current ? Command.exec(line) : null;

    if (command && current) {
      const before = state.get(current);

      if (before?.state === 'running') {
        put(current, { ...before, note: command[1]! });
      }
    }
  }

  const flows = order.map((name) => state.get(name) ?? { name, state: 'waiting' as const });

  return { flows, done: flows.filter((flow) => flow.state !== 'waiting' && flow.state !== 'running').length };
}
