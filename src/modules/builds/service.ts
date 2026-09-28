/**
 * Running `orb` builds on either machine, and knowing which code each would build.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MacPath, macHost, onLines, run, runShellOnMac, shellQuote, SshOptions, text } from '../../engine/exec.ts';
import { repoRoot } from '../../engine/repo.ts';
import type { MachineId } from '../../shared/types.ts';
import type { Artifacts, CodeState, Job, JobWithLines } from './api.ts';
import { MacRepo, orbArgs, type RecipeId, type RecipeOptions, Recipes, stripAnsi } from './recipes.ts';

const git = (args: string[]) => run('git', ['-C', repoRoot(), ...args], { timeoutMs: 20_000 });

export async function localCode(): Promise<CodeState> {
  const [branch, commit, subject, status, upstream] = await Promise.all([
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['rev-parse', '--short', 'HEAD']),
    git(['log', '-1', '--format=%s']),
    git(['status', '--porcelain']),
    git(['rev-list', '--count', '@{u}..HEAD']),
  ]);

  return {
    machine: 'local',
    reachable: branch.code === 0,
    error: branch.code === 0 ? undefined : branch.stderr.trim(),
    branch: text(branch).trim(),
    commit: text(commit).trim(),
    subject: text(subject).trim(),
    dirty: text(status).split('\n').filter(Boolean).length,
    unpushed: upstream.code === 0 ? Number(text(upstream).trim()) : null,
  };
}

export async function macCode(): Promise<CodeState> {
  const result = await runShellOnMac(
    `cd ${MacRepo} && git rev-parse --abbrev-ref HEAD && git rev-parse --short HEAD && git log -1 --format=%s `
      + `&& git status --porcelain | wc -l`,
    { timeoutMs: 20_000 },
  );
  const [branch, commit, subject, dirty] = text(result).trim().split('\n');

  if (result.code !== 0 || !branch) {
    return { machine: 'mac', reachable: false, error: result.stderr.trim() || 'Could not read the repository on the Mac' };
  }

  return { machine: 'mac', reachable: true, branch, commit, subject, dirty: Number(dirty?.trim() ?? 0) };
}

export const allCode = () => Promise.all([localCode(), macCode()]);

/**
 * Puts the Mac on this PC's branch at the pushed commit: fetch, check out, fast-forward.
 *
 * Refused when the Mac has uncommitted changes, which would be lost or merged into
 * something nobody meant, and when this PC's branch has commits the remote does not
 * (the Mac can only reach what was pushed; `orb sync` is for the rest). Fast-forward
 * only, so a Mac branch that has moved on its own is reported rather than overwritten.
 */
export async function matchMac(): Promise<CodeState> {
  const local = await localCode();
  const branch = local.branch ?? '';

  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(branch) || branch === 'HEAD') {
    throw new Error('This PC is not on a branch');
  }

  if (local.unpushed === null) {
    throw new Error(`${branch} has no upstream here. Push it first, or use Sync working tree.`);
  }

  if ((local.unpushed ?? 0) > 0) {
    throw new Error(`${branch} has ${local.unpushed} unpushed commit(s). Push first, or use Sync working tree.`);
  }

  const b = shellQuote(branch);
  const result = await runShellOnMac(
    `cd ${MacRepo} && [ -z "$(git status --porcelain)" ] || { echo 'The Mac has uncommitted changes; commit or stash them there first.' >&2; exit 3; }; `
      + `git fetch --quiet origin ${b} && { git checkout --quiet ${b} 2>/dev/null || git checkout --quiet -b ${b} --track origin/${b}; } `
      + `&& git merge --ff-only --quiet origin/${b}`,
    { timeoutMs: 120_000 },
  );

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'Could not move the Mac to this branch');
  }

  return macCode();
}

export function artifacts(): Artifacts | null {
  const file = join(repoRoot(), 'dist', 'build.json');

  if (!existsSync(file)) {
    return null;
  }

  const built = JSON.parse(readFileSync(file, 'utf8')) as Artifacts & { assets?: { name: string; bytes: number }[] };

  return { ...built, assets: (built.assets ?? []).map(({ name, bytes }) => ({ name, bytes })) };
}

export interface JobSink {
  output(jobId: string, lines: string[]): void;
  job(job: Job): void;
}

/** The newest lines kept per job; a release log runs to tens of thousands. */
const MaxLines = 20_000;

/** Jobs kept after they finish, so a reload still shows the last few. */
const KeptJobs = 8;

const BatchMs = 150;

interface Running {
  job: Job;
  lines: string[];
  child?: ChildProcess;
  cancelled: boolean;
}

const jobs = new Map<string, Running>();

