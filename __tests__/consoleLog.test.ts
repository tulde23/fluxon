import { describe, expect, it } from 'vitest';

import { appendLines, ChunkLines, emptyLog, logOf, problemsOnly } from '../src/modules/builds/consoleLog.ts';

const numbered = (from: number, count: number) => Array.from({ length: count }, (_, index) => `line ${from + index}`);
const texts = (log: ReturnType<typeof logOf>) => log.chunks.flatMap((chunk) => chunk.lines.map((line) => line.text));

describe('the console log', () => {
  it('keeps every line in order, across chunks', () => {
    const log = appendLines(appendLines(emptyLog, numbered(0, 300)), numbered(300, 300));

    expect(log.count).toBe(600);
    expect(texts(log)).toEqual(numbered(0, 600));
    expect(log.chunks.map((chunk) => chunk.lines.length)).toEqual([ChunkLines, ChunkLines, 600 - 2 * ChunkLines]);
  });

  it('leaves full chunks as the same objects, so the view skips them', () => {
    const before = appendLines(emptyLog, numbered(0, ChunkLines + 10));
    const after = appendLines(before, ['one more']);

    expect(after.chunks[0]).toBe(before.chunks[0]);
    expect(after.chunks[1]).not.toBe(before.chunks[1]);
    expect(after.chunks[1]!.seq).toBe(before.chunks[1]!.seq);
  });

  it('starts a new chunk with the next number when the last is exactly full', () => {
    const full = appendLines(emptyLog, numbered(0, ChunkLines));
    const next = appendLines(full, ['next']);

    expect(next.chunks.map((chunk) => chunk.seq)).toEqual([0, 1]);
    expect(next.chunks[0]).toBe(full.chunks[0]);
  });

  it('trims whole chunks from the front, keeping between max and a chunk more', () => {
    const max = ChunkLines * 4;
    let log = emptyLog;
    let from = 0;

    for (; from < max * 3; from += 100) {
      log = appendLines(log, numbered(from, 100), max);
      expect(log.count).toBeLessThan(max + ChunkLines);
    }

    expect(log.count).toBeGreaterThanOrEqual(max);
    expect(texts(log).at(-1)).toBe(`line ${from - 1}`);
    expect(log.count).toBe(texts(log).length);

    // The keys stay with their lines after the front is gone.
    expect(log.chunks[0]!.seq).toBeGreaterThan(0);
  });

  it('colours a line once, when it arrives', () => {
    const [line] = logOf(['** ARCHIVE FAILED **']).chunks[0]!.lines;

    expect(line).toMatchObject({ tone: 'error', problem: true });
  });

  it('filters to the problems, and returns the same answer for a chunk it has read', () => {
    const lines = [...numbered(0, ChunkLines - 1), '** ARCHIVE FAILED **', ...numbered(ChunkLines, 5)];
    const log = logOf(lines);
    const first = problemsOnly(log);

    expect(first.count).toBe(1);
    expect(texts(first)).toEqual(['** ARCHIVE FAILED **']);
    expect(problemsOnly(log).chunks[0]).toBe(first.chunks[0]);
  });

  it('is the same log when nothing arrives', () => {
    const log = logOf(['a']);

    expect(appendLines(log, [])).toBe(log);
  });
});
