import { useCallback, useEffect, useState } from 'react';

import { askConfirm } from '../../ui/Confirm.tsx';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import { YamlEditor } from '../../ui/YamlEditor.tsx';
import { t } from './shared.ts';

/**
 * A flow's YAML in the window (2026-12-11): read, edited and saved here, in the editor the
 * project file uses (Monaco, plain YAML for a flow), with Open in editor for the PC's own. Main
 * reads and writes only the project's listed flows (`readFlow`, `saveFlow`). Closing with
 * changes asks first.
 */
export function FlowViewer({ app, file, name, onClose }: { app: string; file: string; name: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const dirty = text !== null && text !== saved;

  useEffect(() => {
    window.fluxon.tests.readFlow(app, file).then(
      (read) => {
        setText(read);
        setSaved(read);
      },
      (failed: unknown) => setNote({ text: message(failed), problem: true }),
    );
  }, [app, file]);

  const save = useCallback(async () => {
    if (text === null || !dirty || saving) {
      return;
    }

    setSaving(true);

    try {
      await window.fluxon.tests.saveFlow(app, file, text);
      setSaved(text);
      setSavedOnce(true);
      setNote({ text: t('viewer.saved') });
    } catch (failed) {
      setNote({ text: message(failed), problem: true });
    } finally {
      setSaving(false);
    }
  }, [app, file, text, dirty, saving]);

  const close = async () => {
    if (dirty && !(await askConfirm(t('viewer.discard', { name }), { danger: true }))) {
      return;
    }

    onClose();
  };

  return (
    <div className="flow-viewer-backdrop" onMouseDown={(event) => event.target === event.currentTarget && void close()}>
      <section className="flow-viewer" role="dialog" aria-modal="true" aria-label={t('viewer.title', { name })} onKeyDown={(event) => event.key === 'Escape' && void close()}>
        <header className="flow-viewer-head">
          <div className="flow-viewer-title">
            <strong>{name}</strong>
            <span className="muted small mono">{file}</span>
          </div>
          {dirty ? <span className="flow-viewer-dirty small">{t('viewer.unsaved')}</span> : null}
          <IconButton showLabel tone="primary" label={saving ? t('viewer.saving') : t('viewer.save')} hint={t('viewer.saveHint')} path={Glyphs.save} spinning={saving} disabled={!dirty || saving} onClick={() => void save()} />
          <IconButton showLabel label={t('table.editFlow')} hint={t('table.editFlowHint')} path={Glyphs.open} onClick={() => void window.fluxon.devices.openFlow(app, file)} />
          <IconButton label={t('viewer.close')} path={Glyphs.close} onClick={() => void close()} />
        </header>
        {/*
          A saved flow is a change to the repository on this PC, nothing more (2026-12-11): it
          reaches the project only through a commit and a pull request, so say so while editing
          and after saving.
        */}
        {dirty || savedOnce ? <p className="amber-box small flow-viewer-pr">{savedOnce && !dirty ? t('viewer.prNoteSaved') : t('viewer.prNote', { file })}</p> : null}
        <div className="flow-viewer-body">
          {text === null ? (
            <p className="muted small">{note?.text ?? t('viewer.loading')}</p>
          ) : (
            <YamlEditor
              file={file}
              value={text}
              label={t('viewer.title', { name })}
              marks={[]}
              onChange={(next) => {
                setText(next);
                setNote(null);
              }}
              onSave={() => void save()}
            />
          )}
        </div>
        {note && text !== null ? <p className={note.problem ? 'problem small flow-viewer-note' : 'muted small flow-viewer-note'}>{note.text}</p> : null}
      </section>
    </div>
  );
}
