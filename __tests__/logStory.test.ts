import { describe, expect, it } from 'vitest';

import { parseLogLine } from '../src/modules/devices/logLine.ts';
import { logStory, messageShape, type NumberedEntry } from '../src/modules/devices/logStory.ts';

const read = (lines: string[]): NumberedEntry[] => lines.map((line, index) => ({ ...parseLogLine(line), seq: index + 1 }));
const line = (time: string, pid: number, level: string, tag: string, message: string) => `12-11 ${time} ${pid} ${pid} ${level} ${tag}: ${message}`;

describe('a device log read into a summary', () => {
  it('reads a Java crash: the exception, its cause and its top frames, not as errors besides it', () => {
    const story = logStory(
      read([
        line('13:40:01.000', 100, 'I', 'Keylo', 'started'),
        line('13:40:02.000', 100, 'E', 'AndroidRuntime', 'FATAL EXCEPTION: main'),
        line('13:40:02.000', 100, 'E', 'AndroidRuntime', 'Process: app.keylo, PID: 100'),
        line('13:40:02.000', 100, 'E', 'AndroidRuntime', 'java.lang.IllegalStateException: vault closed'),
        line('13:40:02.000', 100, 'E', 'AndroidRuntime', '\tat app.keylo.Vault.read(Vault.kt:42)'),
        line('13:40:02.000', 100, 'E', 'AndroidRuntime', 'Caused by: java.io.IOException: gone'),
        line('13:40:05.000', 200, 'I', 'Keylo', 'started'),
      ]),
      true,
    );

    expect(story.crashes).toHaveLength(1);
    expect(story.crashes[0]).toMatchObject({ kind: 'exception', title: 'java.lang.IllegalStateException: vault closed', seq: 2 });
    expect(story.crashes[0]!.details).toEqual(['Caused by: java.io.IOException: gone', '\tat app.keylo.Vault.read(Vault.kt:42)']);
    expect(story.errors).toEqual([]);
    expect(story.restarts).toEqual([{ from: 100, to: 200, at: '13:40:05.000', seq: 7 }]);
  });

  it('counts an error once by its shape, with how often and when', () => {
    const story = logStory(
      read([
        line('13:40:01.000', 100, 'E', 'Sync', 'retry 3 failed after 400 ms'),
        line('13:40:02.000', 100, 'W', 'Sync', 'slow'),
        line('13:40:09.000', 100, 'E', 'Sync', 'retry 4 failed after 800 ms'),
        line('13:40:10.000', 100, 'E', 'Db', 'locked'),
      ]),
      true,
    );

    expect(story.errors[0]).toMatchObject({ tag: 'Sync', message: 'retry 3 failed after 400 ms', count: 2, first: '13:40:01.000', last: '13:40:09.000' });
    expect(story.errors).toHaveLength(2);
    expect(story.warnings).toHaveLength(1);
    expect(story.from).toBe('13:40:01.000');
    expect(story.to).toBe('13:40:10.000');
  });

  it('knows a native signal, an ANR and React Native\'s fatal error', () => {
    const story = logStory(
      read([
        line('13:40:01.000', 100, 'F', 'libc', 'Fatal signal 11 (SIGSEGV), code 1, fault addr 0x0 in tid 100'),
        line('13:40:02.000', 1, 'E', 'ActivityManager', 'ANR in app.keylo (app.keylo/.Main)'),
        line('13:40:03.000', 100, 'E', 'ReactNativeJS', 'Unhandled JS Exception: TypeError: undefined is not a function'),
      ]),
      false,
    );

    expect(story.crashes.map((crash) => crash.kind)).toEqual(['native', 'anr', 'js']);
    expect(story.restarts).toEqual([]);
  });

  it('marks no restarts across a whole device, where every app has its own pid', () => {
    const story = logStory(read([line('13:40:01.000', 100, 'I', 'A', 'x'), line('13:40:02.000', 200, 'I', 'B', 'y')]), false);

    expect(story.restarts).toEqual([]);
  });

  it('takes numbers and hex out of a message\'s shape', () => {
    expect(messageShape('fault at 0x7fff in 12 ms')).toBe(messageShape('fault at 0x0 in 9 ms'));
  });
});
