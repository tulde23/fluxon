import { useEffect, useMemo, useRef, useState } from 'react';

import createText from '../../../locales/en-US/create.json';
import type { NewProjectStart } from '../../modules/settings/api.ts';
import { type CreateFailure, type CreateStep, CreateSteps, failureText, problemText } from '../../project/createWords.ts';
import type { RequestProblem, ScaffoldKind } from '../../project/scaffold.ts';
import { createT } from '../../shared/i18n.ts';
import './setup.css';
import './newProject.css';

const t = createT(createText);

// The page's own copies of scaffold.ts's pure helpers: that file reads the disk, so the page doesn't import its values.
const Kinds: readonly ScaffoldKind[] = ['expo', 'react-native', 'flutter', 'android', 'ios'];
const Generated: readonly ScaffoldKind[] = ['expo', 'react-native', 'flutter'];
const folderNameOf = (displayName: string): string =>
  displayName.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 40).replace(/-+$/, '');
const suggestedId = (name: string): string => `com.example.${name.replace(/[^a-z0-9]/g, '') || 'app'}`;

type Field = 'kind' | 'displayName' | 'name' | 'id' | 'parent' | 'owner' | 'account';

const FieldOf: Record<RequestProblem['code'], Field> = {
  kind: 'kind',
  displayName: 'displayName',
  name: 'name',
  flutterName: 'name',
  exists: 'name',
  id: 'id',
  idKeyword: 'id',
  parent: 'parent',
  owner: 'owner',
  account: 'account',
};

type Phase = { readonly at: 'form' } | { readonly at: 'running' } | { readonly at: 'failed'; readonly failure: CreateFailure; readonly folder?: string } | { readonly at: 'done'; readonly folder: string };

/** The most lines of a generator's output kept on screen: npm alone prints thousands. */
const MaxLines = 500;

/**
 * A new project (2026-12-02), from a New tab: what kind of app, its names and id, where,
 * and whether it gets a GitHub repository. Making it is `fluxon new`'s work in main
 * (src/main/newProject.ts); this page shows its steps and output, then opens the project
 * in this tab.
 */
