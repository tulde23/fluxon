import { useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { BranchList } from '../../engine/checkout.ts';
import type { OpenResult, ProjectBranch, WindowProject } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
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
export function CheckoutPanel({ project, pickAsked = 0 }: { readonly project: WindowProject; readonly pickAsked?: number }) {
  const [state, load] = useBranch(project.root);
  const [asking, setAsking] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  // Opened by Builds' Switch branch: straight to the list.
  useEffect(() => {
    if (pickAsked > 0) {
      setAsking(null);
      setPicking(true);
    }
  }, [pickAsked]);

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

  const switchTo = (branch: string) =>
    act(async () => {
      const report = branch === state?.defaultBranch ? await window.fluxon.settings.switchToDefault(project.root) : await window.fluxon.settings.switchBranch(project.root, branch);

      return t(`projects.outcome.${report.outcome}`, { name: project.name, to: report.to, detail: report.detail ?? '' });
    });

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

      {picking && !asking ? <BranchPicker root={project.root} current={state.branch} defaultBranch={state.defaultBranch} onPick={setAsking} /> : null}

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

/** How long ago a branch's newest commit was: `3 h`, `2 d`, `5 w`. */
function ago(iso: string): string {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000);

  if (!Number.isFinite(minutes)) {
    return '';
  }

  if (minutes < 60) {
    return t('projects.ago.minutes', { count: Math.round(minutes) });
  }

  if (minutes < 24 * 60) {
    return t('projects.ago.hours', { count: Math.round(minutes / 60) });
  }

  if (minutes < 14 * 24 * 60) {
    return t('projects.ago.days', { count: Math.round(minutes / (24 * 60)) });
  }

  return t('projects.ago.weeks', { count: Math.round(minutes / (7 * 24 * 60)) });
}

/**
 * Every branch the checkout can go to, fetched when it opens: this PC's, newest first, then
 * origin's that have no branch here yet (switching to one makes a branch tracking it). A filter
 * narrows a long list; the current branch is shown and can't be picked.
 */
function BranchPicker({ root, current, defaultBranch, onPick }: { readonly root: string; readonly current: string | null; readonly defaultBranch: string; readonly onPick: (branch: string) => void }) {
  const [list, setList] = useState<BranchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let live = true;

    window.fluxon.settings.projectBranchList(root).then(
      (found) => live && setList(found),
      (failed: unknown) => live && setError(failed instanceof Error ? failed.message : String(failed)),
    );

    return () => {
      live = false;
    };
  }, [root]);

  if (error) {
    return <p className="checkout-notice">{error}</p>;
  }

  if (!list) {
    return <p className="branch-extras">{t('projects.fetching')}</p>;
  }

  const needle = filter.trim().toLowerCase();
  const shown = list.branches.filter((branch) => branch.name.toLowerCase().includes(needle));
  const groups = (['local', 'remote'] as const).map((where) => ({ where, branches: shown.filter((branch) => branch.where === where) })).filter((group) => group.branches.length > 0);

  return (
    <div className="branch-picker">
      <input className="field branch-filter" type="search" placeholder={t('projects.filter')} aria-label={t('projects.filter')} value={filter} autoFocus onChange={(event) => setFilter(event.target.value)} />
      {list.fetchError ? <p className="branch-extras warn">{t('projects.fetchFailed', { detail: list.fetchError })}</p> : null}
      {groups.length === 0 ? <p className="branch-extras">{t('projects.noBranches')}</p> : null}
      <div className="branch-list">
        {groups.map((group) => (
          <div key={group.where} role="group" aria-label={t(`projects.groups.${group.where}`)}>
            <div className="branch-group">{t(`projects.groups.${group.where}`)}</div>
            {group.branches.map((branch) => {
              const here = branch.where === 'local' && branch.name === current;

              return (
                <button key={`${branch.where}:${branch.name}`} type="button" className={here ? 'branch-item current' : 'branch-item'} disabled={here} aria-current={here ? 'true' : undefined} onClick={() => onPick(branch.name)}>
                  <span className="branch-item-name">{branch.name}</span>
                  {branch.name === defaultBranch ? <span className="branch-tag">{t('projects.defaultTag')}</span> : null}
                  {here ? <span className="branch-tag on">{t('projects.currentTag')}</span> : null}
                  <span className="branch-item-when">{ago(branch.date)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
