import { type UIEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import projectText from '../../../locales/en-US/project.json';
import settingsText from '../../../locales/en-US/settings.json';
import type { Project } from '../../project/project.ts';
import { createT } from '../../shared/i18n.ts';
import { message } from '../../ui/module.ts';
import type { ProjectFileCheck, ProjectFileProblem, ProjectFileView } from './api.ts';
import './projectFile.css';

const t = createT(settingsText);
const tp = createT(projectText);

/** How often the file on disk is looked at again while this section is open. */
const DiskCheckMs = 4_000;

/** How long typing pauses before the text is checked. */
const CheckDelayMs = 300;

/** A problem in the words `fluxon project` uses. */
function problemWords(problem: ProjectFileProblem): string {
  try {
    return (tp as (key: string, values?: Record<string, string | number>) => string)(`problems.${problem.code}`, { ...problem.values });
  } catch {
    return problem.code;
  }
}

/** What Fluxon read from the file, a line per thing, so a misreading shows at a glance. */
function Understood({ project }: { readonly project: Project }) {
  const marketing = project.versions.marketing;

  return (
    <ul className="pf-understood">
      {project.apps.map((app) => (
        <li key={app.key}>
          <strong>{t('projectFile.app', { key: app.key, framework: tp(`framework.${app.framework}`), root: app.root })}</strong>
          {app.android ? (
            <span>
              {app.android.versionCodeBase > 0
                ? t('projectFile.androidBase', { id: app.android.id, module: app.android.module, root: app.android.root, base: app.android.versionCodeBase })
                : t('projectFile.android', { id: app.android.id, module: app.android.module, root: app.android.root })}
            </span>
          ) : null}
          {app.ios ? <span>{t('projectFile.ios', { id: app.ios.id, scheme: app.ios.scheme, root: app.ios.root })}</span> : null}
        </li>
      ))}
      <li>
        <span>{marketing ? t('projectFile.versionFrom', { file: marketing.key ? `${marketing.file}#${marketing.key}` : marketing.file }) : t('projectFile.noVersion')}</span>
        <span>{t(`projectFile.numbers.${project.versions.numbers}`)}</span>
        {project.recipes.length > 0 ? <span>{t('projectFile.recipes', { count: project.recipes.length })}</span> : null}
        <span>
          {t('projectFile.devices', {
            links: project.devices.links.length,
            pushes: project.devices.pushes.length,
            typing: project.devices.typing.length,
            wear: project.devices.wear ? t('projectFile.wear') : '',
          })}
        </span>
      </li>
    </ul>
  );
}

/**
 * Settings → Project file (2026-12-01): the tab's fluxon.yaml, what Fluxon read from it, and
 * the text itself to change, checked as you type with each problem on its line.
 *
 * Saved exactly as typed (projectFile.ts), so comments and layout stay; only when it has no
 * error; and only over the text it was opened on: a file changed on disk since says so,
 * with Reload, and is never overwritten. While nothing is changed here, a change on disk is
 * simply shown. Open in editor and Show the folder are there for anything bigger.
 */
export function ProjectFileSection() {
  const [disk, setDisk] = useState<ProjectFileView | null>(null);
  const [text, setText] = useState('');
  const [check, setCheck] = useState<ProjectFileCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState<'save' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);

  const dirty = disk !== null && text !== disk.text;

  const load = useCallback(async () => {
    try {
      const view = await window.fluxon.settings.projectFile();

      setDisk(view);
      setText(view.text);
      setCheck(view);
      setMoved(false);
      setError(null);
    } catch (caught) {
      setError(message(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Checked a moment after typing stops; the file on disk is never touched for this.
  useEffect(() => {
    if (!disk || !dirty) {
      return;
    }

    setChecking(true);

    const timer = setTimeout(() => {
      window.fluxon.settings.checkProjectText(text).then(
        (result) => {
          setCheck(result);
          setChecking(false);
        },
        () => setChecking(false),
      );
    }, CheckDelayMs);

    return () => clearTimeout(timer);
  }, [text, disk, dirty]);

  // The file on disk, looked at again now and then: taken as it is when nothing here is
  // changed, and said when something is.
  useEffect(() => {
    const timer = setInterval(() => {
      void window.fluxon.settings
        .projectFile()
        .then((view) => {
          if (!disk || view.stamp === disk.stamp) {
            return;
          }

          if (dirty) {
            setMoved(true);
          } else {
            setDisk(view);
            setText(view.text);
            setCheck(view);
          }
        })
        .catch(() => undefined);
    }, DiskCheckMs);

    return () => clearInterval(timer);
  }, [disk, dirty]);

  const problems = check?.problems ?? [];
  const errors = problems.filter((problem) => problem.severity === 'error');
  const warnings = problems.filter((problem) => problem.severity === 'warning');
  const lines = useMemo(() => text.split('\n').length, [text]);
  const byLine = useMemo(() => new Map(problems.map((problem) => [problem.line, problem.severity])), [problems]);

  const save = async () => {
    if (!disk) {
      return;
    }

    setBusy('save');
    setError(null);
    setNotice(null);

    try {
      const view = await window.fluxon.settings.saveProjectFile(text, disk.stamp);

      setDisk(view);
      setText(view.text);
      setCheck(view);
      setNotice(t('projectFile.saved'));
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(null);
    }
  };

  /** Puts the cursor at the start of a line and scrolls it into view. */
  const goTo = (line: number) => {
    const element = area.current;

    if (!element) {
      return;
    }

    const at = text.split('\n').slice(0, line - 1).reduce((sum, each) => sum + each.length + 1, 0);
    const end = at + (text.split('\n')[line - 1]?.length ?? 0);

    element.focus();
    element.setSelectionRange(at, end);

    const height = element.scrollHeight / Math.max(1, lines);

    element.scrollTop = Math.max(0, (line - 4) * height);
  };

  const scrolled = (event: UIEvent<HTMLTextAreaElement>) => {
    if (gutter.current) {
      gutter.current.scrollTop = event.currentTarget.scrollTop;
    }
  };

  if (error && !disk) {
    return <p className="problem">{error}</p>;
  }

  if (!disk) {
    return <p className="muted small">{t('projectFile.checking')}</p>;
  }

  if (!disk.exists) {
    return <p className="muted">{t('projectFile.none')}</p>;
  }

  return (
    <div className="pf">
      <div className="pf-bar">
        <code className="pf-path" title={disk.file}>
          {disk.file}
        </code>
        <span className={errors.length > 0 ? 'pf-state bad' : 'pf-state good'}>
          {checking
            ? t('projectFile.checking')
            : errors.length > 0
              ? t('projectFile.errors', { count: errors.length })
              : t('projectFile.clean')}
          {warnings.length > 0 && !checking ? ` · ${t('projectFile.warnings', { count: warnings.length })}` : ''}
        </span>
        {dirty ? <span className="pf-state edited">{t('projectFile.edited')}</span> : null}
        <span className="pf-fill" />
        <button type="button" className="secondary" onClick={() => void window.fluxon.settings.openProjectFile().catch((caught: unknown) => setError(message(caught)))}>
          {t('projectFile.open')}
        </button>
        <button type="button" className="secondary" onClick={() => void window.fluxon.settings.revealProjectFile()}>
          {t('projectFile.reveal')}
        </button>
      </div>

      {moved ? (
        <p className="pf-moved" role="alert">
          {t('projectFile.changedOnDisk')}{' '}
          <button type="button" className="link" onClick={() => void load()}>
            {t('projectFile.reload')}
          </button>
        </p>
      ) : null}

      {/*
        The editor fills what is left of the page and scrolls on its own; problems and what
        Fluxon read sit beside it and scroll on theirs. The page itself never scrolls here,
        which gave two scrollbars side by side.
      */}
      <div className="pf-body">
        <div className="pf-left">
      <div className="pf-editor">
        <div className="pf-gutter" ref={gutter} aria-hidden="true">
          {Array.from({ length: lines }, (_, index) => {
            const mark = byLine.get(index + 1);

            return (
              <div key={index} className={mark ? `pf-num ${mark}` : 'pf-num'}>
                {index + 1}
              </div>
            );
          })}
        </div>
        <textarea
          ref={area}
          className="pf-text"
          aria-label={t('projectFile.editor')}
          value={text}
          spellCheck={false}
          wrap="off"
          onScroll={scrolled}
          onChange={(event) => {
            setText(event.target.value);
            setNotice(null);
          }}
          onKeyDown={(event) => {
            // Tab indents with two spaces, as YAML wants, rather than leaving the editor.
            if (event.key === 'Tab' && !event.shiftKey) {
              event.preventDefault();

              const element = event.currentTarget;
              const { selectionStart, selectionEnd } = element;
              const next = `${text.slice(0, selectionStart)}  ${text.slice(selectionEnd)}`;

              setText(next);
              requestAnimationFrame(() => element.setSelectionRange(selectionStart + 2, selectionStart + 2));
            }

            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();

              if (dirty && errors.length === 0 && !checking) {
                void save();
              }
            }
          }}
        />
      </div>

      <div className="pf-actions">
        {error ? <p className="problem">{error}</p> : null}
        {notice ? <p className="pf-notice">{notice}</p> : null}
        <span className="pf-fill" />
        <button type="button" className="secondary" disabled={!dirty || busy !== null} title={t('projectFile.revertHint')} onClick={() => (setText(disk.text), setCheck(disk), setNotice(null))}>
          {t('projectFile.revert')}
        </button>
        <button type="button" disabled={!dirty || errors.length > 0 || checking || busy !== null || moved} onClick={() => void save()}>
          {busy === 'save' ? t('projectFile.saving') : t('projectFile.save')}
        </button>
      </div>
        </div>

        <aside className="pf-side">
      {problems.length > 0 ? (
        <ul className="pf-problems">
          {problems.map((problem, index) => (
            <li key={index} className={problem.severity}>
              <button type="button" className="link" title={t('projectFile.goTo', { line: problem.line })} onClick={() => goTo(problem.line)}>
                {t('projectFile.line', { line: problem.line })}
              </button>{' '}
              {problemWords(problem)}
            </li>
          ))}
        </ul>
      ) : null}

      <section className="pf-read">
        <h3>{t('projectFile.understood')}</h3>
        {check?.project ? <Understood project={check.project} /> : <p className="muted small">{t('projectFile.notRead')}</p>}
      </section>
        </aside>
      </div>
    </div>
  );
}
