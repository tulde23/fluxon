/**
 * A build's log read as a story (2026-12-11): its steps with how long each took, the milestones
 * each reached, the errors and warnings it printed (deduplicated, with file and line where the
 * tool gave one), and the files it made. The console's Summary view draws it; Log is the raw lines.
 *
 * Where it comes from, all in lines Fluxon or the tools already print:
 *   - steps: Fluxon's own `fluxon: <label>` lines (and orb's `── label`), as `stepName` reads them;
 *   - milestones: Fluxon's other `fluxon: …` lines (its narration: built, archived, uploaded,
 *     pushed), the tools' success lines (`BUILD SUCCESSFUL`, `** ARCHIVE SUCCEEDED **`, ✔), Gradle's
 *     task count, and a Gradle task that FAILED;
 *   - problems: the lines `lineTone` paints red or amber, Gradle's "What went wrong" block as one,
 *     and a store's refusal; never the lines that only announce a failure.
 * Each chunk is read once (a full chunk never changes), so a running build costs only its new lines.
 * Pure and Node-free.
 */
import { stepName } from './api.ts';
import { ChunkLines, type ConsoleChunk, type ConsoleLog } from './consoleLog.ts';

export type StepStatus = 'done' | 'running' | 'failed' | 'cancelled';

export interface StoryMilestone {
  /** The line's place in the whole log (chunk seq × ChunkLines + offset), for Show in log. */
  readonly index: number;
  readonly text: string;
  readonly tone: 'success' | 'info' | 'error';
}

export interface StoryProblem {
  readonly index: number;
  readonly severity: 'error' | 'warning';

  /** What it says, without the tool's prefix or location. */
  readonly message: string;

  /** The file and line, when the tool named them. */
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;

  /** What the tool printed with it: Gradle's block, or a compiler's source line and caret. */
  readonly details: readonly string[];

  /** The step it was printed in. */
  readonly step?: string;

  /** How many times it was printed (xcodebuild repeats its errors in a summary at the end). */
  readonly count: number;
}

export interface StoryStep {
  /** Empty for what was printed before the first step. */
  readonly name: string;
  readonly index: number;

  /** When it started and ended (ms), where known: lines that arrived while the window watched. */
  readonly at?: number;
  readonly endAt?: number;
  readonly status: StepStatus;
  readonly milestones: readonly StoryMilestone[];
  readonly errors: number;
  readonly warnings: number;
}

export interface BuildStory {
  readonly steps: readonly StoryStep[];
  readonly errors: readonly StoryProblem[];
  readonly warnings: readonly StoryProblem[];
  readonly outputs: readonly { readonly path: string; readonly index: number }[];
}

/** The job's state, which says how its last step ended. */
export interface StoryJob {
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  readonly startedAt: string;
  readonly endedAt?: string;
}

/** The most milestones a step lists, and problems kept, so a pathological log stays readable. */
export const MaxMilestones = 8;
const MaxErrors = 60;
const MaxWarnings = 150;
const MaxDetails = 8;
const MaxWidth = 400;

/** Lines that only announce a failure: the problem is what they point at, never them. */
const Markers = [/^FAILURE: Build failed/, /^BUILD FAILED/, /\*\* [A-Z ]+FAILED \*\*/, /^\* Try:/, /^\* What went wrong:/, /^> Task \S+ FAILED$/];

