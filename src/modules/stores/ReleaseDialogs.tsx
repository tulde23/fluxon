import { type ReactNode, useEffect, useRef, useState } from 'react';

import storesText from '../../../locales/en-US/stores.json';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import { NotesLimit, openTracks, type StoreAction } from './actions.ts';
import type { StoreId, StoreRelease, StoreView } from './model.ts';
import '../../ui/confirm.css';

const t = createT(storesText);

/** A track by the name Play Console gives it; a closed track people named, and a watch's, by their own. */
export function trackWords(track: string): string {
  const name = track.replace(/^[^:]+:/, '');
  const words = name === 'internal' || name === 'alpha' || name === 'beta' || name === 'production' ? t(`where.${name}`) : name;

  return name === track ? words : t('where.form', { track: words, form: track.slice(0, track.indexOf(':')) });
}

export const named = (release: StoreRelease): string => [release.version, release.build && `(${release.build})`].filter(Boolean).join(' ');

/** The window's own `<dialog>`, for the reason Confirm.tsx gives. Its button says what will happen; nothing is sent before it. */
function ActionDialog({
  title,
  action,
  ready,
  children,
  onSubmit,
  onClose,
}: {
  readonly title: string;
  readonly action: string;
  readonly ready: boolean;
  readonly children: ReactNode;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();

    return () => dialog.current?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="confirm store-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();

          if (ready) {
            onSubmit();
          }
        }}
      >
        <h3>{title}</h3>
        {children}
        <div className="confirm-actions">
          <button type="button" className="secondary" onClick={onClose}>
            {common('confirm.cancel')}
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {action}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** What's new, typed or drafted from the commits since the live build. */
function Notes({ app, store, value, onChange }: { readonly app: string; readonly store: StoreId; readonly value: string; readonly onChange: (value: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ readonly text: string; readonly bad: boolean } | null>(null);
  const limit = NotesLimit[store];

  const draft = async () => {
    setBusy(true);
    setSaid(null);

    try {
      const { text, commits, since } = await window.fluxon.stores.notes(app, store);
      const from = since.kind === 'build' ? t('notes.sinceBuild', { build: since.build }) : new Date(since.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

      if (text) {
        onChange(text);
      }

      setSaid({ text: text ? t('notes.drafted', { count: commits, since: from }) : t('notes.nothing', { since: from }), bad: false });
    } catch (error) {
      setSaid({ text: message(error), bad: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="store-field">
      <div className="store-notes-head">
        <label htmlFor="store-notes">{t('notes.label')}</label>
        <span className={value.length > limit ? 'store-caution small' : 'muted small'}>{t('notes.count', { used: value.length, limit })}</span>
        <span className="grow" />
        <IconButton label={t('notes.draft')} hint={t('notes.draftHint')} path={Glyphs.lines} spinning={busy} disabled={busy} showLabel onClick={() => void draft()} />
      </div>
      <textarea id="store-notes" className="field" rows={7} value={value} onChange={(event) => onChange(event.target.value)} />
      {said && <span className={said.bad ? 'store-caution small' : 'muted small'}>{said.text}</span>}
    </div>
  );
}

interface DialogProps {
  readonly app: string;
  readonly release: StoreRelease;
  readonly onAct: (action: StoreAction) => void;
  readonly onClose: () => void;
}

/** A build on one of Play's tracks, put on a later one. */
export function PromoteDialog({ app, release, store, onAct, onClose }: DialogProps & { readonly store: StoreView }) {
  const targets = openTracks(store, release);
  // The next step up, never production unless it is chosen.
  const [to, setTo] = useState(targets[0] ?? '');
  const [percent, setPercent] = useState('100');
  const [notes, setNotes] = useState('');
  const production = /(^|:)production$/.test(to);
  const share = Number(percent);
  const valid = !production || (percent.trim() !== '' && share > 0 && share <= 100);
  const staged = production && share < 100;

  return (
    <ActionDialog
      title={t('promote.title', { app, version: named(release) })}
      action={t(staged ? 'promote.actStaged' : production ? 'promote.actAll' : 'promote.act', { track: trackWords(to), percent })}
      ready={to !== '' && valid && notes.length <= NotesLimit.play}
      onClose={onClose}
      onSubmit={() =>
        onAct({ app, store: 'play', kind: 'promote', from: release.where, to, code: Number(release.build), ...(staged ? { percent: share } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) })
      }
    >
      <label className="store-field">
        <span>{t('promote.to')}</span>
        <select className="field" value={to} onChange={(event) => setTo(event.target.value)}>
          {targets.map((track) => (
            <option key={track} value={track}>
              {trackWords(track)}
            </option>
          ))}
        </select>
      </label>
      {production && (
        <label className="store-field">
          <span>{t('promote.share')}</span>
          <input className="field" type="number" min="0.01" max="100" step="any" value={percent} onChange={(event) => setPercent(event.target.value)} />
          <span className="muted small">{t('promote.shareHint')}</span>
        </label>
      )}
      <Notes app={app} store="play" value={notes} onChange={setNotes} />
      <p className="muted small">{t('promote.effect')}</p>
    </ActionDialog>
  );
}

/** A rollout's share raised. */
export function RaiseDialog({ app, release, onAct, onClose }: DialogProps) {
  const now = release.percent ?? 0;
  const [percent, setPercent] = useState(String([5, 10, 20, 50].find((each) => each > now) ?? 99));
  const share = Number(percent);

  return (
    <ActionDialog
      title={t('raise.title', { app, version: named(release) })}
      action={t('raise.act', { percent })}
      ready={share > now && share < 100}
      onClose={onClose}
      onSubmit={() => onAct({ app, store: 'play', kind: 'rollout', track: release.where, code: Number(release.build), change: share })}
    >
      <label className="store-field">
        <span>{t('raise.share', { percent: now })}</span>
        <input className="field" type="number" min={now} max="99.99" step="any" value={percent} autoFocus onChange={(event) => setPercent(event.target.value)} />
        <span className="muted small">{t('raise.hint')}</span>
      </label>
    </ActionDialog>
  );
}

const Unfinished: readonly StoreRelease['state'][] = ['draft', 'rejected', 'withdrawn', 'notSent'];

/** A TestFlight build put on an App Store version, and sent to App Review if asked. */
export function SubmitDialog({ app, release, store, onAct, onClose }: DialogProps & { readonly store: StoreView }) {
  const open = store.ok ? store.releases.find((each) => each.where === 'appStore' && Unfinished.includes(each.state)) : undefined;
  const first = store.ok && !store.releases.some((each) => each.stage === 'live');
  const [version, setVersion] = useState(open?.version ?? release.version ?? '');
  const [notes, setNotes] = useState('');
  const [hold, setHold] = useState(false);
  const [phased, setPhased] = useState(false);
  const [submit, setSubmit] = useState(true);
  const valid = /^\d{1,5}(\.\d{1,5}){0,2}$/.test(version);
  const check = (text: string, value: boolean, set: (value: boolean) => void) => (
    <label className="store-check">
      <input type="checkbox" checked={value} onChange={(event) => set(event.target.checked)} />
      <span>{text}</span>
    </label>
  );

  return (
    <ActionDialog
      title={t('submit.title', { app, build: named(release) })}
      action={t(submit ? 'submit.act' : 'submit.prepare', { version: version || '…' })}
      ready={valid && Boolean(release.buildId) && notes.length <= NotesLimit.appStore}
      onClose={onClose}
      onSubmit={() =>
        onAct({
          app,
          store: 'appStore',
          kind: 'submit',
          build: release.buildId ?? '',
          version,
          release: hold ? 'MANUAL' : 'AFTER_APPROVAL',
          phased: phased && !first,
          submit,
          ...(notes.trim() && !first ? { notes: notes.trim() } : {}),
        })
      }
    >
      <label className="store-field">
        <span>{t('submit.version')}</span>
        <input className="field mono" value={version} onChange={(event) => setVersion(event.target.value.trim())} />
        <span className="muted small">{open?.version ? t('submit.reuse', { version: open.version, state: t(`states.${open.state}`) }) : t('submit.fresh')}</span>
        {release.version && valid && release.version !== version && <span className="store-caution small">{t('submit.differs', { build: release.version, version })}</span>}
      </label>
      {first ? <p className="muted small">{t('submit.first')}</p> : <Notes app={app} store="appStore" value={notes} onChange={setNotes} />}
      {check(t('submit.hold'), hold, setHold)}
      {!first && check(t('submit.phased'), phased, setPhased)}
      {check(t('submit.send'), submit, setSubmit)}
    </ActionDialog>
  );
}
