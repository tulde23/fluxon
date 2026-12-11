/**
 * A build's console as the window holds it: lines in chunks that never change once full.
 *
 * Why (2026-11-24): the window kept each job's lines as one array, copied it on every
 * 150 ms batch (`[...lines, ...batch].slice(-MaxLines)`), and re-rendered every line of
 * the open console, colouring each with `lineTone`'s regexes again, on every batch from
 * any job and on the one-second elapsed-time tick. Three builds at once meant tens of
 * 20,000-line copies and re-renders a second, and memory climbed with the garbage.
 *
 * Here a batch touches only the last chunk. Full chunks keep their identity, so the view
 * memoises them and React skips them; a line's tone and whether it is a problem are
 * worked out once, when it arrives; and trimming drops whole chunks from the front
 * rather than copying what is left. Pure, so it is tested without a window.
 */
import { lineTone, type Tone } from './lineTone.ts';
import { isProblem } from './recipes.ts';

/** Lines per chunk: small enough that appending copies little, large enough that there are few. */
export const ChunkLines = 256;

/** The newest lines kept per job, as main keeps (service.ts). */
export const MaxLines = 20_000;

export interface ConsoleLine {
  readonly text: string;
  readonly tone: Tone;

  /** For a step, how many leading characters are its verb (`lineTone`). */
  readonly head?: number;
  readonly problem: boolean;

  /** When it arrived (ms), for a line the window watched arrive; the Summary's step times (buildStory.ts). */
  readonly at?: number;
}

export interface ConsoleChunk {
  /** Its place in the job's whole log, counting trimmed chunks: a stable React key. */
  readonly seq: number;
  readonly lines: readonly ConsoleLine[];
}

export interface ConsoleLog {
  readonly chunks: readonly ConsoleChunk[];

  /** Lines held now, after trimming. */
  readonly count: number;
}

export const emptyLog: ConsoleLog = { chunks: [], count: 0 };

export function toConsoleLine(text: string, at?: number): ConsoleLine {
  const { tone, head } = lineTone(text);
  const line: ConsoleLine = head === undefined ? { text, tone, problem: isProblem(text) } : { text, tone, head, problem: isProblem(text) };

  return at === undefined ? line : { ...line, at };
}

/**
 * The log with `texts` added. Returns a new log whose full chunks are the same objects
 * as before; only the last chunk, and any new ones, are new.
 */
export function appendLines(log: ConsoleLog, texts: readonly string[], max: number = MaxLines, at?: number): ConsoleLog {
  if (texts.length === 0) {
    return log;
  }

  const chunks = [...log.chunks];
  const last = chunks.at(-1);
  let open: ConsoleLine[] = last && last.lines.length < ChunkLines ? [...last.lines] : [];
  let seq = last ? (open.length > 0 ? last.seq : last.seq + 1) : 0;

  if (open.length > 0) {
    chunks.pop();
  }

  for (const text of texts) {
    open.push(toConsoleLine(text, at));

    if (open.length === ChunkLines) {
      chunks.push({ seq, lines: open });
      seq += 1;
      open = [];
    }
  }

  if (open.length > 0) {
    chunks.push({ seq, lines: open });
  }

  let count = log.count + texts.length;

  // Whole chunks only, and only once a chunk's worth is over, so the window holds
  // between `max` and `max + ChunkLines` lines and never copies what it keeps.
  while (chunks.length > 1 && count - chunks[0]!.lines.length >= max) {
    count -= chunks[0]!.lines.length;
    chunks.shift();
  }


  return { chunks, count };
}

/** A whole log from its lines, as `builds.jobs()` returns them after a reload. */
export const logOf = (texts: readonly string[], max: number = MaxLines): ConsoleLog => appendLines(emptyLog, texts, max);

const problemChunks = new WeakMap<ConsoleChunk, ConsoleChunk>();

/**
 * Only the problem lines, chunk by chunk. A full chunk's answer is remembered, so
 * turning "Problems only" on reads each line once, and a batch reads only the new ones.
 */
export function problemsOnly(log: ConsoleLog): ConsoleLog {
  const chunks: ConsoleChunk[] = [];
  let count = 0;

  for (const chunk of log.chunks) {
    let found = problemChunks.get(chunk);

    if (!found) {
      found = { seq: chunk.seq, lines: chunk.lines.filter((line) => line.problem) };
      problemChunks.set(chunk, found);
    }

    if (found.lines.length > 0) {
      chunks.push(found);
      count += found.lines.length;
    }
  }

  return { chunks, count };
}
