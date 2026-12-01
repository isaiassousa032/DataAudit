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

  monaco.editor.defineTheme('dataaudit-obsidian', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: '8BE9FD', fontStyle: 'bold' },
      { token: 'operator.sql', foreground: 'FF79C6' },
      { token: 'predefined.sql', foreground: '50FA7B' },
      { token: 'string.sql', foreground: 'FFB86C' },
      { token: 'number', foreground: 'F1FA8C' },
      { token: 'comment', foreground: '6C7293', fontStyle: 'italic' },
      { token: 'identifier', foreground: 'E6E9F4' },
    ],
    colors: {
      'editor.background': '#0A0B10',
      'editor.foreground': '#E6E9F4',
      'editorLineNumber.foreground': '#4B5070',
      'editorLineNumber.activeForeground': '#8BE9FD',
      'editor.lineHighlightBackground': '#13141F',
      'editor.selectionBackground': '#2B3A55',
      'editorCursor.foreground': '#8BE9FD',
      'editorSuggestWidget.background': '#13141F',
      'editorSuggestWidget.border': '#343852',
      'editorSuggestWidget.selectedBackground': '#24273A',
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
