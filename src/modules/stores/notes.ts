/**
 * Release notes drafted from the commits since the build that is live (2026-12-17). A draft
 * only: the person edits it, and nothing is sent from here.
 *
 * WHERE IT STARTS: the commit that set the live build's number ("Bump the iOS build number to
 * 15", as Fluxon's push writes it). A project that keeps no numbers in git has none, so it
 * starts at the day that build was uploaded, or 30 days ago, and says which.
 *
 * WHAT IT SAYS: a commit from a pull request is that request's "## What's new" section, written
 * for people, when it has one; else the commit's title. Build-number and version commits, and
 * merges, are left out. Only commits touching the app's own folder count.
 */
import { join } from 'node:path';

import { run, text } from '../../engine/exec.ts';
import { originRepo, resolveAccount, runGh, tokenFor, withToken } from '../../engine/gh.ts';
import { repoSlug } from '../../engine/ghAccounts.ts';
import type { App } from '../../project/project.ts';
import type { StoreId, StoreView } from './model.ts';

export interface NotesDraft {
  readonly text: string;
  /** How many commits it was written from. */
  readonly commits: number;
  readonly since: { readonly kind: 'build'; readonly build: string } | { readonly kind: 'date'; readonly date: string };
}

export interface Commit {
  readonly hash: string;
  readonly subject: string;
}

const Chore = /^(?:bump|raise|set) (?:the )?.*\b(?:build number|version code|version)\b|^merge (?:branch|pull request|remote)/i;

/** The lines under "## What's new", up to the next heading: none when there is no such section. */
export function whatsNew(body: string): string[] | undefined {
  const lines = body.replace(/\r/g, '').replace(/’/g, "'").replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const start = lines.findIndex((line) => /^##\s+what's new\s*$/i.test(line));

  if (start < 0) {
    return undefined;
  }

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##?\s/.test(line));

  return (end < 0 ? rest : rest.slice(0, end)).map((line) => line.trim()).filter((line) => line !== '' && line !== '-');
}

/** Markdown has no meaning on a store page: its marks go, its words stay. */
const plain = (line: string): string =>
  line
    .replace(/^[-*+]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .trim();

export const pullNumber = (subject: string): number | undefined => {
  const found = /\(#(\d+)\)\s*$/.exec(subject)?.[1];

  return found === undefined ? undefined : Number(found);
};

/** The draft: each change once, newest first, whole lines only up to the store's limit. */
export function composeNotes(commits: readonly Commit[], bodies: ReadonlyMap<number, string>, limit: number): { text: string; commits: number } {
  const lines: string[] = [];
  let used = 0;

  for (const { subject } of commits) {
    if (Chore.test(subject)) {
      continue;
    }

    const number = pullNumber(subject);
    const section = number === undefined ? undefined : whatsNew(bodies.get(number) ?? '');

    used += 1;
    lines.push(...(section ?? [subject.replace(/\s*\(#\d+\)\s*$/, '')]).map(plain).filter((line) => line !== ''));
  }

  let text = '';

  for (const line of new Set(lines)) {
    const next = `${text}${text ? '\n' : ''}• ${line}`;

    if (next.length > limit) {
      break;
    }

    text = next;
  }

  return { text, commits: used };
}

/** The build people have now: what the notes are new since. */
export function liveBuild(view: StoreView | undefined): { build?: string; uploaded?: string } {
  const live = view?.ok ? view.releases.find((each) => each.stage === 'live') : undefined;

  return { ...(live?.build ? { build: live.build } : {}), ...(live?.uploaded ? { uploaded: live.uploaded } : {}) };
}

/** Bodies of these pull requests, as the project's GitHub account; none when GitHub can't be asked. */
async function pullBodies(numbers: readonly number[]): Promise<Map<number, string>> {
  const bodies = new Map<number, string>();

  try {
    const repo = await originRepo();
    const account = numbers.length > 0 ? await resolveAccount(repo) : undefined;
    const token = account?.kind === 'account' ? await tokenFor(account.login) : null;

    if (!token) {
      return bodies;
    }

    const gh = withToken(runGh, token);

    for (let from = 0; from < numbers.length; from += 6) {
      await Promise.all(
        numbers.slice(from, from + 6).map(async (number) => {
          const result = await gh(['api', `repos/${repoSlug(repo)}/pulls/${number}`, '--jq', '.body // ""'], { timeoutMs: 20_000 });

          if (result.code === 0) {
            bodies.set(number, text(result));
          }
        }),
      );
    }
  } catch {
    // The commits' own titles are still a draft.
  }

  return bodies;
}

const FieldEnd = '\u0000';

export async function draftNotes(dir: string, app: App, store: StoreId, view: StoreView | undefined, limit: number, now = new Date()): Promise<NotesDraft> {
  const git = async (args: readonly string[]): Promise<string> => {
    const result = await run('git', ['-C', dir, ...args], { timeoutMs: 30_000 });

    if (result.code !== 0) {
      throw new Error(result.stderr.trim().split(/\r?\n/).at(-1) || 'git failed');
    }

    return text(result);
  };

  const { build, uploaded } = liveBuild(view);
  const word = store === 'play' ? 'version code' : 'build number';
  const start = build && /^\d+$/.test(build) ? (await git(['log', '-1', '--format=%H', '-E', `--grep=${word} to ${build}$`])).trim() : '';
  const date = uploaded ?? new Date(now.getTime() - 30 * 86_400_000).toISOString();
  // The first line only, and one change per merged request.
  const range = start ? [`${start}..HEAD`] : [`--since=${date}`];
  const log = await git(['log', '--first-parent', `--format=%H%x00%s`, '-n', '200', ...range, '--', join(dir, app.root)]);
  const commits = log
    .split(/\r?\n/)
    .filter((line) => line.includes(FieldEnd))
    .map((line): Commit => ({ hash: line.slice(0, line.indexOf(FieldEnd)), subject: line.slice(line.indexOf(FieldEnd) + 1) }));
  const numbers = [...new Set(commits.filter((each) => !Chore.test(each.subject)).flatMap((each) => pullNumber(each.subject) ?? []))].slice(0, 40);

  return { ...composeNotes(commits, await pullBodies(numbers), limit), since: start && build ? { kind: 'build', build } : { kind: 'date', date } };
}
