import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/edcore.main';
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type { TableSchemaInfo } from '@/core/engine';

let initialized = false;
let currentSchemas: TableSchemaInfo[] = [];

const DUCKDB_KEYWORDS_AND_FUNCTIONS = [
  'SELECT',
  'FROM',
  'WHERE',
  'GROUP BY',
  'HAVING',
  'ORDER BY',
  'LIMIT',
  'OFFSET',
  'WITH',
  'AS',
  'LEFT JOIN',
  'INNER JOIN',
  'RIGHT JOIN',
  'FULL OUTER JOIN',
  'CROSS JOIN',
  'ON',
  'USING',
  'DISTINCT',
  'DISTINCT ON',
  'CASE WHEN',
  'THEN',
  'ELSE',
  'END',
  'UNION ALL',
  'EXCEPT ALL',
  'INTERSECT',
  'QUALIFY',
  'SUMMARIZE',
  'DESCRIBE',
  'EXPLAIN ANALYZE',
  'USING SAMPLE',
  'COUNT(*)',
  'COUNT(DISTINCT )',
  'SUM()',
  'AVG()',
  'MIN()',
  'MAX()',
  'QUANTILE_CONT()',
  'ROUND()',
  'COALESCE()',
  'NULLIF()',
  'TRIM()',
  'LOWER()',
  'REGEXP_MATCHES()',
  'SHA256()',
  'ROW_NUMBER() OVER ()',
  'DATE_TRUNC()',
  'READ_PARQUET()',
  'READ_CSV_AUTO()',
  'READ_JSON_AUTO()',
];

function extractAliasesFromSql(sqlText: string): Map<string, string> {
  const map = new Map<string, string>();
  const regex =
    /\b(?:FROM|JOIN)\s+("?[A-Za-z_][A-Za-z0-9_.]*"?)(?:\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_]*))?/gi;
  const reserved = new Set([
    'ON',
    'WHERE',
    'GROUP',
    'ORDER',
    'LIMIT',
    'LEFT',
    'RIGHT',
    'INNER',
    'OUTER',
    'FULL',
    'CROSS',
    'JOIN',
    'HAVING',
    'UNION',
    'SET',
    'USING',
  ]);

  let match: RegExpExecArray | null;
  while ((match = regex.exec(sqlText)) !== null) {
    const tableName = match[1].replace(/"/g, '');
    const maybeAlias = match[2];
    map.set(tableName.toLowerCase(), tableName);
    if (maybeAlias && !reserved.has(maybeAlias.toUpperCase())) {
      map.set(maybeAlias.toLowerCase(), tableName);
    }
  }
  return map;
}

export function updateMonacoSqlSchemas(schemas: TableSchemaInfo[]): void {
  currentSchemas = schemas;
}

