import { useEffect, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type * as monacoEditor from 'monaco-editor/esm/vs/editor/editor.api';
import { useAuditStore } from '@/app/store/useAuditStore';
import type { TableSchemaInfo } from '@/core/engine';
import { ensureMonacoConfigured, updateMonacoSqlSchemas } from './monacoSetup';

ensureMonacoConfigured();

export interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  onExecute?: () => void;
  schemas: TableSchemaInfo[];
  fontSize?: number;
  readOnly?: boolean;
  height?: string;
}

export function SqlEditor({
  value,
  onChange,
  onExecute,
  schemas,
  fontSize = 13,
  readOnly = false,
  height = '100%',
}: SqlEditorProps) {
  const theme = useAuditStore((s) => s.preferences.theme);
  const executeRef = useRef(onExecute);
  executeRef.current = onExecute;

  useEffect(() => {
    updateMonacoSqlSchemas(schemas);
  }, [schemas]);

  const handleMount: OnMount = (editor, monacoInstance) => {
    editor.addAction({
      id: 'dataaudit-run-sql',
      label: 'Executar Query SQL no DuckDB',
      keybindings: [monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter],
      run: () => {
        executeRef.current?.();
      },
    });
  };

  const options: monacoEditor.editor.IStandaloneEditorConstructionOptions = {
    fontSize,
    fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
    fontLigatures: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    tabSize: 2,
    wordWrap: 'on',
    lineNumbersMinChars: 3,
    padding: { top: 10, bottom: 10 },
    readOnly,
    quickSuggestions: { other: true, comments: false, strings: false },
    suggestOnTriggerCharacters: true,
    renderLineHighlight: 'line',
    scrollbar: {
      verticalScrollbarSize: 8,
      horizontalScrollbarSize: 8,
    },
  };

  return (
    <div className="h-full w-full bg-inset overflow-hidden">
      <Editor
        height={height}
        language="sql"
        theme={theme === 'light' ? 'dataaudit-light' : 'dataaudit-dark'}
        value={value}
        onChange={(next) => onChange(next ?? '')}
        onMount={handleMount}
        options={options}
        loading={
          <div className="h-full w-full flex items-center justify-center text-xs font-mono text-ink-muted bg-inset">
            Inicializando editor SQL local...
          </div>
        }
      />
    </div>
  );
}
