import { type FormEvent, useCallback, useEffect, useState } from 'react';

import settingsText from '../../../locales/en-US/settings.json';
import { createT } from '../../shared/i18n.ts';
import { LocalFolderKeys, type SettingCheck, type SettingState } from '../../shared/settings.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { SettingsSnapshot, UpdateState } from './api.ts';
import { checkWords, savedWords, sourceWords } from './words.ts';
import './settings.css';

const t = createT(settingsText);

const Tick = 'M20 6 9 17l-5-5';
const Cross = 'M18 6 6 18M6 6l12 12';

function Glyph({ path }: { readonly path: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
function SettingRow({ state, onSnapshot }: { readonly state: SettingState; readonly onSnapshot: (next: SettingsSnapshot) => void }) {
  const [draft, setDraft] = useState(state.saved ?? '');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A save elsewhere (another row's, or `orb dev settings set`) refreshes the field.
  useEffect(() => setDraft(state.saved ?? ''), [state.saved]);

  const local = LocalFolderKeys.includes(state.key);

  // The GitHub account is offered from the accounts signed in to gh, as suggestions on
  // the field (a datalist), so a login gh does not hold can still be typed and checked.
  const [choices, setChoices] = useState<readonly string[]>([]);

  useEffect(() => {
    if (state.key !== 'githubAccount') {
      return;
    }

    window.orb.settings.choices(state.key).then(setChoices, () => setChoices([]));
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
      const result = await window.orb.settings.save(state.key, draft);

      onSnapshot(result.snapshot);
      setOutcome(result.check.status === 'ok' ? { kind: 'note', text: t('saved') } : { kind: 'check', check: result.check });
    });
  };

  const reset = () =>
    void act(async () => {
      onSnapshot(await window.orb.settings.reset(state.key));
      setOutcome({ kind: 'note', text: t('reset') });
    });

  const check = () =>
    void act(async () => {
      setOutcome({ kind: 'check', check: await window.orb.settings.check(state.key, draft) });
    });

  const browse = () =>
    void act(async () => {
      const chosen = await window.orb.settings.browse(state.key, draft || state.value || undefined);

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
        <span className={`badge settings-source ${state.source}`}>{sourceWords(t, state)}</span>
      </div>
      <p className="muted small settings-hint">{t(`keys.${state.key}.hint`)}</p>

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

      {busy && <p className="muted small settings-result">{t('checking')}</p>}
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
 * Which Orb Studio this is and whether a newer one is released (2026-11-20, update.ts).
 * Main looks by itself at start and every few hours; Check asks GitHub now.
 */
function UpdatePanel() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.orb.settings.checkUpdate().then(setState, (caught: unknown) => setError(message(caught)));

    return window.orb.settings.onUpdate(setState);
  }, []);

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

  const check = () => void act(async () => setState(await window.orb.settings.checkUpdate(true)));

  const update = () =>
    void act(async () => {
      if (state?.latest && (await askConfirm(t('update.confirm', { version: state.latest }), { danger: false }))) {
        await window.orb.settings.applyUpdate();
      }
    });

  const status = !state
    ? t('checking')
    : state.problem
      ? t('update.problem', { problem: state.problem })
      : state.available
        ? t('update.available', { version: state.latest ?? '' })
        : state.latest
          ? t('update.upToDate')
          : t('update.none');

  return (
    <section className="settings-row">
      <div className="settings-head">
        <span className="name">{t('update.title', { version: state?.current ?? '' })}</span>
      </div>
      <p className="muted small settings-hint">{state && !state.canApply ? t('update.fromSource') : t('update.hint')}</p>
      <div className="row">
        <p className={`settings-result grow ${state?.available ? 'good' : ''}`}>{busy ? t('checking') : status}</p>
        <IconButton label={t('update.check')} path={Glyphs.refresh} disabled={busy} onClick={check} />
        {state?.available && state.canApply && (
          <IconButton tone="primary" showLabel label={t('update.apply')} path={Glyphs.download} disabled={busy} onClick={update} />
        )}
      </div>
      {error && <p className="problem">{common('error', { error })}</p>}
    </section>
  );
}

/**
 * Where orb-insights finds things (2026-10-13). One row per setting, each saying what
 * is in use and why: the environment wins over a saved value, which wins over the
 * default, and a saved value the environment overrides is still shown, marked as not
 * in effect, so a variable left set in some profile is not a mystery.
 */
function Settings() {
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSnapshot(await window.orb.settings.list());
    } catch (caught) {
      setError(message(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="settings">
      <header className="settings-summary">
        <div className="grow">
          <div className="muted small">{t('intro')}</div>
          {snapshot && <code className="settings-file">{snapshot.file}</code>}
        </div>
      </header>

      {error && <p className="problem">{common('error', { error })}</p>}

      <UpdatePanel />

      {snapshot?.settings.map((state) => <SettingRow key={state.key} state={state} onSnapshot={setSnapshot} />)}
    </div>
  );
}

/** A cog: the settings. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);

export const settingsView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: Settings,
};
