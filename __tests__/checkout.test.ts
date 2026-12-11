import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkoutState, defaultFromOriginHead, isRefRace, listBranches, parseBranchRefs, parseStatusV2, switchTo, switchToDefault } from '../src/engine/checkout.ts';
import { branchExtras } from '../src/renderer/src/BranchBar.tsx';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();

describe('reading a checkout', () => {
  it('reads the branch, its upstream, ahead and behind, and what is changed', () => {
    const out = [
      '# branch.oid 1234',
      '# branch.head feat/forms',
      '# branch.upstream origin/feat/forms',
      '# branch.ab +2 -5',
      '1 .M N... 100644 100644 100644 a b src/a.ts',
      '2 R. N... 100644 100644 100644 a b R100 src/c.ts\tsrc/b.ts',
      'u UU N... 1 2 3 4 a b c src/d.ts',
      '? notes.txt',
    ].join('\n');

    expect(parseStatusV2(out)).toEqual({ branch: 'feat/forms', upstream: 'origin/feat/forms', ahead: 2, behind: 5, changed: 3, untracked: 1 });
    expect(parseStatusV2('# branch.head (detached)\n')).toMatchObject({ branch: null, upstream: null, ahead: 0 });
    expect(defaultFromOriginHead('origin/main\n')).toBe('main');
    expect(defaultFromOriginHead('nothing')).toBeNull();
  });

  it('says only what needs saying beside the branch', () => {
    const base = { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, changed: 0, untracked: 3, defaultBranch: 'main' };

    expect(branchExtras(base)).toBe('');
    expect(branchExtras({ ...base, branch: 'fix/x', changed: 1, ahead: 2, behind: 4 })).toBe('1 changed · 2 to push · 4 to pull');
    expect(branchExtras(null)).toBe('');
  });
});

describe('a fetch that lost a race', () => {
  it('knows git\'s words for another fetch moving a ref first, and nothing else', () => {
    expect(isRefRace("error: cannot lock ref 'refs/remotes/origin/main': is at e1aa5be but expected 7fb0a7e")).toBe(true);
    expect(isRefRace("error: Unable to create '/r/.git/refs/remotes/origin/main.lock': File exists.")).toBe(true);
    expect(isRefRace('fatal: could not read from remote repository.')).toBe(false);
  });
});

describe('listing branches', () => {
  it("puts this PC's branches first, newest first, then origin's it has no branch for", () => {
    const out = [
      'refs/heads/main\t2026-12-01T10:00:00+00:00',
      'refs/heads/feat/new\t2026-12-10T10:00:00+00:00',
      'refs/remotes/origin/HEAD\t2026-12-01T10:00:00+00:00',
      'refs/remotes/origin/main\t2026-12-01T10:00:00+00:00',
      'refs/remotes/origin/fix/old\t2026-11-01T10:00:00+00:00',
      'refs/remotes/origin/fix/recent\t2026-12-09T10:00:00+00:00',
      '',
    ].join('\n');

    expect(parseBranchRefs(out).map((branch) => `${branch.where}:${branch.name}`)).toEqual(['local:feat/new', 'local:main', 'remote:fix/recent', 'remote:fix/old']);
  });
});

