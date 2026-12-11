/**
 * The project file's editor (2026-12-11): Monaco, VS Code's editor, with monaco-yaml fed
 * fluxon.yaml's schema (project/projectSchema.ts) for completion, hover and a first check as
 * you type, and the loader's own problems drawn on their lines and columns. Fluxon's loader is
 * still the judge: only text it accepts is saved.
 *
 * Monaco is loaded the first time this opens (a dynamic import, its own chunk), so it costs the
 * window's start nothing. Its workers are inlined (`?worker&inline`): they start from blob: URLs,
 * which the CSP allows, where a worker file beside a page opened from file:// would not start.
 * Colours are the window's tokens, read from the page, so the editor wears the app's theme.
 */
import { useEffect, useRef, useState } from 'react';

import './yamlEditor.css';

import { ProjectSchema } from '../project/projectSchema.ts';

type Monaco = typeof import('./monacoYaml.ts');
type Editor = import('monaco-editor/editor/editor.api.js').editor.IStandaloneCodeEditor;

export interface EditorMark {
  readonly severity: 'error' | 'warning';
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface YamlEditorHandle {
  goTo(line: number, column?: number): void;
}

/** The model's address, which the schema is matched to. */
const ModelUri = 'file:///fluxon.yaml';

let loading: Promise<Monaco> | undefined;

/** Monaco, monaco-yaml and the theme, set up once per window. */
function loadMonaco(): Promise<Monaco> {
  loading ??= (async () => {
    const [monaco, { configureMonacoYaml }, { default: EditorWorker }, { default: YamlWorker }] = await Promise.all([
      import('./monacoYaml.ts'),
      import('monaco-yaml'),
      import('monaco-editor/editor/editor.worker?worker&inline'),
      import('./yaml.worker.ts?worker&inline'),
    ]);

    (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
      getWorker: (_id: string, label: string) => (label === 'yaml' ? new YamlWorker() : new EditorWorker()),
    };

    configureMonacoYaml(monaco as never, {
      enableSchemaRequest: false,
      schemas: [{ uri: 'https://fluxon.local/fluxon.schema.json', fileMatch: [ModelUri], schema: ProjectSchema as never }],
    });

    const token = (name: string, fallback: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    const hex = (name: string, fallback: string): string => token(name, fallback).replace('#', '');

    monaco.editor.defineTheme('fluxon', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'type', foreground: hex('--code-key', '#8cc4d4') },
        { token: 'string', foreground: hex('--code-good', '#5fd38d') },
        { token: 'number', foreground: hex('--code-warn', '#f5b94a') },
        { token: 'keyword', foreground: hex('--code-step', '#c3a6ff') },
        { token: 'comment', foreground: hex('--code-dim', '#5f8692'), fontStyle: 'italic' },
      ],
      colors: {
        'editor.background': token('--console-bg', '#041015'),
        'editor.foreground': token('--console-text', '#b9d3da'),
        'editorLineNumber.foreground': token('--code-dim', '#5f8692'),
        'editorLineNumber.activeForeground': token('--text', '#e6f6fa'),
        'editor.lineHighlightBackground': token('--surface', '#0b2129'),
        'editorCursor.foreground': token('--primary', '#45e3ff'),
        'editor.selectionBackground': '#45e3ff33',
        'editorWidget.background': token('--raised', '#0f2a33'),
        'editorWidget.border': token('--line-strong', '#2a5866'),
        'editorSuggestWidget.background': token('--raised', '#0f2a33'),
        'editorSuggestWidget.border': token('--line-strong', '#2a5866'),
        'editorSuggestWidget.selectedBackground': token('--surface', '#0b2129'),
        'editorHoverWidget.background': token('--raised', '#0f2a33'),
        'editorHoverWidget.border': token('--line-strong', '#2a5866'),
        'editorError.foreground': token('--danger', '#ef4d4d'),
        'editorWarning.foreground': token('--warn', '#f2a93b'),
      },
    });

    return monaco;
  })();

  return loading;
}

export function YamlEditor({
  value,
  onChange,
  onSave,
  marks,
  label,
  handle,
  file = 'fluxon.yaml',
}: {
  readonly value: string;

  /**
   * The file it holds, as Monaco's model is named: `fluxon.yaml` takes the project's schema; any
   * other name (a Maestro flow, 2026-12-11) is plain YAML, coloured and folded, with no schema.
   */
  readonly file?: string;
  readonly onChange: (text: string) => void;

  /** Ctrl+S, as in any editor; the caller decides whether a save is allowed. */
  readonly onSave: () => void;

  /** Fluxon's own problems, drawn beside monaco-yaml's. */
  readonly marks: readonly EditorMark[];
  readonly label: string;
  readonly handle?: (handle: YamlEditorHandle | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // The latest callbacks, so the editor made once always calls the current ones.
  const latest = useRef({ onChange, onSave });

  latest.current = { onChange, onSave };

  useEffect(() => {
    let disposed = false;

    loadMonaco().then(
      (monaco) => {
        if (disposed || !host.current) {
          return;
        }

        monacoRef.current = monaco;

        const uri = monaco.Uri.parse(file === 'fluxon.yaml' ? ModelUri : `file:///other/${encodeURIComponent(file)}`);
        const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(value, 'yaml', uri);

        model.setValue(value);

        const made = monaco.editor.create(host.current, {
          model,
          theme: 'fluxon',
          automaticLayout: true,
          fontFamily: "ui-monospace, 'Cascadia Code', Menlo, monospace",
          fontSize: 13,
          tabSize: 2,
          insertSpaces: true,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          renderWhitespace: 'boundary',
          quickSuggestions: { other: true, comments: false, strings: true },
          ariaLabel: label,
          fixedOverflowWidgets: true,
        });

        made.onDidChangeModelContent(() => latest.current.onChange(made.getValue()));
        made.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => latest.current.onSave());
        editor.current = made;
        handle?.({
          goTo(line, column = 1) {
            made.revealLineInCenter(line);
            made.setPosition({ lineNumber: line, column });
            made.focus();
          },
        });
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : String(error)),
    );

    return () => {
      disposed = true;
      handle?.(null);
      const model = editor.current?.getModel();

      editor.current?.dispose();
      editor.current = null;

      // Another file's model goes with its editor; the project file's is kept for the next opening.
      if (model && file !== 'fluxon.yaml') {
        model.dispose();
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Text from outside (a reload, Revert, the file changing on disk) replaces the editor's.
  useEffect(() => {
    const made = editor.current;

    if (made && made.getValue() !== value) {
      made.getModel()?.setValue(value);
    }
  }, [value]);

  // Fluxon's problems as markers of their own, beside monaco-yaml's.
  useEffect(() => {
    const monaco = monacoRef.current;
    const model = editor.current?.getModel();

    if (!monaco || !model) {
      return;
    }

    monaco.editor.setModelMarkers(
      model,
      'fluxon',
      marks
        .filter((mark) => mark.line >= 1 && mark.line <= model.getLineCount())
        .map((mark) => ({
          severity: mark.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: mark.message,
          startLineNumber: mark.line,
          startColumn: Math.max(1, mark.column),
          endLineNumber: mark.line,
          endColumn: model.getLineMaxColumn(mark.line),
        })),
    );
  }, [marks, editor.current]); // eslint-disable-line react-hooks/exhaustive-deps

  return failed ? <p className="problem">{failed}</p> : <div ref={host} className="pf-monaco" />;
}
