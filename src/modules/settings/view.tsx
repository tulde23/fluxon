import mark from '../../../assets/mark.svg';
import { type ComponentType, type FormEvent, useCallback, useEffect, useState } from 'react';

import settingsText from '../../../locales/en-US/settings.json';
import { createT } from '../../shared/i18n.ts';
import { LocalFolderKeys, ProjectSettingKeys, type SettingCheck, type SettingKey, type SettingScope, type SettingState } from '../../shared/settings.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { useAppEvent } from '../../ui/useAppEvent.ts';
import type { SettingsSnapshot, UpdateProgress, UpdateState } from './api.ts';
import { KeysSection } from './KeysSection.tsx';
import { ProjectFileSection } from './ProjectFileSection.tsx';
import { checkWords, savedWords, sourceWords } from './words.ts';
import './settings.css';

const t = createT(settingsText);

const Tick = 'M20 6 9 17l-5-5';
const Cross = 'M18 6 6 18M6 6l12 12';

function Glyph({ path, size = 14 }: { readonly path: string; readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

/** What a row last said, after a check, a save or a reset. */
type Outcome = { readonly kind: 'check'; readonly check: SettingCheck } | { readonly kind: 'note'; readonly text: string };

/**
 * One setting: what is in use and where it came from, the saved value in a field, and
 * its own result line. The field holds the *saved* value, not the effective one, so an
 * empty field means "nothing saved" and Save on it is never a silent copy of a default.
 */
function SettingRow({
  state,
  scope,
  onSnapshot,
}: {
  readonly state: SettingState;

  /** Whom Save and Reset are for: this window's project, or the app. */
  readonly scope: SettingScope;
  readonly onSnapshot: (next: SettingsSnapshot) => void;
}) {
  const [draft, setDraft] = useState(state.saved ?? '');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A save elsewhere (another row's, or `fluxon settings set`) refreshes the field.
  useEffect(() => setDraft(state.saved ?? ''), [state.saved]);

  const local = LocalFolderKeys.includes(state.key);

  // The GitHub account is offered from the accounts signed in to gh, as suggestions on
  // the field (a datalist), so a login gh does not hold can still be typed and checked.
  const [choices, setChoices] = useState<readonly string[]>([]);

  useEffect(() => {
    if (state.key !== 'githubAccount') {
      return;
    }

    window.fluxon.settings.choices(state.key).then(setChoices, () => setChoices([]));
  }, [state.key]);

  const listId = choices.length > 0 ? `settings-choices-${state.key}` : undefined;

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);

    try {
      await work();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  };

  const save = (event?: FormEvent) => {
    event?.preventDefault();

    void act(async () => {
      const result = await window.fluxon.settings.save(state.key, draft, scope);

      onSnapshot(result.snapshot);
      setOutcome(result.check.status === 'ok' ? { kind: 'note', text: t('saved') } : { kind: 'check', check: result.check });
    });
  };

  const reset = () =>
    void act(async () => {
      onSnapshot(await window.fluxon.settings.reset(state.key, scope));
      setOutcome({ kind: 'note', text: t('reset') });
    });

  const check = () =>
    void act(async () => {
      setOutcome({ kind: 'check', check: await window.fluxon.settings.check(state.key, draft) });
    });

  const browse = () =>
    void act(async () => {
      const chosen = await window.fluxon.settings.browse(state.key, draft || state.value || undefined);

      if (chosen) {
        setDraft(chosen);
        setOutcome(null);
      }
    });

  const saved = savedWords(t, state);
  const good = outcome?.kind === 'note' || outcome?.check.status === 'ok';

  return (
    <form className="settings-row" onSubmit={save}>
      <div className="settings-head">
        <span className="name">{t(`keys.${state.key}.label`)}</span>
        {/* A project row without its own value is using the app's, or for the Mac checkout, which has no app value, has none. */}
        <span className={`badge settings-source ${state.source}`}>
          {scope === 'project' && state.source !== 'project' ? (state.key === 'macRepo' ? t('source.notSet') : t('source.app')) : sourceWords(t, state)}
        </span>
      </div>
      <p className="muted small settings-hint">{t(`keys.${state.key}.hint`)}</p>
      {scope === 'app' && (ProjectSettingKeys as readonly string[]).includes(state.key) && <p className="muted small settings-hint">{t('appDefault')}</p>}

      <div className="settings-inuse">
        <span className="muted small">{t('inUse')}</span>
        <code className={state.value ? undefined : 'none'} data-tip={state.value ?? undefined}>
          {state.value ?? t('nothingFound')}
        </code>
      </div>

      {saved && <p className="settings-note">{saved}</p>}
      {state.ignoredEnv && <p className="settings-note">{t('ignoredEnv', { name: state.ignoredEnv })}</p>}

      <label className="settings-field">
        <span className="muted small">{t('savedLabel')}</span>
        <div className="row">
          <input
            className="field mono grow"
            value={draft}
            spellCheck={false}
            placeholder={state.value ?? undefined}
            list={listId}
            onChange={(event) => {
              setDraft(event.target.value);
              setOutcome(null);
            }}
          />
          {listId && (
            <datalist id={listId}>
              {choices.map((choice) => (
                <option key={choice} value={choice} />
              ))}
            </datalist>
          )}
          {local && (
            <IconButton label={t('actions.browse')} path={Glyphs.folder} disabled={busy} onClick={browse} />
          )}
          <IconButton label={local || state.key === 'githubAccount' ? t('actions.check') : t('actions.test')} path={Glyphs.check} disabled={busy} onClick={check} />
          <IconButton
            type="submit"
            tone="primary"
            label={t('actions.save')}
            path={Glyphs.save}
            disabled={busy || draft.trim() === (state.saved ?? '') || !draft.trim()}
          />
          <IconButton label={t('actions.reset')} path={Glyphs.reset} disabled={busy || state.saved === undefined} onClick={reset} />
        </div>
      </label>

      {busy && (
        <p className="muted small settings-result">
          <FluxSpinner size={14} />
          {t('checking')}
        </p>
      )}
      {!busy && outcome && (
        <p className={`settings-result ${good ? 'good' : 'bad'}`}>
          <Glyph path={good ? Tick : Cross} />
          {outcome.kind === 'note' ? outcome.text : checkWords(t, outcome.check)}
        </p>
      )}
      {error && <p className="problem">{common('error', { error })}</p>}
    </form>
  );
}

/**
 * The dialog's sections, down its left side, and the settings each one holds (2026-11-24):
 * This project first, what the window's project sets for itself, then the app's. The
 * repository has no section: a window's project is the folder it opened. Keys (2026-11-30)
 * is the project's too: the keys its fluxon.yaml uses, against Keylo (KeysSection.tsx).
 */
export const SettingsSections = ['project', 'keys', 'projectFile', 'android', 'mac', 'github', 'doctor', 'about'] as const;

export type SettingsSection = (typeof SettingsSections)[number];

const AppKeys: Record<Exclude<SettingsSection, 'about' | 'project' | 'keys' | 'projectFile' | 'doctor'>, readonly SettingKey[]> = {
  android: ['androidSdk'],
  // The Mac's checkout is each project's own, under This project (2026-12-04).
  mac: ['macHost'],
  github: ['githubAccount'],
};

/** Which group of the nav a section sits in. */
const GroupOf: Record<SettingsSection, 'project' | 'app'> = { project: 'project', keys: 'project', projectFile: 'project', android: 'app', mac: 'app', github: 'app', doctor: 'app', about: 'app' };

/** Megabytes with one decimal, as a sentence shows them. */
const megabytes = (bytes: number): string => (bytes / 1024 ** 2).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** What an update in progress says, stage by stage (update.ts). */
function progressWords(progress: UpdateProgress): string {
  const version = progress.version ?? '';

  if (progress.stage === 'finding') {
    return t('update.finding');
  }

  if (progress.stage === 'restarting') {
    return t('update.restarting', { version });
  }

  const received = megabytes(progress.received ?? 0);

  return progress.total ? t('update.downloadingOf', { version, received, total: megabytes(progress.total) }) : t('update.downloading', { version, received });
}

/**
 * About: which Fluxon this is, whether a newer one is released, and where the
 * settings are kept (2026-11-20, update.ts). Main looks for updates by itself at start and
 * every few hours; Check for updates asks GitHub now.
 */
function About({ file }: { readonly file?: string }) {
  const [version, setVersion] = useState<string | null>(null);
  const [state, setState] = useState<UpdateState | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.fluxon.settings.version().then(setVersion, () => undefined);
    window.fluxon.settings.checkUpdate().then(setState, (caught: unknown) => setError(message(caught)));

    const offChecked = window.fluxon.events.on('update.checked', setState);
    const offProgress = window.fluxon.events.on('update.progress', setProgress);

    return () => {
      offChecked();
      offProgress();
    };
  }, []);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setProgress(null);

    try {
      await work();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  };

  const check = () => void act(async () => setState(await window.fluxon.settings.checkUpdate(true)));

  const update = () =>
    void act(async () => {
      if (state?.latest && (await askConfirm(t('update.confirm', { version: state.latest }), { danger: false }))) {
        await window.fluxon.settings.applyUpdate();
      }
    });

  const status = busy && progress
    ? progressWords(progress)
    : busy || !state
    ? t('checking')
    : state.problem
      ? t('update.problem', { problem: state.problem })
      : state.available
        ? t('update.available', { version: state.latest ?? '' })
        : state.latest
          ? t('update.upToDate')
          : t('update.none');

  return (
    <div className="about">
      <div className="about-hero">
        <img className="about-mark" src={mark} alt="" />
        <div>
          <div className="about-name">{t('update.title', { version: version ?? state?.current ?? '' })}</div>
          <div className="muted small">{t('about.tagline')}</div>
        </div>
      </div>

      <section className="settings-row">
        <div className="settings-head">
          <span className="name">{t('about.updates')}</span>
        </div>
        <p className="muted small settings-hint">{state && !state.canApply ? t('update.fromSource') : t('update.hint')}</p>
        <p className={`settings-result ${!busy && state?.available ? 'good' : !busy && state?.problem ? 'bad' : ''}`}>
          {busy && <FluxSpinner size={14} />}
          {status}
        </p>
        {busy && progress?.stage === 'downloading' && progress.total ? <progress className="update-progress" value={progress.received ?? 0} max={progress.total} /> : null}
        <div className="row">
          <IconButton showLabel label={t('update.check')} path={Glyphs.refresh} disabled={busy} onClick={check} />
          {state?.available && state.canApply && (
            <IconButton tone="primary" showLabel label={t('update.apply')} path={Glyphs.download} disabled={busy} onClick={update} />
          )}
        </div>
        {error && <p className="problem">{common('error', { error })}</p>}
      </section>

      {file && (
        <section className="settings-row">
          <div className="settings-head">
            <span className="name">{t('about.file')}</span>
          </div>
          <p className="muted small settings-hint">{t('about.fileHint')}</p>
          <code className="settings-file">{file}</code>
        </section>
      )}
    </div>
  );
}

