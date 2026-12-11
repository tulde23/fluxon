import { useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { OpenResult, ProjectBranch, WindowProject } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { BranchPicker, switchBranchSaying } from '../../ui/BranchPicker.tsx';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import './project.css';

const t = createT(shellText);

/** What opening said, for the line under a list: only a refusal needs words. */
export const openProblem = (result: OpenResult): string | null => (result.outcome === 'notProject' ? t('projects.notProject', { folder: result.folder }) : null);

/** What the branch has beside it: only what needs saying (changed files, commits to push or pull). */
export function branchExtras(state: ProjectBranch): string {
  if (!state) {
    return '';
  }

  return [
    state.changed > 0 ? t('projects.changed', { count: state.changed }) : '',
    state.ahead > 0 ? t('projects.ahead', { count: state.ahead }) : '',
    state.behind > 0 ? t('projects.behind', { count: state.behind }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A tab's checkout, read from local git only (engine/checkout.ts), again whenever one moves or a build ends. */
export function useBranch(root: string | undefined): [ProjectBranch, () => void] {
  const [state, setState] = useState<ProjectBranch>(null);

  const load = useCallback(() => {
    if (!root) {
      return;
    }

    void window.fluxon.settings
      .projectBranches()
      .then((all) => setState(Object.entries(all).find(([key]) => key.toLowerCase() === root.toLowerCase())?.[1] ?? null))
      .catch(() => undefined);
  }, [root]);

  useEffect(load, [load]);
  useAppEvent('checkout.changed', load);
  useAppEvent('job.changed', (job) => {
    if (job.status !== 'running') {
      load();
    }
  });

  return [state, load];
}

/**
 * The tab's checkout, in the panel the status bar's checkout item opens (2026-12-01): its
 * branch, what needs saying about it, and the two things to do with it, Pull and Switch to
 * the default branch. They were the project switcher's, then briefly beside the module
 * tabs, where they read as one of the project's actions; the tab's own menu in the strip
 * has them too. Switch asks first, and both refuse while a build runs in the checkout.
 * Switch branch (2026-12-11) fetches and lists every branch, this PC's then origin's, to
 * switch to any of them under the same rules.
 */
export function CheckoutPanel({ project }: { readonly project: WindowProject }) {
  const [state, load] = useBranch(project.root);
  const [asking, setAsking] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  const act = async (work: () => Promise<string>) => {
    setAsking(null);
    setPicking(false);
    setWorking(true);
    setNotice(null);

    try {
      setNotice(await work());
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
      load();
    }
  };

  const pull = () =>
    act(async () => {
      const result = await window.fluxon.settings.pullProject(project.root);

      return t(`projects.pullOutcome.${result.outcome}`, { name: project.name, detail: result.detail ?? '', files: (result.blockers ?? []).join(', ') });
    });

  // Asked already, by the panel's own Switch / Keep: the yes is given.
  const switchTo = (branch: string) => act(async () => (await switchBranchSaying(project, state?.branch ?? null, branch, state?.defaultBranch ?? branch, async () => true)) ?? '');

  if (!state) {
    return <p className="muted">{t('projects.notCheckout')}</p>;
  }

  const elsewhere = state.branch !== state.defaultBranch;
  const from = state.branch ?? t('projects.detached');
  const extras = branchExtras(state);

  return (
    <div className="checkout-panel">
      <div className="checkout-head">
        <span className={elsewhere ? 'project-chip warn' : 'project-chip'}>
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="4" cy="4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="4" cy="12" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="12" cy="6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M4 6v4M12 8c0 2-3 2-6.5 3" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          {from}
        </span>
        {state.upstream ? <span className="branch-extras">{t('projects.tracks', { upstream: state.upstream })}</span> : null}
      </div>
      <p className="checkout-root">{project.root}</p>
      <p className={state.changed > 0 ? 'branch-extras warn' : 'branch-extras'}>{extras || t('projects.clean')}</p>

      {asking ? (
        <div className="checkout-ask">
          <p>{t('projects.switchAsk', { name: project.name, from, branch: asking })}</p>
          <div className="checkout-actions">
            <button type="button" className="project-git-action" onClick={() => void switchTo(asking)}>
              {t('projects.switchYes')}
            </button>
            <button type="button" className="project-git-action quiet" onClick={() => setAsking(null)}>
              {t('projects.switchNo', { from })}
            </button>
          </div>
        </div>
      ) : (
        <div className="checkout-actions">
          {state.branch && state.upstream ? (
            <button type="button" className="project-git-action quiet" disabled={working} data-tip={t('projects.pullHint', { branch: state.branch })} onClick={() => void pull()}>
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 2v9M4.5 7.5 8 11l3.5-3.5M3 14h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {t('projects.pull')}
            </button>
          ) : null}
          {elsewhere ? (
            <button type="button" className="project-git-action" disabled={working} data-tip={t('projects.switchHint', { branch: state.defaultBranch, from })} onClick={() => setAsking(state.defaultBranch)}>
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2.5 5h9M9 2.5 11.5 5 9 7.5M13.5 11h-9M7 8.5 4.5 11 7 13.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {t('projects.switch', { branch: state.defaultBranch })}
            </button>
          ) : null}
          <button type="button" className="project-git-action quiet" disabled={working} aria-expanded={picking} data-tip={t('projects.pickHint')} onClick={() => setPicking(!picking)}>
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="4" cy="4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="4" cy="12" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="12" cy="6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M4 6v4M12 8c0 2-3 2-6.5 3" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
            {t('projects.pick')}
          </button>
        </div>
      )}

      {picking && !asking ? <BranchPicker root={project.root} onPick={(branch) => setAsking(branch)} /> : null}

      {working ? <p className="branch-extras">{t('projects.working')}</p> : null}
      {notice ? (
        <p className="checkout-notice" role="status">
          {notice}
        </p>
      ) : null}
      <p className="checkout-hint">{t('projects.menuHint')}</p>
    </div>
  );
}

