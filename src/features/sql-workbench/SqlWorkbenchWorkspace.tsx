import { useCallback, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  Download,
  FileCode2,
  FileSpreadsheet,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Square,
  Table2,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { SplitWorkspace } from '@/app/layout/SplitWorkspace';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  getDataEngine,
  QueryCancelledError,
  QueryTimeoutError,
  quoteQualifiedName,
  quoteSqlIdentifier,
  type QueryExecutionResult,
} from '@/core/engine';
import { exportSqlQueryResult, type SqlExportFormat } from '@/core/exporters';
import { clearQueryHistory, db, recordQueryHistory } from '@/core/storage';
import { Badge, Button } from '@/shared/ui';
import { ResultGrid } from './ResultGrid';
import { SqlEditor } from './SqlEditor';

function formatSqlTableRef(tableName: string): string {
  if (tableName.includes('.')) {
    return quoteQualifiedName(tableName.split('.'));
  }
  return quoteSqlIdentifier(tableName);
}

interface TabRunState {
  result: QueryExecutionResult | null;
  errorMessage: string | null;
  wasCancelled: boolean;
  executedSql: string;
}

export function SqlWorkbenchWorkspace() {
  const {
    tables,
    engineSnapshot,
    workbenchTabs,
    activeWorkbenchTabId,
    workbenchSql,
    setWorkbenchSql,
    addWorkbenchTab,
    closeWorkbenchTab,
    setActiveWorkbenchTab,
    renameWorkbenchTab,
    openSqlInJoinAudit,
    preferences,
    refreshCatalog,
  } = useAuditStore();

  const [tabStates, setTabStates] = useState<Record<string, TabRunState>>({});
  const [running, setRunning] = useState(false);
  const [activeBottomTab, setActiveBottomTab] = useState<'results' | 'history'>('results');
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [exportingFormat, setExportingFormat] = useState<SqlExportFormat | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);

  const queryHistory = useLiveQuery(
    () => db.queryHistory.orderBy('executedAt').reverse().limit(50).toArray(),
    []
  );

  const activeTab = workbenchTabs.find((t) => t.id === activeWorkbenchTabId) ?? workbenchTabs[0];
  const currentTabState = tabStates[activeWorkbenchTabId] ?? {
    result: null,
    errorMessage: null,
    wasCancelled: false,
    executedSql: '',
  };

  const runtimeLabel =
    engineSnapshot.runtime === 'electron-native'
      ? `DuckDB Nativo ${engineSnapshot.duckdbVersion ?? ''}`.trim()
      : `DuckDB-Wasm (${engineSnapshot.bundleKind ?? 'wasm'})`;

  const updateCurrentTabState = useCallback((tabId: string, next: TabRunState) => {
    setTabStates((prev) => ({ ...prev, [tabId]: next }));
  }, []);

  const runSql = useCallback(
    async (overrideSql?: string) => {
      const sqlToRun = (overrideSql ?? workbenchSql).trim();
      if (!sqlToRun || running) return;

      const targetTabId = activeWorkbenchTabId;
      const engine = getDataEngine();
      const requestId = `wb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      activeRequestIdRef.current = requestId;

      setRunning(true);
      setExportFeedback(null);
      updateCurrentTabState(targetTabId, {
        result: currentTabState.result,
        errorMessage: null,
        wasCancelled: false,
        executedSql: sqlToRun,
      });
      setActiveBottomTab('results');
      const startedAt = performance.now();

      try {
        const execResult = await engine.executeQuery(sqlToRun, {
          requestId,
          timeoutMs: preferences.queryTimeoutMs,
          maxRows: preferences.maxPreviewRows,
        });
        updateCurrentTabState(targetTabId, {
          result: execResult,
          errorMessage: null,
          wasCancelled: false,
          executedSql: sqlToRun,
        });

        await recordQueryHistory({
          sql: sqlToRun,
          executedAt: new Date().toISOString(),
          executionTimeMs: execResult.executionTimeMs,
          rowCount: execResult.totalRowsInResult,
          status: 'success',
        });

        // Se executou DDL (CREATE/DROP/ATTACH), atualiza catálogo automaticamente
        if (/^\s*(create|drop|alter|attach|detach)\b/i.test(sqlToRun)) {
          await refreshCatalog();
        }
      } catch (err) {
        const elapsed = Math.round((performance.now() - startedAt) * 100) / 100;
        if (err instanceof QueryCancelledError) {
          updateCurrentTabState(targetTabId, {
            result: null,
            errorMessage: null,
            wasCancelled: true,
            executedSql: sqlToRun,
          });
          await recordQueryHistory({
            sql: sqlToRun,
            executedAt: new Date().toISOString(),
            executionTimeMs: elapsed,
            rowCount: 0,
            status: 'cancelled',
          });
        } else if (err instanceof QueryTimeoutError) {
          updateCurrentTabState(targetTabId, {
            result: null,
            errorMessage: err.message,
            wasCancelled: false,
            executedSql: sqlToRun,
          });
          await recordQueryHistory({
            sql: sqlToRun,
            executedAt: new Date().toISOString(),
            executionTimeMs: elapsed,
            rowCount: 0,
            status: 'timeout',
            errorMessage: err.message,
          });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          updateCurrentTabState(targetTabId, {
            result: null,
            errorMessage: msg,
            wasCancelled: false,
            executedSql: sqlToRun,
          });
          await recordQueryHistory({
            sql: sqlToRun,
            executedAt: new Date().toISOString(),
            executionTimeMs: elapsed,
            rowCount: 0,
            status: 'error',
            errorMessage: msg,
          });
        }
      } finally {
        activeRequestIdRef.current = null;
        setRunning(false);
      }
    },
    [
      activeWorkbenchTabId,
      currentTabState.result,
      workbenchSql,
      running,
      preferences.queryTimeoutMs,
      preferences.maxPreviewRows,
      refreshCatalog,
      updateCurrentTabState,
    ]
  );

  const handleExport = async (format: SqlExportFormat) => {
    if (!currentTabState.result || exportingFormat) return;
    setExportingFormat(format);
    setExportFeedback(null);
    try {
      const engine = getDataEngine();
      const baseName = (activeTab?.title ?? 'resultado')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_');
      const outcome = await exportSqlQueryResult({
        engine,
        sql: currentTabState.executedSql || workbenchSql,
        result: currentTabState.result,
        format,
        baseName,
      });
      if (outcome.saved) {
        setExportFeedback({
          tone: 'ok',
          text: `Exportado .${format} (${outcome.rowCount.toLocaleString('pt-BR')} linhas${
            outcome.usedNativeCopy ? ' · DuckDB COPY' : ''
          })`,
        });
        setTimeout(() => setExportFeedback(null), 4000);
      }
    } catch (err) {
      setExportFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : `Falha ao exportar .${format}.`,
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const handleCancel = async () => {
    const reqId = activeRequestIdRef.current;
    if (!reqId) return;
    const engine = getDataEngine();
    await engine.cancelQuery(reqId);
  };

  const toggleTableExpand = (tableName: string) => {
    setExpandedTables((prev) => ({ ...prev, [tableName]: !prev[tableName] }));
  };

  const insertSnippet = (snippet: string) => {
    setWorkbenchSql(workbenchSql.trim() ? `${workbenchSql.trimEnd()}\n${snippet}` : snippet);
  };

  const commitRename = () => {
    if (editingTabId && editingTitle.trim()) {
      renameWorkbenchTab(editingTabId, editingTitle.trim());
    }
    setEditingTabId(null);
    setEditingTitle('');
  };

  const schemaSidebar = (
    <div className="h-full flex flex-col bg-surface border-r border-border-subtle overflow-hidden">
      <div className="px-3 py-2.5 border-b border-border-subtle flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
          <Database className="w-3.5 h-3.5 text-info" />
          <span>Catálogo DuckDB</span>
          <Badge tone="neutral">{tables.length}</Badge>
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw className="w-3 h-3" />}
          onClick={() => void refreshCatalog()}
          title="Recarregar catálogo de tabelas"
        />
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {tables.length === 0 ? (
          <div className="p-4 text-center text-xs text-ink-muted space-y-2">
            <Table2 className="w-5 h-5 mx-auto text-border-strong" />
            <p>Nenhuma tabela carregada ainda.</p>
            <p className="text-[11px]">
              Importe arquivos na aba <strong className="text-ink-secondary">Fontes</strong> ou
              crie uma tabela via SQL.
            </p>
          </div>
        ) : (
          tables.map((tbl) => {
            const expanded = Boolean(expandedTables[tbl.tableName]);
            const safeRef = formatSqlTableRef(tbl.tableName);
            return (
              <div
                key={tbl.tableName}
                className="rounded-md border border-border-subtle/70 bg-canvas/60 overflow-hidden"
              >
                <div className="px-2 py-1.5 flex items-center justify-between gap-1 hover:bg-elevated/60">
                  <button
                    type="button"
                    onClick={() => toggleTableExpand(tbl.tableName)}
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {expanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    )}
                    <span
                      className="font-mono text-xs text-ink-primary truncate"
                      title={tbl.tableName}
                    >
                      {tbl.tableName}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                      {tbl.rowCount.toLocaleString('pt-BR')}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const q = `SELECT *\nFROM ${safeRef}\nLIMIT 100;`;
                        setWorkbenchSql(q);
                        void runSql(q);
                      }}
                      title="Preview 100 linhas"
                      className="p-1 rounded hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const q = `SUMMARIZE ${safeRef};`;
                        setWorkbenchSql(q);
                        void runSql(q);
                      }}
                      title="Executar SUMMARIZE"
                      className="p-1 rounded hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
                    >
                      <Zap className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="border-t border-border-subtle/60 bg-inset/70 px-2.5 py-1.5 space-y-0.5">
                    {tbl.columns.map((col) => (
                      <button
                        key={col.name}
                        type="button"
                        onClick={() => insertSnippet(quoteSqlIdentifier(col.name))}
                        className="w-full flex items-center justify-between gap-2 py-0.5 px-1 rounded hover:bg-elevated/70 text-left cursor-pointer"
                        title="Clique para inserir coluna no editor"
                      >
                        <span className="font-mono text-[11px] text-ink-secondary truncate">
                          {col.name}
                        </span>
                        <span className="font-mono text-[10px] text-info/75 shrink-0">
                          {col.type}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const editorAndOutput = (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Barra de Múltiplas Abas SQL — estilo guias modernas VS Code */}
      <div className="relative bg-[var(--da-tabstrip-bg)] shrink-0 select-none">
        {/* Linha inferior contínua sob as abas inativas */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-border-subtle z-0" />

        <div className="relative flex items-end gap-0.5 px-2.5 pt-1.5 overflow-x-auto">
          {workbenchTabs.map((tab) => {
            const isActive = tab.id === activeWorkbenchTabId;
            const isEditing = editingTabId === tab.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveWorkbenchTab(tab.id)}
                onDoubleClick={() => {
                  setEditingTabId(tab.id);
                  setEditingTitle(tab.title);
                }}
                className={`group relative inline-flex items-center gap-2 shrink-0 cursor-pointer transition-colors max-w-[210px] ${
                  isActive
                    ? 'z-10 h-[34px] px-3 rounded-t-[10px] bg-surface border border-b-0 border-border-subtle text-ink-primary font-medium'
                    : 'z-[1] h-[32px] mb-[1px] px-3 rounded-t-[8px] bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-surface/45'
                }`}
                title="Duplo clique para renomear aba"
              >
                {/* Curvas côncavas inferiores (estilo guias VS Code modernas) */}
                {isActive && (
                  <>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 8 8"
                      className="pointer-events-none absolute -left-[8px] bottom-0 w-2 h-2"
                    >
                      <path d="M8 0 A8 8 0 0 1 0 8 L8 8 Z" fill="var(--color-surface)" />
                      <path
                        d="M7.5 0 A7.5 7.5 0 0 1 0 7.5"
                        fill="none"
                        stroke="var(--color-border-subtle)"
                        strokeWidth="1"
                      />
                    </svg>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 8 8"
                      className="pointer-events-none absolute -right-[8px] bottom-0 w-2 h-2"
                    >
                      <path d="M0 0 A8 8 0 0 0 8 8 L0 8 Z" fill="var(--color-surface)" />
                      <path
                        d="M0.5 0 A7.5 7.5 0 0 0 8 7.5"
                        fill="none"
                        stroke="var(--color-border-subtle)"
                        strokeWidth="1"
                      />
                    </svg>
                  </>
                )}

                <FileCode2
                  className={`w-3.5 h-3.5 shrink-0 transition-colors ${
                    isActive
                      ? 'text-info'
                      : 'text-ink-muted group-hover:text-info/80'
                  }`}
                />

                {isEditing ? (
                  <input
                    type="text"
                    autoFocus
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') {
                        setEditingTabId(null);
                        setEditingTitle('');
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-24 bg-inset border border-border-strong rounded px-1.5 py-0 text-xs text-ink-primary focus:outline-none"
                  />
                ) : (
                  <span className="truncate text-[12px] leading-none">{tab.title}</span>
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setTabStates((prev) => {
                      const next = { ...prev };
                      delete next[tab.id];
                      return next;
                    });
                    closeWorkbenchTab(tab.id);
                  }}
                  className={`p-0.5 rounded-md hover:bg-elevated text-ink-muted hover:text-ink-primary transition-opacity cursor-pointer shrink-0 ${
                    isActive
                      ? 'opacity-75 hover:opacity-100'
                      : 'opacity-0 group-hover:opacity-80 hover:!opacity-100'
                  }`}
                  title="Fechar aba"
                  aria-label={`Fechar ${tab.title}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => addWorkbenchTab()}
            className="relative z-[1] h-7 w-7 mb-1 ml-1 rounded-md hover:bg-surface/70 text-ink-muted hover:text-ink-primary inline-flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            title="Nova aba SQL"
            aria-label="Nova aba SQL"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Toolbar SQL */}
      <div className="px-3 py-2 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={<Play className="w-3.5 h-3.5" />}
            onClick={() => void runSql()}
            disabled={running || engineSnapshot.status !== 'ready'}
          >
            {running ? 'Executando...' : 'Executar (Ctrl+Enter)'}
          </Button>
          {running && (
            <Button
              variant="danger"
              size="sm"
              icon={<Square className="w-3 h-3" />}
              onClick={() => void handleCancel()}
            >
              Cancelar Query
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSqlInJoinAudit(workbenchSql)}
            disabled={!workbenchSql.trim()}
            title="Enviar esta query para o Visualizador de JOINs & Linter SQL"
          >
            Auditar JOINs / Linter
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-ink-muted">
          <Badge tone="neutral">Limite UI: {preferences.maxPreviewRows.toLocaleString('pt-BR')}</Badge>
          <Badge tone="neutral">Timeout: {(preferences.queryTimeoutMs / 1000).toFixed(0)}s</Badge>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const stressSql = `-- Teste de cancelamento / timeout controlado (gera 25M linhas)
SELECT COUNT(*) AS total
FROM range(5000) a CROSS JOIN range(5000) b
WHERE (a.range * 31 + b.range * 17) % 97 = 0;`;
              setWorkbenchSql(stressSql);
            }}
            title="Carregar query pesada para testar o botão Cancelar Query"
          >
            Query Stress
          </Button>
        </div>
      </div>

      {/* Split vertical: Editor Monaco <-> Resultados / Histórico */}
      <div className="flex-1 min-h-0">
        <SplitWorkspace
          direction="vertical"
          autoSaveId="dataaudit:workbench:v"
          defaultSizes={[46, 54]}
          minSizes={[20, 22]}
          first={
            <SqlEditor
              value={workbenchSql}
              onChange={setWorkbenchSql}
              onExecute={() => void runSql()}
              schemas={tables}
              fontSize={preferences.sqlFontSize}
            />
          }
          second={
            <div className="h-full flex flex-col overflow-hidden bg-canvas">
              <div className="px-3 py-1.5 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveBottomTab('results')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors border ${
                      activeBottomTab === 'results'
                        ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                        : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
                    }`}
                  >
                    Resultados
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveBottomTab('history')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                      activeBottomTab === 'history'
                        ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                        : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    Histórico ({queryHistory?.length ?? 0})
                  </button>
                </div>

                {/* Ações de Exportação direta (.csv / .xlsx / .parquet) */}
                {activeBottomTab === 'results' && currentTabState.result && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {exportFeedback && (
                      <span
                        className={`text-[11px] font-mono inline-flex items-center gap-1 ${
                          exportFeedback.tone === 'ok' ? 'text-ok' : 'text-danger'
                        }`}
                      >
                        {exportFeedback.tone === 'ok' && <Check className="w-3 h-3" />}
                        {exportFeedback.text}
                      </span>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        exportingFormat === 'csv' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )
                      }
                      disabled={Boolean(exportingFormat)}
                      onClick={() => void handleExport('csv')}
                      title="Exportar resultado para CSV (UTF-8)"
                    >
                      CSV
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        exportingFormat === 'xlsx' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <FileSpreadsheet className="w-3 h-3" />
                        )
                      }
                      disabled={Boolean(exportingFormat)}
                      onClick={() => void handleExport('xlsx')}
                      title="Exportar resultado para Excel (.xlsx) 100% offline"
                    >
                      XLSX
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        exportingFormat === 'parquet' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )
                      }
                      disabled={Boolean(exportingFormat)}
                      onClick={() => void handleExport('parquet')}
                      title="Exportar resultado completo via DuckDB COPY TO Parquet"
                    >
                      Parquet
                    </Button>
                  </div>
                )}

                {activeBottomTab === 'history' && (queryHistory?.length ?? 0) > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 className="w-3 h-3" />}
                    onClick={() => void clearQueryHistory()}
                  >
                    Limpar histórico
                  </Button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {activeBottomTab === 'results' ? (
                  <ResultGrid
                    result={currentTabState.result}
                    errorMessage={currentTabState.errorMessage}
                    wasCancelled={currentTabState.wasCancelled}
                    isLoading={running}
                    runtimeLabel={runtimeLabel}
                  />
                ) : (
                  <div className="h-full overflow-y-auto p-3 space-y-2">
                    {!queryHistory || queryHistory.length === 0 ? (
                      <div className="text-xs text-ink-muted text-center py-8">
                        Nenhuma consulta executada ainda nesta máquina.
                      </div>
                    ) : (
                      queryHistory.map((item) => (
                        <div
                          key={item.id}
                          onClick={() => {
                            setWorkbenchSql(item.sql);
                            setActiveBottomTab('results');
                          }}
                          className="p-2.5 rounded-lg border border-border-subtle bg-surface hover:border-border-strong cursor-pointer space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                            <div className="flex items-center gap-2">
                              <Badge
                                tone={
                                  item.status === 'success'
                                    ? 'green'
                                    : item.status === 'cancelled'
                                      ? 'amber'
                                      : 'red'
                                }
                              >
                                {item.status}
                              </Badge>
                              <span className="text-ink-muted tabular-nums inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {item.executionTimeMs.toFixed(1)} ms
                              </span>
                              {item.status === 'success' && (
                                <span className="text-ink-secondary tabular-nums">
                                  {item.rowCount.toLocaleString('pt-BR')} linhas
                                </span>
                              )}
                            </div>
                            <span className="text-ink-muted">
                              {new Date(item.executedAt).toLocaleTimeString('pt-BR')}
                            </span>
                          </div>
                          <pre className="font-mono text-[11px] text-ink-primary whitespace-pre-wrap line-clamp-3">
                            {item.sql}
                          </pre>
                          {item.errorMessage && (
                            <p className="font-mono text-[10px] text-danger truncate">
                              {item.errorMessage}
                            </p>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          }
        />
      </div>
    </div>
  );

  return (
    <SplitWorkspace
      direction="horizontal"
      autoSaveId="dataaudit:workbench:h"
      defaultSizes={[24, 76]}
      minSizes={[16, 40]}
      first={schemaSidebar}
      second={editorAndOutput}
    />
  );
}
