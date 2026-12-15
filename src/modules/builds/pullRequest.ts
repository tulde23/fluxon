/**
 * The pull request a version or build number goes in when main takes changes only that way
 * (2026-12-15: Keylo's main requires one, so Raise the version and the build-number push both
 * failed there). The scripts that push (set-version.cjs, push-build-number.cjs, the iOS build's
 * own) try main first; refused as protected, they push the same commit to a `fluxon/…` branch
 * and print `fluxon: pull-request <branch> :: <title>`. Main opens the pull request from that
 * line, here on the PC as the repository's owner account (`ghEnv`), so no token goes to the Mac
 * and nothing there needs gh. Then it asks GitHub to merge it by itself once its checks pass,
 * where the repository allows that.
 */
import { run, text } from '../../engine/exec.ts';
import { ghEnv, repoSlug } from './service.ts';

/** The scripts' line; a job's own say() may have put `fluxon: ` in front again. */
const Marker = /^(?:fluxon:\s*)+pull-request (fluxon\/[A-Za-z0-9._/-]+) :: (.{1,200})$/;

export interface PullRequestAsk {
  readonly branch: string;
  readonly title: string;
}

/** The pull request a line asks for, or undefined. The branch is only ever one of Fluxon's own. */
export function pullRequestAsked(line: string): PullRequestAsk | undefined {
  const found = Marker.exec(line.trim());

  return found && !found[1]!.includes('..') ? { branch: found[1]!, title: found[2]!.trim() } : undefined;
}

export interface OpenedPullRequest {
  readonly url: string;

  /** Whether GitHub will merge it by itself once its checks pass. */
  readonly autoMerge: boolean;
}

const Body = [
  'Fluxon pushed this to a branch because main takes changes only by pull request.',
  '',
  'Merge it, then **Pull** in Fluxon (or `git pull`) on each machine, so the next build starts from it.',
].join('\n');

/**
 * Opens the pull request for `branch` into main, or finds the one already open for it (a retry
 * pushes the same branch again), then turns on auto-merge where the repository allows it.
 */
export async function openPullRequest(ask: PullRequestAsk): Promise<OpenedPullRequest> {
  const repo = await repoSlug();
  const env = await ghEnv();
  const created = await run('gh', ['pr', 'create', '--repo', repo, '--base', 'main', '--head', ask.branch, '--title', ask.title, '--body', Body], {
    env,
    timeoutMs: 60_000,
  });
  let url = /https:\/\/\S+\/pull\/\d+/.exec(text(created))?.[0];

  if (!url) {
    // Already open for this branch: gh names it in its refusal, or it can be looked up.
    url = /https:\/\/\S+\/pull\/\d+/.exec(created.stderr)?.[0];

    if (!url) {
      const open = await run('gh', ['pr', 'view', ask.branch, '--repo', repo, '--json', 'url', '--jq', '.url'], { env, timeoutMs: 30_000 });

      url = text(open).trim() || undefined;
    }
  }

  if (!url) {
    throw new Error(created.stderr.trim() || 'GitHub did not open the pull request');
  }

  // A repository may allow only some ways to merge; the first it takes wins. Not allowed at all
  // (auto-merge off for the repository) leaves it for someone to merge.
  for (const how of ['--merge', '--squash', '--rebase']) {
    const auto = await run('gh', ['pr', 'merge', url, '--auto', how], { env, timeoutMs: 30_000 });

    if (auto.code === 0) {
      return { url, autoMerge: true };
    }
  }

  return { url, autoMerge: false };
}

/** What a job's log says once the pull request is open. */
export function openedLines(opened: OpenedPullRequest): string[] {
  return [
    `fluxon: opened pull request ${opened.url}`,
    opened.autoMerge ? 'fluxon: GitHub will merge it by itself once its checks pass; then pull.' : 'fluxon: merge it on GitHub, then pull.',
  ];
}