export function ensureMonacoConfigured(): void {
  if (initialized) return;
  initialized = true;

  const globalSelf = self as unknown as {
    MonacoEnvironment?: { getWorker: () => Worker };
  };
  globalSelf.MonacoEnvironment = {
    getWorker() {
      return new EditorWorker();
    },
  };

  loader.config({ monaco });

  monaco.editor.defineTheme('dataaudit-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: '38BDF8', fontStyle: 'bold' },
      { token: 'operator.sql', foreground: 'F472B6' },
      { token: 'predefined.sql', foreground: '34D399' },
      { token: 'string.sql', foreground: 'FBBF24' },
      { token: 'number', foreground: 'A78BFA' },
      { token: 'comment', foreground: '64708A', fontStyle: 'italic' },
      { token: 'identifier', foreground: 'EDF1F7' },
    ],
    colors: {
      'editor.background': '#07090D',
      'editor.foreground': '#EDF1F7',
      'editorLineNumber.foreground': '#475069',
      'editorLineNumber.activeForeground': '#38BDF8',
      'editor.lineHighlightBackground': '#10131A',
      'editor.selectionBackground': '#1E3A5F',
      'editorCursor.foreground': '#38BDF8',
      'editorSuggestWidget.background': '#10131A',
      'editorSuggestWidget.border': '#2E3548',
      'editorSuggestWidget.selectedBackground': '#171B26',
    },
  });

  monaco.editor.defineTheme('dataaudit-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: '0284C7', fontStyle: 'bold' },
      { token: 'operator.sql', foreground: 'DB2777' },
      { token: 'predefined.sql', foreground: '059669' },
      { token: 'string.sql', foreground: 'B45309' },
      { token: 'number', foreground: '7C3AED' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
      { token: 'identifier', foreground: '0F172A' },
    ],
    colors: {
      'editor.background': '#F8FAFC',
      'editor.foreground': '#0F172A',
      'editorLineNumber.foreground': '#94A3B8',
      'editorLineNumber.activeForeground': '#0284C7',
      'editor.lineHighlightBackground': '#EEF2F7',
      'editor.selectionBackground': '#BAE6FD',
      'editorCursor.foreground': '#0284C7',
      'editorSuggestWidget.background': '#FFFFFF',
      'editorSuggestWidget.border': '#CBD5E1',
      'editorSuggestWidget.selectedBackground': '#EDF1F7',
    },
  });

  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    provideCompletionItems(model, position) {
      const wordInfo = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: wordInfo.startColumn,
        endColumn: wordInfo.endColumn,
      };

      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const dotMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)\.\s*([A-Za-z0-9_]*)$/);

      if (dotMatch) {
        const qualifier = dotMatch[1].toLowerCase();
        const aliasMap = extractAliasesFromSql(model.getValue());
        const resolvedTable = aliasMap.get(qualifier) ?? qualifier;
        const tableInfo = currentSchemas.find(
          (t) =>
            t.tableName.toLowerCase() === resolvedTable.toLowerCase() ||
            t.qualifiedName.toLowerCase() === resolvedTable.toLowerCase()
        );

        if (tableInfo) {
          return {
            suggestions: tableInfo.columns.map((col, idx) => ({
              label: col.name,
              kind: monaco.languages.CompletionItemKind.Field,
              detail: `${tableInfo.tableName}.${col.name} (${col.type})`,
              insertText: col.name,
              sortText: `0_${String(idx).padStart(3, '0')}`,
              range,
            })),
          };
        }
      }

      const suggestions: monaco.languages.CompletionItem[] = [];
      const seenLabels = new Set<string>();

      for (const tbl of currentSchemas) {
        const tblKey = `t:${tbl.tableName.toLowerCase()}`;
        if (!seenLabels.has(tblKey)) {
          seenLabels.add(tblKey);
          suggestions.push({
            label: tbl.tableName,
            kind: monaco.languages.CompletionItemKind.Struct,
            detail: `${tbl.relationType} (${tbl.rowCount.toLocaleString('pt-BR')} linhas)`,
            insertText: tbl.tableName,
            sortText: `1_${tbl.tableName}`,
            range,
          });
        }

        for (const col of tbl.columns) {
          const colKey = `c:${col.name.toLowerCase()}`;
          if (!seenLabels.has(colKey)) {
            seenLabels.add(colKey);
            suggestions.push({
              label: col.name,
              kind: monaco.languages.CompletionItemKind.Field,
              detail: `${col.type} · ${tbl.tableName}`,
              insertText: col.name,
              sortText: `2_${col.name}`,
              range,
            });
          }
        }
      }

      for (const kw of DUCKDB_KEYWORDS_AND_FUNCTIONS) {
        suggestions.push({
          label: kw,
          kind: kw.includes('(')
            ? monaco.languages.CompletionItemKind.Function
            : monaco.languages.CompletionItemKind.Keyword,
          detail: 'DuckDB SQL',
          insertText: kw,
          sortText: `3_${kw}`,
          range,
        });
      }

      return { suggestions };
    },
  });
}