export function listJobs(): JobWithLines[] {
  return [...jobs.values()].map(({ job, lines }) => ({ ...job, lines }));
}

const runningOn = (machine: MachineId) => [...jobs.values()].find((entry) => entry.job.machine === machine && entry.job.status === 'running');

/** The remote script's pid file, so a cancel can end the whole process group on the Mac. */
const PidFile = '/tmp/orb-insights-build.pid';

/**
 * The remote side of a Mac job. The password, if any, arrives on stdin and goes
 * straight into `security` from a shell builtin, so it never appears in an argument
 * list the Mac's process table would show, in the command echoed to the window, or
 * in a log. `exec` keeps the script's pid, which is its process group, so cancelling
 * with `kill -- -pid` takes xcodebuild and everything under it.
 */
export function macScript(args: string[], keychain: boolean): string {
  const unlock = keychain
    ? 'IFS= read -r ORB_PW; printf "%s\\n" "$ORB_PW" | security unlock-keychain ~/Library/Keychains/login.keychain-db >/dev/null 2>&1 '
      + '|| { echo "orb-insights: the keychain would not unlock." >&2; exit 97; }; unset ORB_PW; '
    : '';

  return `${MacPath} cd ${MacRepo} || exit 1; echo $$ > ${PidFile}; ${unlock}exec orb ${args.map(shellQuote).join(' ')}`;
}

export function startJob(recipe: RecipeId, options: RecipeOptions, password: string | undefined, sink: JobSink): Job {
  const spec = Recipes[recipe];
  const args = orbArgs(recipe, options);

  if (runningOn(spec.machine)) {
    throw new Error('A build is already running on that machine');
  }

  if (spec.needsKeychain && !password) {
    throw new Error('Signing needs the Mac login password to unlock its keychain');
  }

  const job: Job = {
    id: randomUUID(),
    recipe,
    machine: spec.machine,
    command: `orb ${args.join(' ')}`,
    status: 'running',
    startedAt: new Date().toISOString(),
  };

  const entry: Running = { job, lines: [], cancelled: false };

  jobs.set(job.id, entry);

  for (const old of [...jobs.values()].filter((candidate) => candidate.job.status !== 'running').slice(0, -KeptJobs)) {
    jobs.delete(old.job.id);
  }

  const child =
    spec.machine === 'local'
      ? // Node from PATH, not process.execPath: in the window that is Electron itself.
        spawn('node', [join(repoRoot(), 'tools', 'orbit-cli', 'orb.mjs'), ...args], {
          cwd: repoRoot(),
          windowsHide: true,
          detached: process.platform !== 'win32',
          env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn('ssh', [...SshOptions, macHost(), macScript(args, spec.needsKeychain === true)], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

  if (child.stdin) {
    child.stdin.on('error', () => undefined);
    child.stdin.end(spec.needsKeychain && password ? `${password}\n` : '');
  }

  entry.child = child;

  let batch: string[] = [];
  const push = (line: string) => {
    const clean = stripAnsi(line);

    batch.push(clean);
    entry.lines.push(clean);

    if (entry.lines.length > MaxLines) {
      entry.lines.splice(0, entry.lines.length - MaxLines);
    }
  };

  const flush = setInterval(() => {
    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }
  }, BatchMs);

  onLines(child.stdout!, push);
  onLines(child.stderr!, push);

  const finish = (code: number | null) => {
    clearInterval(flush);

    if (batch.length > 0) {
      sink.output(job.id, batch);
      batch = [];
    }

    entry.job = {
      ...entry.job,
      status: entry.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed',
      endedAt: new Date().toISOString(),
      exitCode: code ?? undefined,
    };
    entry.child = undefined;
    sink.job(entry.job);
  };

  child.on('error', (error) => {
    push(error.message);
    finish(-1);
  });
  child.on('close', finish);
  sink.job(job);

  return job;
}

export async function cancelJob(jobId: string): Promise<void> {
  const entry = jobs.get(jobId);

  if (!entry?.child || entry.job.status !== 'running') {
    return;
  }

  entry.cancelled = true;

  if (entry.job.machine === 'mac') {
    // The ssh client's death does not reach a remote process that is not writing, so
    // the group is ended on the Mac, then the client.
    await runShellOnMac(`P=$(cat ${PidFile} 2>/dev/null) && kill -TERM -- -$P 2>/dev/null; rm -f ${PidFile}`);
    entry.child.kill();

    return;
  }

  if (process.platform === 'win32') {
    // Gradle runs under a .bat and a daemon; only the whole tree stops it.
    await run('taskkill', ['/PID', String(entry.child.pid), '/T', '/F']);
  } else if (entry.child.pid) {
    process.kill(-entry.child.pid, 'SIGTERM');
  }
}
