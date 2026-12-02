/**
 * What making a new project says (2026-12-02): its steps, and why it stopped, as values the
 * window and the CLI word alike from `locales/en-US/create.json`. No Node here, so the
 * renderer can import it.
 */
import type CreateText from '../../locales/en-US/create.json';
import type { Translate } from '../shared/i18n.ts';
import type { RequestProblem, ScaffoldKind } from './scaffold.ts';

export const CreateSteps = ['tools', 'generate', 'ids', 'projectFile', 'git', 'github'] as const;
export type CreateStep = (typeof CreateSteps)[number];

export type CreateFailure =
  | { readonly code: 'missingTool'; readonly tool: string; readonly kind: ScaffoldKind }
  | { readonly code: 'generator'; readonly tool: string; readonly exitCode: number; readonly folder: string }
  | { readonly code: 'notFound'; readonly folder: string }
  | { readonly code: 'projectFile'; readonly problem: string }
  | { readonly code: 'git'; readonly exitCode: number; readonly folder: string }
  | { readonly code: 'noToken'; readonly account: string }
  | { readonly code: 'github'; readonly repo: string; readonly exitCode: number; readonly folder: string }
  | { readonly code: 'other'; readonly message: string };

export type CreateResult =
  | { readonly ok: true; readonly folder: string; readonly url?: string; readonly account?: string }
  | { readonly ok: false; readonly failure: CreateFailure; readonly folder?: string }
  | { readonly ok: false; readonly problems: readonly RequestProblem[] };

/** What the window shows and the CLI prints while it works. */
export type CreateEvent = { readonly type: 'step'; readonly step: CreateStep } | { readonly type: 'line'; readonly text: string };

export function failureText(t: Translate<typeof CreateText>, failure: CreateFailure): string {
  switch (failure.code) {
    case 'missingTool':
      return t('failed.missingTool', { tool: failure.tool, kind: t(`kinds.${failure.kind}.label`) });
    case 'generator':
      return t('failed.generator', { tool: failure.tool, code: failure.exitCode, folder: failure.folder });
    case 'notFound':
      return t('failed.notFound', { folder: failure.folder });
    case 'projectFile':
      return t('failed.projectFile', { problem: failure.problem });
    case 'git':
      return t('failed.git', { code: failure.exitCode, folder: failure.folder });
    case 'noToken':
      return t('failed.noToken', { account: failure.account });
    case 'github':
      return t('failed.github', { repo: failure.repo, code: failure.exitCode, folder: failure.folder });
    case 'other':
      return t('failed.other', { message: failure.message });
  }
}

export function problemText(t: Translate<typeof CreateText>, problem: RequestProblem): string {
  switch (problem.code) {
    case 'idKeyword':
      return t('problems.idKeyword', { word: problem.word });
    case 'exists':
      return t('problems.exists', { folder: problem.folder });
    case 'flutterName':
      return t('problems.flutterName', { name: problem.name });
    default:
      return t(`problems.${problem.code}`);
  }
}
