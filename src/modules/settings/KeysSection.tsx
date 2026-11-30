import { type FormEvent, useCallback, useEffect, useState } from 'react';

import settingsText from '../../../locales/en-US/settings.json';
import { createT } from '../../shared/i18n.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { KeyPartInput, KeysView, ProjectKeyView } from './api.ts';

const t = createT(settingsText);

/** A state's tone: in Keylo is good, kept elsewhere works but is not Keylo, the rest need doing. */
const Tone: Record<ProjectKeyView['state'], 'good' | 'warn' | 'bad'> = { inKeylo: 'good', elsewhere: 'warn', misfiled: 'warn', missing: 'bad', notSet: 'bad' };

/**
 * Settings → Keys (2026-11-30): every signing and store key the project's fluxon.yaml
 * uses, whether Keylo has it, and a way to put it there: typed in or chosen as a file for
 * a key Keylo lacks (somebody who has just installed Keylo), or moved in from where the
 * project keeps it today. Values are never shown, here or after saving.
 */
export function KeysSection() {
  const [view, setView] = useState<KeysView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      setView(await window.fluxon.settings.keys());
    } catch (caught) {
      setError(message(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void load(), [load]);

  const keylo = view?.keylo;

  return (
    <div className="keys-section">
      <section className="settings-row">
        <div className="settings-head">
          <span className="name grow">{t('keylo.title')}</span>
          <IconButton label={t('keylo.refresh')} path={Glyphs.refresh} disabled={loading} onClick={() => void load()} />
        </div>
        {!view ? (
          <p className="muted small settings-result">
            <FluxSpinner size={14} />
            {t('checking')}
          </p>
        ) : keylo?.ok ? (
          <p className="settings-result good">{t('keylo.found', { version: keylo.version })}</p>
        ) : (
          <>
            <p className="settings-result bad">{keylo?.old ? t('keylo.old', { version: keylo.old }) : t('keylo.missing')}</p>
            <p className="muted small settings-hint">{t('keylo.install')}</p>
          </>
        )}
        {view?.listError && <p className="problem">{t('keylo.listError', { error: view.listError })}</p>}
      </section>

      {error && <p className="problem">{common('error', { error })}</p>}
      {view && view.file === null && <p className="muted">{t('keylo.noYaml')}</p>}
      {view?.broken && <p className="problem">{t('keylo.broken', { file: view.file ?? '' })}</p>}
      {view && view.file && !view.broken && view.keys.length === 0 && <p className="muted">{t('keylo.none')}</p>}

      {view?.keys.map((key) => (
        <KeyRow key={`${key.kind}-${key.apps.join(',')}`} entry={key} keyloReady={view.keylo.ok && !view.listError} onView={setView} />
      ))}
    </div>
  );
}

function KeyRow({ entry, keyloReady, onView }: { readonly entry: ProjectKeyView; readonly keyloReady: boolean; readonly onView: (view: KeysView) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Typed text and chosen files, by part; cleared once saved, never sent anywhere but Keylo.
  const [inputs, setInputs] = useState<Record<string, KeyPartInput>>({});

  const act = async (work: () => Promise<KeysView>, success: string) => {
    setBusy(true);
    setError(null);
    setDone(null);

    try {
      onView(await work());
      setInputs({});
      setOpen(false);
      setDone(success);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setBusy(false);
    }
  };

  const wanted = entry.parts.filter((part) => !part.present);
  const ready = wanted.every((part) => part.optional || inputs[part.id] !== undefined);
  const canAdd = keyloReady && entry.target !== undefined && (entry.state === 'notSet' || entry.state === 'missing') && wanted.length > 0;
  const canMove = keyloReady && entry.state === 'elsewhere';

  const save = (event: FormEvent) => {
    event.preventDefault();

    if (!entry.target) {
      return;
    }

    const target = entry.target;

    void act(() => window.fluxon.settings.createKey(entry.kind, entry.apps, target, inputs), t('keylo.saved', { name: target }));
  };

  const move = () =>
    void (async () => {
      if (await askConfirm(t('keylo.moveConfirm', { kind: t(`keylo.kind.${entry.kind}`), where: entry.where }), { danger: false })) {
        await act(() => window.fluxon.settings.importKey(entry.kind, entry.apps), t('keylo.moved'));
      }
    })();

  const choose = (part: string) =>
    void (async () => {
      try {
        const file = await window.fluxon.settings.chooseKeyFile(entry.kind, part);

        if (file) {
          setInputs((current) => ({ ...current, [part]: { file } }));
        }
      } catch (caught) {
        setError(message(caught));
      }
    })();

  return (
    <form className="settings-row key-row" onSubmit={save}>
      <div className="settings-head">
        <span className="name grow">{t(`keylo.kind.${entry.kind}`)}</span>
        <span className={`badge key-state ${Tone[entry.state]}`}>{t(`keylo.state.${entry.state}`)}</span>
      </div>
      <p className="muted small settings-hint">
        {entry.kind === 'keychain' ? t('keylo.keychainHint', { category: entry.category }) : t('keylo.apps', { apps: entry.apps.join(', '), category: entry.category })}
      </p>

      <div className="settings-inuse">
        <span className="muted small">{t('keylo.kept')}</span>
        <code className={entry.where ? undefined : 'none'} data-tip={entry.where || undefined}>
          {entry.where || (entry.target ? t('keylo.wouldBe', { name: entry.target }) : t('keylo.nothing'))}
        </code>
      </div>

      {entry.kind === 'keychain' && entry.state === 'missing' && <p className="settings-note">{t('keylo.keychainMissing', { name: entry.target ?? '' })}</p>}
      {entry.kind !== 'keychain' && entry.state === 'missing' && <p className="settings-note">{t('keylo.missingParts', { names: entry.missing.join(', ') })}</p>}
      {entry.state === 'misfiled' && <p className="settings-note">{t('keylo.misfiled', { names: entry.misfiled.join(', '), category: entry.category })}</p>}
      {entry.state === 'notSet' && <p className="settings-note">{t('keylo.notSetHint', { name: entry.target ?? '' })}</p>}

      {(canAdd || canMove) && !open && (
        <div className="row">
          {canAdd && <IconButton showLabel tone="primary" label={t('keylo.add')} path={Glyphs.pin} disabled={busy} onClick={() => setOpen(true)} />}
          {canMove && <IconButton showLabel tone="primary" label={t('keylo.move')} path={Glyphs.upload} disabled={busy} onClick={move} />}
        </div>
      )}

      {open && canAdd && (
        <div className="key-form">
          <p className="muted small settings-hint">{t('keylo.formHint')}</p>
          {wanted.map((part) => {
            const label = t(`keylo.parts.${entry.kind}.${part.id || 'file'}` as 'keylo.parts.play.file');
            const input = inputs[part.id];

            return (
              <label key={part.id} className="settings-field">
                <span className="muted small">
                  {label}
                  {part.optional ? ` ${t('keylo.optional')}` : ''}
                  <code className="key-name">{part.name}</code>
                </span>
                {part.asFile ? (
                  <div className="row">
                    <code className={input && 'file' in input ? 'key-file grow' : 'key-file none grow'}>{input && 'file' in input ? input.file : t('keylo.noFileChosen')}</code>
                    <IconButton showLabel label={t('keylo.choose')} path={Glyphs.folder} disabled={busy} onClick={() => choose(part.id)} />
                  </div>
                ) : (
                  <input
                    className="field mono"
                    type={part.secret ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    value={input && 'text' in input ? input.text : ''}
                    onChange={(event) =>
                      setInputs((current) => {
                        const next = { ...current };

                        if (event.target.value) {
                          next[part.id] = { text: event.target.value };
                        } else {
                          delete next[part.id];
                        }

                        return next;
                      })
                    }
                  />
                )}
              </label>
            );
          })}
          <div className="row">
            <IconButton type="submit" showLabel tone="primary" label={t('keylo.save')} path={Glyphs.save} disabled={busy || !ready} />
            <IconButton
              showLabel
              label={t('keylo.cancel')}
              path={Glyphs.close}
              disabled={busy}
              onClick={() => {
                setInputs({});
                setOpen(false);
              }}
            />
          </div>
        </div>
      )}

      {busy && (
        <p className="muted small settings-result">
          <FluxSpinner size={14} />
          {t('keylo.saving')}
        </p>
      )}
      {done && <p className="settings-result good">{done}</p>}
      {error && <p className="problem">{common('error', { error })}</p>}
    </form>
  );
}