/** A store saying no, in the words Fluxon's scripts and the stores print (as failure.ts reads them). */
const Refusals = [/(?:Play refused|couldn't reach Play): .+/, /ERROR ITMS-\d+: .+/, /^fluxon: the upload failed.*/, /Error uploading .+/, /^\*\*\* Error: .+/];

/** A diagnostic with its place: clang and swiftc, javac, Kotlin's two forms. */
const Located = [
  /^(?<file>.+?):(?<line>\d+):(?<column>\d+): (?:fatal )?(?:error|warning): (?<message>.+)$/,
  /^(?<file>.+?):(?<line>\d+): (?:error|warning): (?<message>.+)$/,
  /^[ew]: (?:file:\/\/\/?)?(?<file>.+?):(?<line>\d+):(?<column>\d+) (?<message>.+)$/,
  /^[ew]: (?<file>.+?): \((?<line>\d+), (?<column>\d+)\): (?<message>.+)$/,
];

/** A tool's prefix on an unlocated problem, which the message is better without. */
const Prefix = /^\s*(?:fluxon:\s*|(?:fatal )?(?:error|warning):\s*|ERROR:?\s+|WARNING:?\s+|warn\s+|[✖×⚠]\s*|[ew]:\s+|\[!\]\s*)/i;

const Milestones = [
  /^BUILD SUCCESSFUL\b.*/,
  /\*\* [A-Z ]+SUCCEEDED \*\*/,
  /^Pod installation complete.*/,
  /^\d+ actionable tasks?: .+/,
  /^\s*[✔✓] .+/,
];

const FailedTask = /^> Task (\S+) FAILED$/;
const Output = /^fluxon: built (.+)$/;

const clip = (text: string): string => {
  const plain = text.trim();

  return plain.length > MaxWidth ? `${plain.slice(0, MaxWidth - 1)}…` : plain;
};

/** A detail keeps its indent: a compiler's caret lines up under the source line above it. */
const clipDetail = (text: string): string => {
  const plain = text.trimEnd();

  return plain.length > MaxWidth ? `${plain.slice(0, MaxWidth - 1)}…` : plain;
};

type Event =
  | { readonly kind: 'step'; readonly index: number; readonly name: string; readonly at?: number }
  | { readonly kind: 'milestone'; readonly index: number; readonly milestone: StoryMilestone }
  | { readonly kind: 'output'; readonly index: number; readonly path: string }
  | { readonly kind: 'problem'; readonly index: number; readonly severity: 'error' | 'warning'; readonly text: string }
  | { readonly kind: 'gradle'; readonly index: number };

const chunkEvents = new WeakMap<ConsoleChunk, { readonly size: number; readonly events: readonly Event[] }>();

function eventsOf(chunk: ConsoleChunk): readonly Event[] {
  const known = chunkEvents.get(chunk);

  if (known && known.size === chunk.lines.length) {
    return known.events;
  }

  const events: Event[] = [];

  chunk.lines.forEach((line, offset) => {
    const index = chunk.seq * ChunkLines + offset;
    const text = line.text;
    const step = stepName(text);

    if (step) {
      events.push({ kind: 'step', index, name: step, ...(line.at !== undefined ? { at: line.at } : {}) });

      return;
    }

    const output = Output.exec(text.trim());

    if (output) {
      events.push({ kind: 'output', index, path: output[1]!.trim() });
      events.push({ kind: 'milestone', index, milestone: { index, text: clip(text.trim().slice('fluxon: '.length)), tone: 'success' } });

      return;
    }

    if (/^\* What went wrong:/.test(text)) {
      events.push({ kind: 'gradle', index });

      return;
    }

    const failedTask = FailedTask.exec(text.trim());

    if (failedTask) {
      events.push({ kind: 'milestone', index, milestone: { index, text: `${failedTask[1]} FAILED`, tone: 'error' } });

      return;
    }

    const refusal = Refusals.map((pattern) => pattern.exec(text)?.[0]).find(Boolean);

    if (refusal) {
      events.push({ kind: 'problem', index, severity: 'error', text: refusal });

      return;
    }

    if (line.tone === 'error' && !Markers.some((marker) => marker.test(text))) {
      events.push({ kind: 'problem', index, severity: 'error', text });

      return;
    }

    if (line.tone === 'warning') {
      events.push({ kind: 'problem', index, severity: 'warning', text });

      return;
    }

    if (/^fluxon: /.test(text.trim())) {
      events.push({ kind: 'milestone', index, milestone: { index, text: clip(text.trim().slice('fluxon: '.length)), tone: 'info' } });

      return;
    }

    const milestone = Milestones.map((pattern) => pattern.exec(text)?.[0]).find(Boolean);

    if (milestone) {
      events.push({ kind: 'milestone', index, milestone: { index, text: clip(milestone.replace(/^\s*[✔✓]\s*/, '')), tone: 'success' } });
    }
  });

  chunkEvents.set(chunk, { size: chunk.lines.length, events });

  return events;
}

/** A diagnostic's message and place, without the tool's prefix. */
export function readDiagnostic(text: string): { readonly message: string; readonly file?: string; readonly line?: number; readonly column?: number } {
  const plain = text.trim();

  for (const pattern of Located) {
    const groups = pattern.exec(plain)?.groups;

    if (groups?.file && groups.message && !/\s/.test(groups.file.trim().slice(0, 1))) {
      return {
        message: clip(groups.message),
        file: groups.file.trim(),
        line: Number(groups.line),
        ...(groups.column ? { column: Number(groups.column) } : {}),
      };
    }
  }

  return { message: clip(plain.replace(Prefix, '')) || clip(plain) };
}

/** The line at a whole-log index, or undefined once trimmed away. */
function lineAt(log: ConsoleLog, index: number): string | undefined {
  const first = log.chunks[0];

  if (!first) {
    return undefined;
  }

  const chunk = log.chunks[Math.floor(index / ChunkLines) - first.seq];

  return chunk?.lines[index % ChunkLines]?.text;
}

/** What a compiler prints under a located diagnostic: its source line and caret, until the next diagnostic. */
function contextAfter(log: ConsoleLog, index: number): string[] {
  const found: string[] = [];

  for (let at = index + 1; at <= index + 3; at += 1) {
    const text = lineAt(log, at);

    if (text === undefined || text.trim() === '' || stepName(text) || Located.some((pattern) => pattern.test(text.trim())) || /^(?:\S+: )?(?:error|warning|note):/.test(text.trim())) {
      break;
    }

    found.push(text.replace(/\s+$/, ''));
  }

  return found;
}

/** Gradle's "What went wrong:" block, from the line after it up to "* Try:". */
function gradleBlock(log: ConsoleLog, index: number): string[] {
  const found: string[] = [];

  for (let at = index + 1; at <= index + 40; at += 1) {
    const text = lineAt(log, at);

    if (text === undefined || /^\* (Try|Exception is|Get more help):/.test(text) || /^BUILD FAILED/.test(text)) {
      break;
    }

    if (text.trim() !== '' || found.length > 0) {
      found.push(text.trim());
    }
  }

  while (found.length > 0 && found.at(-1) === '') {
    found.pop();
  }

  return found;
}

export function buildStory(log: ConsoleLog, job: StoryJob): BuildStory {
  const steps: { name: string; index: number; at?: number; milestones: StoryMilestone[]; errors: number; warnings: number }[] = [];
  const problems = new Map<string, StoryProblem & { count: number }>();
  const outputs: { path: string; index: number }[] = [];
  let errors = 0;
  let warnings = 0;
  const started = Date.parse(job.startedAt);
  const whole = log.chunks[0]?.seq === 0;

  const current = (index: number) => {
    if (steps.length === 0) {
      steps.push({ name: '', index, ...(whole ? { at: started } : {}), milestones: [], errors: 0, warnings: 0 });
    }

    return steps.at(-1)!;
  };

  const addProblem = (index: number, severity: 'error' | 'warning', message: string, place: { file?: string; line?: number; column?: number }, details: readonly string[]) => {
    const step = current(index);
    const key = `${severity}|${place.file ?? ''}|${place.line ?? ''}|${message}`;
    const known = problems.get(key);

    if (known) {
      known.count += 1;

      return;
    }

    if ((severity === 'error' ? errors : warnings) >= (severity === 'error' ? MaxErrors : MaxWarnings)) {
      return;
    }

    if (severity === 'error') {
      errors += 1;
      step.errors += 1;
    } else {
      warnings += 1;
      step.warnings += 1;
    }

    problems.set(key, { index, severity, message, ...place, details: details.slice(0, MaxDetails).map(clipDetail), ...(step.name ? { step: step.name } : {}), count: 1 });
  };

  const failedTasks: StoryMilestone[] = [];

  for (const chunk of log.chunks) {
    for (const event of eventsOf(chunk)) {
      switch (event.kind) {
        case 'step': {
          // The first step's start is the job's, when the log is whole and nothing came before it.
          const at = event.at ?? (steps.length === 0 && whole && event.index < 5 ? started : undefined);

          steps.push({ name: event.name, index: event.index, ...(at !== undefined ? { at } : {}), milestones: [], errors: 0, warnings: 0 });
          break;
        }
        case 'milestone': {
          const step = current(event.index);

          if (event.milestone.tone === 'error') {
            failedTasks.push(event.milestone);
          }

          if (step.milestones.length < MaxMilestones && !step.milestones.some((each) => each.text === event.milestone.text)) {
            step.milestones.push(event.milestone);
          }

          break;
        }
        case 'output':
          outputs.push({ path: event.path, index: event.index });
          break;
        case 'gradle': {
          const block = gradleBlock(log, event.index);

          if (block[0]) {
            addProblem(event.index, 'error', clip(block[0]), {}, block.slice(1));
          }

          break;
        }
        case 'problem': {
          const read = readDiagnostic(event.text);
          const { message, ...place } = read;

          addProblem(event.index, event.severity, message, place, place.file ? contextAfter(log, event.index) : []);
          break;
        }
      }
    }
  }

  // Gradle can stop with only its FAILED tasks to say so (its "What went wrong" never written):
  // then they are the errors.
  if (errors === 0) {
    for (const task of failedTasks) {
      addProblem(task.index, 'error', task.text, {}, []);
    }
  }

  // A part before the first step that holds nothing to show is no part.
  if (steps.length > 1 && steps[0]!.name === '' && steps[0]!.milestones.length === 0 && steps[0]!.errors === 0 && steps[0]!.warnings === 0) {
    steps.shift();
  }

  const ended = job.endedAt ? Date.parse(job.endedAt) : undefined;
  const last: StepStatus = job.status === 'failed' ? 'failed' : job.status === 'cancelled' ? 'cancelled' : job.status === 'running' || job.status === 'queued' ? 'running' : 'done';

  const told: StoryStep[] = steps.map((step, position) => {
    const next = steps[position + 1];
    const endAt = next ? next.at : ended;

    return {
      ...step,
      ...(endAt !== undefined && step.at !== undefined ? { endAt } : {}),
      status: next ? 'done' : last,
    };
  });

  const all = [...problems.values()].sort((a, b) => a.index - b.index);

  return {
    steps: told,
    errors: all.filter((problem) => problem.severity === 'error'),
    warnings: all.filter((problem) => problem.severity === 'warning'),
    outputs,
  };
}