export function NewProject({ onBack }: { readonly onBack: () => void }) {
  const [start, setStart] = useState<NewProjectStart | null>(null);
  const [kind, setKind] = useState<ScaffoldKind>('expo');
  const [displayName, setDisplayName] = useState('');
  const [name, setName] = useState<string | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [parent, setParent] = useState('');
  const [github, setGithub] = useState(false);
  const [account, setAccount] = useState('');
  const [owner, setOwner] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [problems, setProblems] = useState<readonly RequestProblem[]>([]);
  const [tried, setTried] = useState(false);
  const [phase, setPhase] = useState<Phase>({ at: 'form' });
  const [step, setStep] = useState<CreateStep | null>(null);
  const [lines, setLines] = useState<readonly string[]>([]);
  const log = useRef<HTMLPreElement>(null);

  // A name or id the person hasn't typed follows the app's name; one they have, stays.
  const folder = name ?? folderNameOf(displayName);
  const appId = id ?? suggestedId(folder);
  const repoOwner = owner ?? account;
  const accounts = start?.accounts ?? null;

  const request = useMemo(
    () => ({
      kind,
      displayName: displayName.trim(),
      name: folder,
      id: appId.trim(),
      parent,
      ...(github ? { github: { owner: repoOwner.trim(), account, visibility } } : {}),
    }),
    [kind, displayName, folder, appId, parent, github, repoOwner, account, visibility],
  );

  useEffect(() => {
    void window.fluxon.settings.newProjectStart().then((found) => {
      setStart(found);
      setParent((current) => current || found.parent);
      setAccount((current) => current || (found.accounts?.find((each) => each.active) ?? found.accounts?.[0])?.login || '');
    });
  }, []);

  useEffect(() => {
    let current = true;
    void window.fluxon.settings.checkNewProject(request).then((found) => {
      if (current) {
        setProblems(found);
      }
    });

    return () => {
      current = false;
    };
  }, [request]);

  useEffect(
    () =>
      window.fluxon.settings.onNewProjectProgress((event) => {
        if (event.type === 'step') {
          setStep(event.step);
        } else if (event.text.trim() !== '') {
          setLines((before) => [...before, event.text].slice(-MaxLines));
        }
      }),
    [],
  );

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [lines]);

  // A field's problem shows once it has something in it, or after Create was tried.
  const filled: Record<Field, boolean> = { kind: true, displayName: displayName !== '', name: folder !== '', id: appId !== '', parent: parent !== '', owner: repoOwner !== '', account: true };
  const problemFor = (field: Field): string | undefined => {
    const found = problems.find((problem) => FieldOf[problem.code] === field);

    return found && (tried || filled[field]) ? problemText(t, found) : undefined;
  };

  const create = async () => {
    setTried(true);

    if (problems.length > 0) {
      return;
    }

    setLines([]);
    setStep(null);
    setPhase({ at: 'running' });

    const result = await window.fluxon.settings.createNewProject(request);

    if ('problems' in result) {
      setProblems(result.problems);
      setPhase({ at: 'form' });
    } else if (!result.ok) {
      setPhase({ at: 'failed', failure: result.failure, ...(result.folder ? { folder: result.folder } : {}) });
    } else {
      setPhase({ at: 'done', folder: result.folder });
      await window.fluxon.settings.openProject(result.folder, 'here');
    }
  };

  const chooseParent = async () => {
    const chosen = await window.fluxon.settings.chooseNewParent(parent);

    if (chosen) {
      setParent(chosen);
    }
  };

  const separator = parent.includes('\\') ? '\\' : '/';
  const target = parent && folder ? `${parent.replace(/[\\/]+$/, '')}${separator}${folder}` : '';
  const busy = phase.at === 'running' || phase.at === 'done';
  const reached = step ? CreateSteps.indexOf(step) : -1;
  const steps = CreateSteps.filter((each) => each !== 'github' || github);

  const input = (field: Field, label: string, value: string, onChange: (value: string) => void, hint?: string) => {
    const problem = problemFor(field);

    return (
      <label className="setup-field">
        <span>{label}</span>
        <input value={value} disabled={busy} spellCheck={false} aria-invalid={problem ? true : undefined} className={problem ? 'invalid' : undefined} onChange={(event) => onChange(event.target.value)} />
        {problem ? <span className="setup-problem">{problem}</span> : hint ? <span className="setup-hint">{hint}</span> : null}
      </label>
    );
  };

  return (
    <div className="setup">
      <nav className="setup-steps" aria-label={t('page.title')}>
        <h1>{t('page.title')}</h1>
        {phase.at === 'form' ? (
          <p className="setup-hint">{t('page.lead')}</p>
        ) : (
          <ol>
            {steps.map((each, index) => {
              const done = phase.at === 'done' || CreateSteps.indexOf(each) < reached;
              const now = phase.at !== 'done' && each === step;
              const stopped = phase.at === 'failed' && now;

              return (
                <li key={each}>
                  <span className={now ? 'setup-step current' : 'setup-step'} aria-current={now ? 'step' : undefined}>
                    <span className={done ? 'setup-num done' : stopped ? 'setup-num failed' : now ? 'setup-num current' : 'setup-num'}>{done ? '✓' : stopped ? '×' : index + 1}</span>
                    {t(`steps.${each}`)}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </nav>

      <main className="setup-main">
        {phase.at === 'form' ? (
          <>
            <fieldset className="setup-card new-kinds">
              <legend>{t('page.kind')}</legend>
              {Kinds.map((each) => (
                <label key={each} className={each === kind ? 'new-kind chosen' : 'new-kind'}>
                  <input type="radio" name="kind" checked={each === kind} onChange={() => setKind(each)} />
                  <span className="new-kind-label">{t(`kinds.${each}.label`)}</span>
                  <span className="setup-hint">{t(`kinds.${each}.text`)}</span>
                </label>
              ))}
            </fieldset>

            <section className="setup-card">
              <div className="setup-grid">
                {input('displayName', t('page.displayName'), displayName, setDisplayName, t('page.displayNameHint'))}
                {input('name', t('page.name'), folder, (value) => setName(value.trim().toLowerCase()), t('page.nameHint'))}
                {input('id', t('page.id'), appId, (value) => setId(value.trim()), t('page.idHint'))}
              </div>
            </section>

            <section className="setup-card">
              <div className="setup-field">
                <span>{t('page.parent')}</span>
                <div className="new-parent">
                  <code>{parent}</code>
                  <button type="button" className="setup-button" onClick={() => void chooseParent()}>
                    {t('page.choose')}
                  </button>
                </div>
                {problemFor('parent') ? <span className="setup-problem">{problemFor('parent')}</span> : target ? <span className="setup-hint">{t('page.folder', { folder: target })}</span> : null}
              </div>
            </section>

            <section className="setup-card">
              <p className="setup-hint new-note">{t('page.git')}</p>
              {accounts && accounts.length > 0 ? (
                <>
                  <label className="setup-choice">
                    <input type="checkbox" checked={github} onChange={(event) => setGithub(event.target.checked)} />
                    <span>{t('page.github')}</span>
                  </label>
                  {github ? (
                    <div className="setup-grid">
                      <label className="setup-field">
                        <span>{t('page.account')}</span>
                        <select value={account} onChange={(event) => setAccount(event.target.value)}>
                          {accounts.map((each) => (
                            <option key={each.login} value={each.login}>
                              {each.login}
                            </option>
                          ))}
                        </select>
                      </label>
                      {input('owner', t('page.owner'), repoOwner, (value) => setOwner(value.trim()), t('page.ownerHint'))}
                      <div className="setup-field">
                        <span>&nbsp;</span>
                        <div className="new-visibility">
                          <label className="setup-choice">
                            <input type="radio" name="visibility" checked={visibility === 'private'} onChange={() => setVisibility('private')} />
                            <span>{t('page.private')}</span>
                          </label>
                          <label className="setup-choice">
                            <input type="radio" name="visibility" checked={visibility === 'public'} onChange={() => setVisibility('public')} />
                            <span>{t('page.public')}</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </>
              ) : start ? (
                <p className="setup-hint">{t('page.noGh')}</p>
              ) : null}
            </section>

            {kind !== 'android' ? <p className="setup-hint new-note">{t('page.iosOnMac')}</p> : null}
            {Generated.includes(kind) ? <p className="setup-hint new-note">{t('page.slow')}</p> : null}

            <div className="setup-actions">
              <button type="button" className="setup-button" onClick={onBack}>
                {t('page.back')}
              </button>
              <button type="button" className="setup-button primary" disabled={!start || (tried && problems.length > 0)} onClick={() => void create()}>
                {t('page.create')}
              </button>
            </div>
          </>
        ) : (
          <>
            {lines.length > 0 || phase.at === 'running' ? (
              <pre ref={log} className="new-log" aria-live="polite">
                {lines.join('\n')}
              </pre>
            ) : null}
            {phase.at === 'running' ? <p className="setup-hint">{t('page.creating')}</p> : null}
            {phase.at === 'done' ? <p className="setup-good">{t('page.done', { name: displayName })}</p> : null}
            {phase.at === 'failed' ? (
              <>
                <p className="setup-problem" role="alert">
                  <strong>{t('page.failedTitle')}.</strong> {failureText(t, phase.failure)}
                </p>
                <div className="setup-actions">
                  <button type="button" className="setup-button" onClick={() => setPhase({ at: 'form' })}>
                    {t('page.tryAgain')}
                  </button>
                  {phase.folder ? (
                    <button type="button" className="setup-button primary" onClick={() => void window.fluxon.settings.openProject(phase.folder as string, 'here')}>
                      {t('page.open')}
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
