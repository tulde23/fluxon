/**
 * The Mac's CPU and memory, for the status bar's Mac item and its drawer (2026-12-15). One ssh
 * call every few seconds runs `MacStatsScript` and this reads its answer: nothing is kept on the
 * Mac and nothing of this PC's goes there. Node built-ins only.
 */

/** One process on the Mac, as `ps` gives it. */
export interface MacProcess {
  readonly pid: number;
  readonly name: string;

  /** Share of one core, as `ps` counts it (a busy process on 4 cores can read 400). */
  readonly cpuPercent: number;
  readonly memoryBytes: number;
}

export interface MacSample {
  /** Milliseconds since the epoch, on this PC. */
  readonly at: number;

  /** Busy share of all cores, 0 to 1 (top's second sample: the first is since boot). */
  readonly cpu: number;
  readonly cores: number;
  readonly memoryUsed: number;
  readonly memoryTotal: number;

  /** The busiest processes by CPU, then by memory, a few of each, without repeats. */
  readonly processes: readonly MacProcess[];
}

/**
 * What runs on the Mac: its cores, memory and page size; top's CPU line over a second; vm_stat;
 * then every process. Sections split by `---`. Read-only; nothing here takes input.
 */
export const MacStatsScript = [
  'sysctl -n hw.ncpu hw.memsize hw.pagesize',
  'echo ---',
  "top -l 2 -n 0 -s 1 | grep 'CPU usage' | tail -1",
  'echo ---',
  'vm_stat',
  'echo ---',
  'ps -Aceo pid=,pcpu=,rss=,comm=',
].join('; ');

/** How many of the busiest processes are kept, by CPU and by memory each. */
const Busiest = 6;

/** The Mac's answer to `MacStatsScript`, or undefined when it isn't one. */
export function parseMacStats(stdout: string, at: number): MacSample | undefined {
  const [sizes = '', top = '', vm = '', ps = ''] = stdout.split(/^---$/m);
  const [cores, memoryTotal, pageSize] = sizes.trim().split(/\s+/).map(Number);

  if (!cores || !memoryTotal) {
    return undefined;
  }

  // "CPU usage: 12.34% user, 5.67% sys, 81.99% idle"
  const idle = /([\d.]+)%\s*idle/.exec(top);
  const cpu = idle ? Math.min(1, Math.max(0, 1 - Number(idle[1]) / 100)) : 0;

  // What Activity Monitor calls Memory Used: app memory (active), wired and compressed.
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(vm)?.[1] ?? 0);
  const page = Number(/page size of (\d+) bytes/.exec(vm)?.[1] ?? pageSize ?? 16384);
  const memoryUsed = Math.min(memoryTotal, (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page);

  const all: MacProcess[] = [];

  for (const line of ps.split('\n')) {
    const found = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);

    if (found) {
      all.push({ pid: Number(found[1]), cpuPercent: Number(found[2]), memoryBytes: Number(found[3]) * 1024, name: found[4]! });
    }
  }

  const byCpu = [...all].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, Busiest);
  const byMemory = [...all].sort((a, b) => b.memoryBytes - a.memoryBytes).filter((each) => !byCpu.includes(each)).slice(0, Busiest);

  return { at, cpu, cores, memoryUsed, memoryTotal, processes: [...byCpu, ...byMemory] };
}
