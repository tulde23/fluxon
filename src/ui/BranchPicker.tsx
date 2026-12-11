import { useEffect, useState } from 'react';

import shellText from '../../locales/en-US/shell.json';
import type { BranchList } from '../engine/checkout.ts';
import { createT } from '../shared/i18n.ts';
import './branch-picker.css';

const t = createT(shellText);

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
 * Asks, then puts a project's checkout on `branch` (engine/checkout.ts: refused with
 * uncommitted changes or a build running, never discards, merges or resets) and says what
 * came of it, or null when the person said no. Builds' branch menu and the checkout panel
 * both switch through here, so they ask and answer in the same words.
 */
export async function switchBranchSaying(
  project: { readonly root: string; readonly name: string },
  from: string | null,
  branch: string,
  defaultBranch: string,
  confirm: (question: string) => Promise<boolean>,
): Promise<string | null> {
  if (!(await confirm(t('projects.switchAsk', { name: project.name, from: from ?? t('projects.detached'), branch })))) {
    return null;
  }

  const report = branch === defaultBranch ? await window.fluxon.settings.switchToDefault(project.root) : await window.fluxon.settings.switchBranch(project.root, branch);

  return t(`projects.outcome.${report.outcome}`, { name: project.name, to: report.to, detail: report.detail ?? '' });
}

/**
 * Every branch a checkout can go to, fetched when it opens (2026-12-11): this PC's, newest
 * first, then origin's that have no branch here yet (switching to one makes a branch tracking
 * it). A filter narrows a long list; the current branch is shown and can't be picked.
 */
export function BranchPicker({ root, onPick }: { readonly root: string; readonly onPick: (branch: string, list: BranchList) => void }) {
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
    return <p className="branch-picker-note problem">{error}</p>;
  }

  if (!list) {
    return <p className="branch-picker-note">{t('projects.fetching')}</p>;
  }

  const needle = filter.trim().toLowerCase();
  const shown = list.branches.filter((branch) => branch.name.toLowerCase().includes(needle));
  const groups = (['local', 'remote'] as const).map((where) => ({ where, branches: shown.filter((branch) => branch.where === where) })).filter((group) => group.branches.length > 0);

  return (
    <div className="branch-picker">
      <input
        className="field branch-filter"
        type="search"
        placeholder={t('projects.filter')}
        aria-label={t('projects.filter')}
        value={filter}
        autoFocus
        onChange={(event) => setFilter(event.target.value)}
        onKeyDown={(event) => {
          // Enter takes the only match, so typing a name and Enter switches to it.
          const only = shown.length === 1 ? shown[0] : undefined;

          if (event.key === 'Enter' && only && !(only.where === 'local' && only.name === list.current)) {
            onPick(only.name, list);
          }
        }}
      />
      {list.fetchError ? <p className="branch-picker-note warn">{t('projects.fetchFailed', { detail: list.fetchError })}</p> : null}
      {groups.length === 0 ? <p className="branch-picker-note">{t('projects.noBranches')}</p> : null}
      <div className="branch-list">
        {groups.map((group) => (
          <div key={group.where} role="group" aria-label={t(`projects.groups.${group.where}`)}>
            <div className="branch-group">{t(`projects.groups.${group.where}`)}</div>
            {group.branches.map((branch) => {
              const here = branch.where === 'local' && branch.name === list.current;

              return (
                <button key={`${branch.where}:${branch.name}`} type="button" className={here ? 'branch-item current' : 'branch-item'} disabled={here} aria-current={here ? 'true' : undefined} onClick={() => onPick(branch.name, list)}>
                  <span className="branch-item-name">{branch.name}</span>
                  {branch.name === list.defaultBranch ? <span className="branch-tag">{t('projects.defaultTag')}</span> : null}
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
