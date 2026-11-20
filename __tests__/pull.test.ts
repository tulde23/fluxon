import { describe, expect, it } from 'vitest';

import {
  blockingPaths,
  discardAndPull,
  type GitResult,
  type GitRunner,
  parseAheadBehind,
  parseMergeTree,
  parseStatusZ,
  pull,
} from '../src/modules/builds/pull.ts';

const ok = (out = ''): GitResult => ({ code: 0, out, err: '' });

/** A fake git answering by the command's first words; records every call. */
function fakeGit(answers: Record<string, GitResult>): { git: GitRunner; calls: string[] } {
  const calls: string[] = [];
  const git: GitRunner = async (args) => {
    const line = args.join(' ');

    calls.push(line);

    const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));

    return key ? (answers[key] as GitResult) : ok();
  };

  return { git, calls };
}

const behindBy = (ahead: number, behind: number) => ({
  'rev-parse --abbrev-ref HEAD': ok('main\n'),
  'rev-parse --abbrev-ref @{u}': ok('origin/main\n'),
  'rev-list --left-right --count': ok(`${ahead}\t${behind}\n`),
});

describe('pull parsing', () => {
  it('reads porcelain -z, renames as both paths', () => {
    expect(parseStatusZ(' M client/app.json\0?? new.txt\0R  b.ts\0a.ts\0A  added.ts\0')).toEqual([
      { path: 'client/app.json', untracked: false, added: false },
      { path: 'new.txt', untracked: true, added: false },
      { path: 'b.ts', untracked: false, added: false },
      { path: 'a.ts', untracked: false, added: false },
      { path: 'added.ts', untracked: false, added: true },
    ]);
  });

  it('reads ahead and behind, and merge-tree conflicts', () => {
    expect(parseAheadBehind('2\t5\n')).toEqual({ ahead: 2, behind: 5 });
    expect(parseAheadBehind('')).toBeNull();
    expect(parseMergeTree('abc123\nclient/app.json\nclient/app.json\nREADME.md\n')).toEqual(['client/app.json', 'README.md']);
  });

  it('counts as blocking only changes the incoming commits also touch', () => {
    const dirty = parseStatusZ(' M client/app.json\0 M notes.md\0');

    expect(blockingPaths(dirty, ['client/app.json', 'src/x.ts']).map((entry) => entry.path)).toEqual(['client/app.json']);
  });
});

describe('pull', () => {
  it('fast-forwards when behind with nothing in the way', async () => {
    const { git, calls } = fakeGit({ ...behindBy(0, 3), 'status': ok(' M notes.md\0'), 'diff': ok('client/app.json\n') });
    const report = await pull('local', git);

    expect(report.outcome).toBe('fastForwarded');
    expect(calls).toContain('merge --ff-only --quiet @{u}');
  });

  it('stops and names local changes the incoming commits would overwrite', async () => {
    const { git, calls } = fakeGit({ ...behindBy(0, 1), 'status': ok(' M client/app.json\0'), 'diff': ok('client/app.json\n') });
    const report = await pull('mac', git);

    expect(report).toMatchObject({ outcome: 'blocked', blockers: ['client/app.json'] });
    expect(calls.some((call) => call.startsWith('merge'))).toBe(false);
  });

  it('reports a diverged branch with the files a merge would conflict in, and merges nothing', async () => {
    const { git, calls } = fakeGit({ ...behindBy(2, 3), 'merge-tree': { code: 1, out: 'tree\nclient/app.json\n', err: '' } });
    const report = await pull('local', git);

    expect(report).toMatchObject({ outcome: 'diverged', ahead: 2, behind: 3, conflicts: ['client/app.json'] });
    expect(calls.some((call) => call.startsWith('merge ') )).toBe(false);
  });

  it('discards only the confirmed files, then fast-forwards', async () => {
    let discarded = false;
    const calls: string[] = [];
    const git: GitRunner = async (args) => {
      const line = args.join(' ');

      calls.push(line);

      if (line.startsWith('restore')) {
        discarded = true;
      }

      if (line.startsWith('status')) {
        return ok(discarded ? '' : ' M client/app.json\0');
      }

      const answers: Record<string, GitResult> = { ...behindBy(0, 1), 'diff': ok('client/app.json\n') };
      const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));

      return key ? (answers[key] as GitResult) : ok();
    };

    const report = await discardAndPull('mac', git, ['client/app.json']);

    expect(calls).toContain('restore --source=HEAD --staged --worktree -- client/app.json');
    expect(report.outcome).toBe('fastForwarded');
  });

  it('refuses to discard a list that is not what is in the way now', async () => {
    const { git, calls } = fakeGit({ ...behindBy(0, 1), 'status': ok(' M client/app.json\0'), 'diff': ok('client/app.json\n') });
    const report = await discardAndPull('mac', git, ['something/else.ts']);

    expect(report.outcome).toBe('blocked');
    expect(calls.some((call) => call.startsWith('restore'))).toBe(false);
  });
});