/** The cog: the settings. Also the top bar's button that opens them. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);

/** A small outline per section, in the nav. */
const SectionIcons: Record<SettingsSection, string> = {
  project: Glyphs.folder,
  keys: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4',
  projectFile: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4',
  android: 'M7 18V9a5 5 0 0 1 10 0v9a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1zM7 11h10M9.5 4.5 8 2.5M14.5 4.5 16 2.5',
  mac: 'M4 5h16v10H4zM2 19h20M10 15l-1 4M14 15l1 4',
  github: Glyphs.branch,
  doctor: 'M7 4h10a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4V3h6v1M9 13l2 2 4-4',
  about: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01',
};

/**
 * The settings, as a page of the tab (2026-12-01), between the project bar and the status
 * bar like every other screen: the sections down the left, the chosen one on the right. It
 * was a dialog over the tab from 2026-11-20, and before that a tab of one long column of
 * cards, the update panel among them.
 *
 * Each setting row says what is in use and why: the environment wins over a saved value,
 * which wins over the default, and a saved value the environment overrides is still shown,
 * marked as not in effect, so a variable left set in some profile is not a mystery.
 *
 * The gear opens and leaves it; so do Escape, the close button and any module tab. What it
 * covers stays mounted underneath (src/renderer/src/App.tsx), so leaving loses nothing.
 */