/** A bare origin with main, and a clone of it sitting on a feature branch. */
describe('switching to the default branch', { timeout: 60_000 }, () => {
  let root: string;
  let origin: string;
  let clone: string;
  let other: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fluxon-checkout-'));
    origin = join(root, 'origin.git');
    clone = join(root, 'clone');
    other = join(root, 'other');

    git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '--quiet', origin, clone);
    git(clone, 'checkout', '--quiet', '-b', 'main');
    writeFileSync(join(clone, 'app.txt'), 'one\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '--quiet', '-m', 'One');
    git(clone, 'push', '--quiet', '-u', 'origin', 'main');
    git(clone, 'remote', 'set-head', 'origin', 'main');
    git(clone, 'checkout', '--quiet', '-b', 'fix/builder-align');
    writeFileSync(join(clone, 'fix.txt'), 'fix\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '--quiet', '-m', 'Fix');

    // Somebody else moves main on.
    git(root, 'clone', '--quiet', origin, other);
    writeFileSync(join(other, 'app.txt'), 'two\n');
    git(other, 'commit', '--quiet', '-am', 'Two');
    git(other, 'push', '--quiet', 'origin', 'main');
  }, 60_000);

  afterEach(() => rmSync(root, { recursive: true, force: true }), 60_000);

  it('reads the clone as on its branch, with main as the default', async () => {
    expect(await checkoutState(clone)).toMatchObject({ branch: 'fix/builder-align', defaultBranch: 'main', changed: 0 });
    expect(await checkoutState(root)).toBeNull();
  });

  it('refuses with uncommitted changes, or with a build running, and changes nothing', async () => {
    writeFileSync(join(clone, 'fix.txt'), 'half done\n');

    expect(await switchToDefault(clone, undefined)).toMatchObject({ outcome: 'dirty', from: 'fix/builder-align', to: 'main', detail: '1' });
    git(clone, 'checkout', '--', 'fix.txt');
    expect(await switchToDefault(clone, 'Waiting for fluxon build inkstat android bundle')).toMatchObject({ outcome: 'busy' });
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/builder-align');
  });

  it('switches to main and brings it up to date, and the branch left keeps its commit', async () => {
    expect(await switchToDefault(clone, undefined)).toEqual({ outcome: 'switched', from: 'fix/builder-align', to: 'main' });
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(clone, 'rev-parse', 'origin/main'));
    expect(git(clone, 'log', '--format=%s', '-1', 'fix/builder-align')).toBe('Fix');

    // Again: already there.
    expect(await switchToDefault(clone, undefined)).toMatchObject({ outcome: 'upToDate' });
  });

  it('leaves a local main with commits of its own as it is', async () => {
    git(clone, 'checkout', '--quiet', 'main');
    writeFileSync(join(clone, 'mine.txt'), 'mine\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '--quiet', '-m', 'Mine');

    const head = git(clone, 'rev-parse', 'HEAD');

    expect(await switchToDefault(clone, undefined)).toMatchObject({ outcome: 'diverged', to: 'main' });
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(head);
  });

  it("lists origin's branches after fetching, and switches to one as a branch tracking it", async () => {
    git(other, 'checkout', '--quiet', '-b', 'feat/elsewhere');
    writeFileSync(join(other, 'else.txt'), 'else\n');
    git(other, 'add', '.');
    git(other, 'commit', '--quiet', '-m', 'Elsewhere');
    git(other, 'push', '--quiet', 'origin', 'feat/elsewhere');

    const list = await listBranches(clone);

    expect(list.fetchError).toBeUndefined();
    expect(list.branches).toContainEqual(expect.objectContaining({ name: 'feat/elsewhere', where: 'remote' }));
    expect(list.branches).toContainEqual(expect.objectContaining({ name: 'fix/builder-align', where: 'local' }));
    expect(list.branches.filter((branch) => branch.name === 'main')).toHaveLength(1);

    expect(await switchTo(clone, 'feat/elsewhere', undefined)).toEqual({ outcome: 'switched', from: 'fix/builder-align', to: 'feat/elsewhere' });
    expect(git(clone, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feat/elsewhere');
    expect(git(clone, 'log', '--format=%s', '-1')).toBe('Elsewhere');
  });

  it('switches to a branch only this PC has, and back', async () => {
    git(clone, 'checkout', '--quiet', 'main');

    expect(await switchTo(clone, 'fix/builder-align', undefined)).toEqual({ outcome: 'switched', from: 'main', to: 'fix/builder-align' });
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/builder-align');
  });

  it('refuses a name that is no branch, an option, or a commit, and changes nothing', async () => {
    const head = git(clone, 'rev-parse', 'HEAD');

    for (const name of ['nope', '--orphan=x', '-', head, 'HEAD~1', 'fix/*']) {
      expect(await switchTo(clone, name, undefined)).toMatchObject({ outcome: 'failed' });
    }

    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/builder-align');
    expect(git(clone, 'branch', '--list', 'x')).toBe('');
  });

  it('refuses a switch with uncommitted changes or a build running, as Switch to main does', async () => {
    writeFileSync(join(clone, 'fix.txt'), 'half done\n');
    expect(await switchTo(clone, 'main', undefined)).toMatchObject({ outcome: 'dirty' });
    git(clone, 'checkout', '--', 'fix.txt');
    expect(await switchTo(clone, 'main', 'Waiting')).toMatchObject({ outcome: 'busy' });
  });
});
