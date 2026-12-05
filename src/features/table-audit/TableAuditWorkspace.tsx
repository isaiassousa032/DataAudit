import { useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Code2,
  Download,
  KeyRound,
  Printer,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Table2,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import { inferScd2ColumnsFromSchema, isTemporalColumnType } from '@/core/audit';
import {
  exportAuditReportToHtml,
  exportHtmlReportToPdf,
  saveExportedTextFile,
} from '@/core/exporters';
import type { AuditExecutiveHighlight } from '@/core/types';
import { Badge, Button, Select } from '@/shared/ui';
import { AuditHistoryPanel } from './AuditHistoryPanel';
import { GrainDiscoveryTab } from './GrainDiscoveryTab';
import { PiiLgpdTab } from './PiiLgpdTab';
import { ProfilingOutliersTab } from './ProfilingOutliersTab';
import { StringHygieneTab } from './StringHygieneTab';

type AuditTabId = 'summary' | 'profiling' | 'hygiene' | 'grain' | 'pii';

export function TableAuditWorkspace() {
  const {
    tables,
    selectedTableName,
    setSelectedTableName,
    auditReportsByTable,
    auditLoadingTable,
    runAuditForTable,
    openInvestigationSql,
    openTableInDqContracts,
    openTableInTemporalScd2,
    openAiWithPrompt,
    preferences,
    setActiveView,
  } = useAuditStore();

  const [activeTab, setActiveTab] = useState<AuditTabId>('summary');
  const [exportingPdf, setExportingPdf] = useState(false);

  const activeTable = selectedTableName ?? tables[0]?.tableName ?? null;
  const activeTableSchema = tables.find((t) => t.tableName === activeTable);
  const scdInference = activeTableSchema
    ? inferScd2ColumnsFromSchema(activeTableSchema.columns)
    : null;
  const hasTemporalColumn = Boolean(
    activeTableSchema?.columns.some((c) => isTemporalColumnType(c.type))
  );
  const report = activeTable ? auditReportsByTable[activeTable] : undefined;
  const isRunning = activeTable !== null && auditLoadingTable === activeTable;

  useEffect(() => {
    if (activeTable && !auditReportsByTable[activeTable] && auditLoadingTable !== activeTable) {
      void runAuditForTable(activeTable);
    }
  }, [activeTable, auditReportsByTable, auditLoadingTable, runAuditForTable]);

  if (tables.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
        <Table2 className="w-8 h-8 text-border-strong" />
        <h2 className="text-sm font-semibold text-ink-primary">
          Nenhuma tabela carregada para o Raio-X
        </h2>
        <p className="text-xs text-ink-secondary max-w-md">
          Importe um arquivo `.parquet`, `.csv`, `.json`, `.xlsx` ou `.duckdb` na aba{' '}
          <strong>Fontes & Ingestão</strong> (ou carregue a Tabela de Teste Rápido) para auditar
          automaticamente em 1 clique.
        </p>
        <Button variant="primary" onClick={() => setActiveView('sources')}>
          Ir para Fontes & Ingestão
        </Button>
      </div>
    );
  }

  const jumpToCategory = (category: AuditExecutiveHighlight['category']) => {
    if (category === 'profiling' || category === 'outliers') setActiveTab('profiling');
    else if (category === 'hygiene') setActiveTab('hygiene');
    else if (category === 'grain') setActiveTab('grain');
    else if (category === 'pii') setActiveTab('pii');
  };

  const healthTone = !report
    ? 'neutral'
    : report.healthScore >= 85
      ? 'green'
      : report.healthScore >= 55
        ? 'amber'
        : 'red';

  const tabs: Array<{ id: AuditTabId; label: string; count?: number; tone?: 'red' | 'amber' | 'green' | 'neutral' }> = [
    { id: 'summary', label: 'Resumo Executivo', count: report?.highlights.length },
    {
      id: 'profiling',
      label: 'Colunas & Outliers',
      count: report ? report.degenerateColumns.length + report.outliers.length : undefined,
      tone:
        report && report.degenerateColumns.some((d) => d.severity === 'fail')
          ? 'red'
          : report && (report.degenerateColumns.length > 0 || report.outliers.length > 0)
            ? 'amber'
            : 'green',
    },
    {
      id: 'hygiene',
      label: 'Higiene de Strings',
      count: report?.stringHygiene.length,
      tone:
        report && report.stringHygiene.some((h) => h.severity === 'fail')
          ? 'red'
          : report && report.stringHygiene.length > 0
            ? 'amber'
            : 'green',
    },
    {
      id: 'grain',
      label: 'Grão & Unicidade',
      count: report?.grainDiscovery.confirmedKeys.length,
      tone: report && report.grainDiscovery.confirmedKeys.length > 0 ? 'green' : 'amber',
    },
    {
      id: 'pii',
      label: 'PII & LGPD',
      count: report?.piiScan.findings.length,
      tone: report && report.piiScan.hasPiiDetected ? 'red' : 'green',
    },
  ];

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Header do Raio-X */}
      <div className="px-4 py-2.5 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <Activity className="w-4 h-4 text-ink-secondary shrink-0" />
          <span className="text-xs font-semibold text-ink-secondary">Tabela:</span>
          <Select
            value={activeTable ?? ''}
            onChange={(e) => {
              const next = e.target.value;
              setSelectedTableName(next);
              if (next && !auditReportsByTable[next]) {
                void runAuditForTable(next);
              }
            }}
            className="h-7 px-2.5 min-w-[180px] max-w-[300px] rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
          >
            {tables.map((t) => (
              <option key={t.tableName} value={t.tableName}>
                {t.tableName} ({t.rowCount.toLocaleString('pt-BR')} linhas)
              </option>
            ))}
          </Select>

          <Button
            size="sm"
            variant="primary"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${isRunning ? 'animate-spin' : ''}`} />}
            onClick={() => activeTable && void runAuditForTable(activeTable)}
            disabled={isRunning || !activeTable}
          >
            {isRunning ? 'Auditando...' : 'Atualizar Raio-X'}
          </Button>

          {activeTable && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => openTableInDqContracts(activeTable)}
            >
              Contratos DQ & Exportar
            </Button>
          )}

          {activeTable && (hasTemporalColumn || scdInference?.looksLikeScd2) && (
            <Button
              size="sm"
              variant="secondary"
              icon={<CalendarClock className="w-3.5 h-3.5" />}
              onClick={() =>
                openTableInTemporalScd2(
                  activeTable,
                  scdInference?.looksLikeScd2 ? 'scd2' : 'temporal'
                )
              }
              title="Auditar completude temporal (lacunas/volume) ou integridade SCD Tipo 2 nesta tabela"
            >
              {scdInference?.looksLikeScd2 ? 'Auditar SCD2' : 'Temporal & SCD2'}
            </Button>
          )}

          {report && activeTable && (
            <>
              <Button
                size="sm"
                variant="secondary"
                icon={<Download className="w-3.5 h-3.5" />}
                onClick={() => {
                  const html = exportAuditReportToHtml({
                    tableReport: report,
                    options: {
                      redactRowSamples: preferences.redactSamplesInExports,
                      title: `Relatório de Auditoria DataAudit — ${activeTable}`,
                    },
                  });
                  void saveExportedTextFile({
                    defaultFileName: `dataaudit-${activeTable}.html`,
                    content: html,
                    mimeType: 'text/html',
                    filters: [{ name: 'HTML Autônomo', extensions: ['html'] }],
                  });
                }}
                title="Salvar relatório de Raio-X em HTML autônomo offline (LGPD Safe)"
              >
                HTML
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<Printer className="w-3.5 h-3.5" />}
                disabled={exportingPdf}
                onClick={async () => {
                  setExportingPdf(true);
                  try {
                    const html = exportAuditReportToHtml({
                      tableReport: report,
                      options: {
                        redactRowSamples: preferences.redactSamplesInExports,
                        title: `Relatório de Auditoria DataAudit — ${activeTable}`,
                      },
                    });
                    await exportHtmlReportToPdf({
                      defaultFileName: `dataaudit-${activeTable}.pdf`,
                      html,
                    });
                  } finally {
                    setExportingPdf(false);
                  }
                }}
                title="Exportar relatório de Raio-X em PDF A4"
              >
                {exportingPdf ? 'PDF...' : 'PDF'}
              </Button>
            </>
          )}

          {report?.samplingApplied.isSampled && (
            <div className="flex items-center gap-1.5">
              <Badge tone="amber">
                Amostra {report.samplingApplied.sampleSize?.toLocaleString('pt-BR')} /{' '}
                {report.samplingApplied.totalRows.toLocaleString('pt-BR')} linhas
              </Badge>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  activeTable && void runAuditForTable(activeTable, { forceFullScan: true })
                }
                disabled={isRunning}
              >
                Scan 100%
              </Button>
            </div>
          )}
        </div>

        {report && (
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
            <Badge tone={healthTone}>Saúde: {report.healthScore}/100</Badge>
            <Badge tone={report.counts.fail > 0 ? 'red' : 'neutral'}>
              {report.counts.fail} crítico(s)
            </Badge>
            <Badge tone={report.counts.warn > 0 ? 'amber' : 'neutral'}>
              {report.counts.warn} alerta(s)
            </Badge>
            <Badge tone="neutral">{report.totalExecutionMs.toFixed(0)} ms</Badge>
          </div>
        )}
      </div>

      {/* Barra de Abas */}
      <div className="px-4 py-1.5 border-b border-border-subtle bg-surface/60 flex items-center gap-1 overflow-x-auto shrink-0">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap border ${
                isActive
                  ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                  : 'text-ink-muted hover:text-ink-primary hover:bg-elevated/50 border-transparent'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="px-1.5 py-0.5 rounded bg-canvas border border-border-subtle text-[10px] font-mono text-ink-secondary tabular-nums leading-none">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Conteúdo */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {isRunning && !report ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-xs font-mono text-info">
            <RefreshCw className="w-5 h-5 animate-spin" />
            <span>Executando Raio-X completo (Profiling, Outliers, Higiene, Grão e PII)...</span>
          </div>
        ) : !report ? (
          <div className="h-full flex items-center justify-center text-xs text-ink-muted">
            Clique em &ldquo;Atualizar Raio-X&rdquo; para auditar esta tabela.
          </div>
        ) : activeTab === 'summary' ? (
          <div className="h-full overflow-y-auto p-5 max-w-6xl mx-auto space-y-5">
            {/* Cards KPI */}
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3 font-mono tabular-nums">
              <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">Linhas</div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.profiling.rowCount.toLocaleString('pt-BR')}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">Colunas</div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.profiling.columnCount}
                </div>
              </div>
              <div
                className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card"
                title="Colunas Degeneradas / Outliers"
              >
                <div className="text-[10px] text-ink-muted flex items-center gap-1 whitespace-nowrap truncate">
                  <BarChart3 className="w-3 h-3 text-ink-muted shrink-0" />
                  <span className="truncate">Degen. / Outliers</span>
                </div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.degenerateColumns.length} / {report.outliers.length}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                <div className="text-[10px] text-ink-muted flex items-center gap-1 whitespace-nowrap truncate">
                  <Sparkles className="w-3 h-3 text-ink-muted shrink-0" />
                  <span className="truncate">Higiene Strings</span>
                </div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.stringHygiene.length}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                <div className="text-[10px] text-ink-muted flex items-center gap-1 whitespace-nowrap truncate">
                  <KeyRound className="w-3 h-3 text-ink-muted shrink-0" />
                  <span className="truncate">PKs Confirmadas</span>
                </div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.grainDiscovery.confirmedKeys.length}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                <div className="text-[10px] text-ink-muted flex items-center gap-1 whitespace-nowrap truncate">
                  <ShieldAlert className="w-3 h-3 text-ink-muted shrink-0" />
                  <span className="truncate">Colunas PII</span>
                </div>
                <div className="text-base font-semibold text-ink-primary mt-1">
                  {report.piiScan.findings.length}
                </div>
              </div>
            </div>

            {/* Histórico de Health Score ao longo do tempo */}
            <AuditHistoryPanel tableName={report.tableName} />

            {/* Achados Priorizados */}
            <div className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                Diagnósticos Priorizados ({report.highlights.length})
              </h2>

              {report.highlights.length === 0 ? (
                <div className="rounded-xl border border-border-subtle bg-surface p-5 flex items-center gap-3 text-xs studio-card">
                  <CheckCircle2 className="w-5 h-5 text-ok shrink-0" />
                  <div>
                    <div className="font-semibold text-sm text-ink-primary">
                      Tabela Limpa — Nenhum Problema Detectado
                    </div>
                    <p className="text-ink-secondary mt-0.5">
                      Sem colunas degeneradas, outliers extremos, sujeira de strings, ausência de PK
                      ou vazamento PII em{' '}
                      <code className="font-mono px-1.5 py-0.5 rounded bg-elevated text-ink-primary">
                        {report.tableName}
                      </code>
                      .
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {report.highlights.map((h) => (
                    <div
                      key={h.id}
                      className="rounded-lg border border-border-subtle bg-surface p-3.5 flex flex-wrap items-start justify-between gap-3 hover:border-border-strong transition-colors"
                    >
                      <div className="flex items-start gap-2.5 min-w-[240px] flex-1">
                        {h.severity === 'fail' ? (
                          <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-ink-primary">{h.title}</span>
                            <Badge
                              tone={
                                h.severity === 'fail'
                                  ? 'red'
                                  : h.severity === 'warn'
                                    ? 'amber'
                                    : 'cyan'
                              }
                            >
                              {h.severity.toUpperCase()}
                            </Badge>
                          </div>
                          <p className="text-xs text-ink-secondary leading-relaxed">{h.detail}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => jumpToCategory(h.category)}
                        >
                          Ver detalhes
                        </Button>
                        {h.investigationSql && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Code2 className="w-3 h-3" />}
                            onClick={() => openInvestigationSql(h.investigationSql!, h.title.slice(0, 22))}
                          >
                            SQL
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Sparkles className="w-3 h-3" />}
                          onClick={() =>
                            openAiWithPrompt(
                              `Explique a causa raiz e gere uma correção em DuckDB SQL para este achado no Raio-X da tabela "${report.tableName}": [${h.severity.toUpperCase()} · ${h.category}] ${h.title} — ${h.detail}`,
                              { autoSend: true }
                            )
                          }
                          title="Enviar contexto Metadata-Only deste achado para o Assistente IA"
                        >
                          Perguntar à IA
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : activeTab === 'profiling' ? (
          <ProfilingOutliersTab report={report} />
        ) : activeTab === 'hygiene' ? (
          <StringHygieneTab report={report} />
        ) : activeTab === 'grain' ? (
          <GrainDiscoveryTab report={report} />
        ) : (
          <PiiLgpdTab report={report} />
        )}
      </div>
    </div>
  );
}