export function SettingsPage({
  section,
  onSection,
  onClose,
  Doctor,
}: {
  readonly section: SettingsSection | null;
  readonly onSection: (section: SettingsSection) => void;
  readonly onClose: () => void;

  /** Doctor's page (2026-12-11), handed in by App: a module's view, which Settings doesn't import. */
  readonly Doctor?: ComponentType;
}) {
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [icon, setIcon] = useState<string | undefined>(undefined);
  const open = section !== null;

  // The project's picture, as its tab shows it, beside its name here (2026-12-11).
  useEffect(() => {
    if (open) {
      void window.fluxon.settings.project().then((project) => setIcon(project?.icon), () => setIcon(undefined));
    }
  }, [open]);

  const load = useCallback(async () => {
    try {
      setSnapshot(await window.fluxon.settings.list());
    } catch (caught) {
      setError(message(caught));
    }
  }, []);

  // Saved in another window or a terminal: show it here too, while Settings is open.
  useAppEvent('settings.changed', ({ outside }) => {
    if (outside && open) {
      void load();
    }
  });

  // Read afresh each time it opens: a terminal or another tab may have changed something.
  useEffect(() => {
    if (open) {
      void load();
    }
  }, [open, load]);

  // Esc goes back to the screen it was opened from, as the dialog's Esc closed it.
  useEffect(() => {
    if (!open) {
      return;
    }

    const back = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    };

    window.addEventListener('keydown', back);

    return () => window.removeEventListener('keydown', back);
  }, [open, onClose]);

  // A window with no project has no This project; it opens on the first of the app's.
  const sections = SettingsSections.filter((id) => (id !== 'project' && id !== 'keys' && id !== 'projectFile') || snapshot?.project);
  // A name that isn't a section (2026-12-14: a status bar item handed over its click event) opens About, never an empty page.
  const known: SettingsSection | null = section === null || (SettingsSections as readonly unknown[]).includes(section) ? section : 'about';
  const shown: SettingsSection | null = (known === 'project' || known === 'keys' || known === 'projectFile') && snapshot && !snapshot.project ? 'android' : known;
  const appKeys = shown && shown !== 'about' && shown !== 'project' && shown !== 'keys' && shown !== 'projectFile' && shown !== 'doctor' ? AppKeys[shown] : [];

  return (
    <section className="settings-page" aria-label={t('title')} hidden={!open}>
      {shown && (
        <div className="settings-frame">
          <nav className="settings-nav" aria-label={t('nav')}>
            <div className="settings-nav-title">{t('title')}</div>
            {sections.map((id, index) => (
              <div key={id} className="settings-nav-entry">
                {GroupOf[id] !== GroupOf[sections[index - 1] ?? 'about'] || index === 0 ? <div className="settings-nav-group">{t(`groups.${GroupOf[id]}`)}</div> : null}
                <button
                  type="button"
                  className={id === shown ? 'settings-nav-item active' : 'settings-nav-item'}
                  aria-current={id === shown ? 'page' : undefined}
                  onClick={() => onSection(id)}
                >
                  {id === 'project' && icon ? <img className="settings-project-icon" src={icon} alt="" aria-hidden="true" /> : <Glyph path={SectionIcons[id]} />}
                  <span>{id === 'project' && snapshot?.project ? snapshot.project.name : t(`sections.${id}.title`)}</span>
                </button>
              </div>
            ))}
          </nav>

          <div className="settings-content">
            <header className="settings-content-head">
              <span className={shown === 'project' && icon ? 'settings-content-icon picture' : 'settings-content-icon'}>
                {shown === 'project' && icon ? <img src={icon} alt="" aria-hidden="true" /> : <Glyph path={SectionIcons[shown]} size={22} />}
              </span>
              <div className="grow">
                <h2>{shown === 'project' && snapshot?.project ? snapshot.project.name : t(`sections.${shown}.title`)}</h2>
                <p className="muted small">{t(`sections.${shown}.lead`)}</p>
              </div>
              <IconButton label={t('close')} path={Glyphs.close} onClick={onClose} />
            </header>

            <div className="settings-body">
              {error && <p className="problem">{common('error', { error })}</p>}
              {shown === 'doctor' ? (
                Doctor ? <Doctor /> : null
              ) : shown === 'about' ? (
                <About file={snapshot?.file} />
              ) : shown === 'keys' ? (
                snapshot?.project && <KeysSection key={snapshot.project.root} />
              ) : shown === 'projectFile' ? (
                snapshot?.project && <ProjectFileSection key={snapshot.project.root} />
              ) : shown === 'project' && snapshot?.project ? (
                <>
                  <div className="settings-inuse">
                    <span className="muted small">{t('projectFolder')}</span>
                    <code data-tip={snapshot.project.root}>{snapshot.project.root}</code>
                  </div>
                  <p className="muted small">{t('projectRecord', { file: snapshot.project.file })}</p>
                  {snapshot.project.settings.map((state) => (
                    <SettingRow key={`project-${state.key}`} state={state} scope="project" onSnapshot={setSnapshot} />
                  ))}
                </>
              ) : (
                snapshot?.settings
                  .filter((state) => appKeys.includes(state.key))
                  .map((state) => <SettingRow key={state.key} state={state} scope="app" onSnapshot={setSnapshot} />)
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The module's view, for the registries (every module has one). Settings is opened as a
 * dialog, never as a tab, so the top bar leaves it out (`TabModules`) and shows the cog.
 */
export const settingsView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: () => null,
};
