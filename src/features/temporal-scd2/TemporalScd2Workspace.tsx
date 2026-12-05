import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileCode2,
  History,
  Lock,
  Play,
  Sparkles,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  inferScd2ColumnsFromSchema,
  isTemporalColumnType,
  runScd2IntegrityAudit,
  runTemporalCompletenessAudit,
} from '@/core/audit';
import { getDataEngine } from '@/core/engine';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
  saveExportedTextFile,
} from '@/core/exporters';
import type {
  Scd2AuditReport,
  Scd2CheckCode,
  Scd2IntervalConvention,
  Scd2OpenEndMode,
  TemporalCompletenessReport,
  TemporalGranularity,
} from '@/core/types';
import { Badge, Button, Select, type BadgeTone } from '@/shared/ui';

const SCD2_ISSUE_SHORT: Record<Scd2CheckCode, { label: string; tone: BadgeTone }> = {
  OVERLAPPING_VERSIONS: { label: 'OVERLAP', tone: 'red' },
  MULTIPLE_CURRENT_RECORDS: { label: 'MULTI-ATUAL', tone: 'red' },
  INVERTED_INTERVAL: { label: 'INVERTIDO', tone: 'red' },
  TIMELINE_GAP: { label: 'GAP', tone: 'amber' },
  NULL_OR_DUPLICATE_START: { label: 'INÍCIO INVÁLIDO', tone: 'red' },
  CURRENT_FLAG_MISMATCH: { label: 'FLAG DIVERGENTE', tone: 'red' },
};

export function TemporalScd2Workspace() {
  const {
    tables,
    selectedTableName,
    temporalInitialTab,
    preferences,
    refreshCatalog,
    openInvestigationSql,
    openAiWithPrompt,
    setActiveView,
  } = useAuditStore();

  const [activeMode, setActiveMode] = useState<'temporal' | 'scd2'>(temporalInitialTab);
  const [redactSamples, setRedactSamples] = useState<boolean>(preferences.redactSamplesInExports);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Estado: Completude Temporal
  const [tempTable, setTempTable] = useState<string>(selectedTableName ?? '');
  const [dateColumn, setDateColumn] = useState<string>('');
  const [granularity, setGranularity] = useState<TemporalGranularity | 'auto'>('auto');
  const [groupByCol, setGroupByCol] = useState<string>('');
  const [runningTemp, setRunningTemp] = useState(false);
  const [tempError, setTempError] = useState<string | null>(null);
  const [tempReport, setTempReport] = useState<TemporalCompletenessReport | null>(null);

  // Estado: SCD Tipo 2
  const [scdTable, setScdTable] = useState<string>(selectedTableName ?? '');
  const [bkColumn, setBkColumn] = useState<string>('');
  const [validFromCol, setValidFromCol] = useState<string>('');
  const [validToCol, setValidToCol] = useState<string>('');
  const [isCurrentCol, setIsCurrentCol] = useState<string>('');
  const [convention, setConvention] = useState<Scd2IntervalConvention>('half_open');
  const [openEndMode, setOpenEndMode] = useState<Scd2OpenEndMode>('both');
  const [runningScd, setRunningScd] = useState(false);
  const [scdError, setScdError] = useState<string | null>(null);
  const [scdReport, setScdReport] = useState<Scd2AuditReport | null>(null);

  useEffect(() => {
    setActiveMode(temporalInitialTab);
  }, [temporalInitialTab]);

  // Sincroniza tabela ativa ao entrar no workspace
  useEffect(() => {
    if (tables.length === 0) return;
    const names = new Set(tables.map((t) => t.tableName));
    if (!tempTable || !names.has(tempTable)) {
      setTempTable(
        selectedTableName && names.has(selectedTableName)
          ? selectedTableName
          : tables[0].tableName
      );
    }
    if (!scdTable || !names.has(scdTable)) {
      setScdTable(
        selectedTableName && names.has(selectedTableName)
          ? selectedTableName
          : tables[0].tableName
      );
    }
  }, [tables, selectedTableName, tempTable, scdTable]);

  const tempSchema = useMemo(
    () => tables.find((t) => t.tableName === tempTable),
    [tables, tempTable]
  );
  const scdSchema = useMemo(
    () => tables.find((t) => t.tableName === scdTable),
    [tables, scdTable]
  );

  // Auto-seleciona melhor coluna temporal ao trocar tabela na aba Temporal
  useEffect(() => {
    if (!tempSchema) return;
    const colNames = tempSchema.columns.map((c) => c.name);
    if (!dateColumn || !colNames.includes(dateColumn)) {
      const temporalCol =
        tempSchema.columns.find((c) => isTemporalColumnType(c.type))?.name ??
        colNames.find((n) => /(date|data|dt_|_at$|timestamp|created|updated|ref)/i.test(n)) ??
        colNames[0] ??
        '';
      setDateColumn(temporalCol);
    }
    if (groupByCol && !colNames.includes(groupByCol)) {
      setGroupByCol('');
    }
  }, [tempSchema, dateColumn, groupByCol]);

  // Auto-infere colunas SCD Tipo 2 ao trocar tabela na aba SCD2
  useEffect(() => {
    if (!scdSchema) return;
    const colNames = scdSchema.columns.map((c) => c.name);
    const inferred = inferScd2ColumnsFromSchema(scdSchema.columns);
    if (!bkColumn || !colNames.includes(bkColumn)) {
      setBkColumn(inferred.businessKeyColumn || colNames[0] || '');
    }
    if (!validFromCol || !colNames.includes(validFromCol)) {
      setValidFromCol(
        inferred.validFromColumn ||
          scdSchema.columns.find((c) => isTemporalColumnType(c.type))?.name ||
          colNames[0] ||
          ''
      );
    }
    if (!validToCol || !colNames.includes(validToCol)) {
      const secondTemporal = scdSchema.columns.filter((c) => isTemporalColumnType(c.type))[1]?.name;
      setValidToCol(inferred.validToColumn || secondTemporal || colNames[1] || colNames[0] || '');
    }
    if (isCurrentCol && !colNames.includes(isCurrentCol)) {
      setIsCurrentCol(inferred.isCurrentColumn);
    } else if (!isCurrentCol && inferred.isCurrentColumn) {
      setIsCurrentCol(inferred.isCurrentColumn);
    }
  }, [scdSchema, bkColumn, validFromCol, validToCol, isCurrentCol]);

  const handleRunTemporal = async (
    overrideTable?: string,
    overrideCol?: string,
    overrideGroup?: string
  ) => {
    const tName = overrideTable ?? tempTable;
    const dCol = overrideCol ?? dateColumn;
    const gCol = overrideGroup !== undefined ? overrideGroup : groupByCol;
    if (!tName || !dCol) return;

    setRunningTemp(true);
    setTempError(null);
    try {
      const rep = await runTemporalCompletenessAudit(getDataEngine(), tName, dCol, {
        granularity,
        groupByColumn: gCol || null,
      });
      setTempReport(rep);
    } catch (err) {
      setTempError(err instanceof Error ? err.message : 'Falha na auditoria temporal.');
    } finally {
      setRunningTemp(false);
    }
  };

  const handleRunScd2 = async (
    overrideTable?: string,
    overrideCfg?: {
      bk: string;
      vFrom: string;
      vTo: string;
      isCur: string;
    }
  ) => {
    const tName = overrideTable ?? scdTable;
    const bk = overrideCfg?.bk ?? bkColumn;
    const vf = overrideCfg?.vFrom ?? validFromCol;
    const vt = overrideCfg?.vTo ?? validToCol;
    const ic = overrideCfg !== undefined ? overrideCfg.isCur : isCurrentCol;
    if (!tName || !bk || !vf || !vt) return;

    setRunningScd(true);
    setScdError(null);
    try {
      const rep = await runScd2IntegrityAudit(getDataEngine(), tName, {
        businessKeyColumns: [bk],
        validFromColumn: vf,
        validToColumn: vt,
        isCurrentColumn: ic || null,
        intervalConvention: convention,
        openEndMode,
      });
      setScdReport(rep);
    } catch (err) {
      setScdError(err instanceof Error ? err.message : 'Falha na auditoria SCD Tipo 2.');
    } finally {
      setRunningScd(false);
    }
  };

  const handleLoadDemoScenario = async () => {
    setCreatingDemo(true);
    setTempError(null);
    setScdError(null);
    try {
      const engine = getDataEngine();

      // 1) Série temporal com buraco de 3 dias (Jan 06..08), queda de volume em Jan 12,
      //    sentinela 1970-01-01 e data futura 2030-05-01 / 2099-12-31
      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_daily_revenue AS
        WITH normal_days AS (
          SELECT
            CAST(gs.d AS DATE) AS event_date,
            CASE WHEN (r.i % 2 = 0) THEN 'SP' ELSE 'RJ' END AS store_uf,
            (100.0 + r.i * 15.5)::DOUBLE AS revenue
          FROM generate_series(DATE '2026-01-01', DATE '2026-01-16', INTERVAL 1 DAY) AS gs(d)
          CROSS JOIN range(10) AS r(i)
          WHERE CAST(gs.d AS DATE) NOT IN (DATE '2026-01-06', DATE '2026-01-07', DATE '2026-01-08')
            AND NOT (CAST(gs.d AS DATE) = DATE '2026-01-12' AND r.i > 0)
            AND NOT (CAST(gs.d AS DATE) = DATE '2026-01-14' AND r.i % 2 = 1)
        )
        SELECT * FROM normal_days
        UNION ALL
        SELECT DATE '1970-01-01', 'SP', 50.0
        UNION ALL
        SELECT DATE '1970-01-01', 'RJ', 40.0
        UNION ALL
        SELECT DATE '2030-05-01', 'SP', 999.0
        UNION ALL
        SELECT DATE '2099-12-31', 'SP', 120.0;
      `);

      // 2) Dimensão SCD Tipo 2 com todas as 6 classes de falha (C001 limpo; C002..C005 quebrados)
      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_dim_customers_scd2 AS
        SELECT * FROM (VALUES
          ('C001', 'Ana Silva',   'Bronze', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-06-01 00:00:00', FALSE),
          ('C001', 'Ana Silva',   'Gold',   TIMESTAMP '2025-06-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
          ('C002', 'Bruno Costa', 'Silver', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-06-15 00:00:00', FALSE),
          ('C002', 'Bruno Costa', 'Gold',   TIMESTAMP '2025-06-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
          ('C003', 'Carla Dias',  'Basic',  TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-03-01 00:00:00', FALSE),
          ('C003', 'Carla Dias',  'Pro',    TIMESTAMP '2025-03-15 00:00:00', NULL::TIMESTAMP,                 TRUE),
          ('C004', 'Diego Lima',  'Basic',  TIMESTAMP '2025-05-10 00:00:00', TIMESTAMP '2025-05-01 00:00:00', TRUE),
          ('C005', 'Eva Souza',   'Pro',    TIMESTAMP '2025-02-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
          ('C005', 'Eva Souza',   'VIP',    TIMESTAMP '2025-02-01 00:00:00', NULL::TIMESTAMP,                 TRUE)
        ) AS t(customer_id, customer_name, tier, valid_from, valid_to, is_current);
      `);

      await refreshCatalog();

      setTempTable('demo_daily_revenue');
      setDateColumn('event_date');
      setGroupByCol('store_uf');
      setScdTable('demo_dim_customers_scd2');
      setBkColumn('customer_id');
      setValidFromCol('valid_from');
      setValidToCol('valid_to');
      setIsCurrentCol('is_current');

      await handleRunTemporal('demo_daily_revenue', 'event_date', 'store_uf');
      await handleRunScd2('demo_dim_customers_scd2', {
        bk: 'customer_id',
        vFrom: 'valid_from',
        vTo: 'valid_to',
        isCur: 'is_current',
      });
    } catch (err) {
      setTempError(err instanceof Error ? err.message : 'Erro ao criar cenário demo.');
    } finally {
      setCreatingDemo(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleExportReport = async (format: 'md' | 'json') => {
    if (!tempReport && !scdReport) return;
    const payload = {
      temporalReport: tempReport ?? undefined,
      scd2Report: scdReport ?? undefined,
      options: {
        redactRowSamples: redactSamples,
        title:
          activeMode === 'scd2' && scdReport
            ? `Relatório de Integridade SCD Tipo 2 — ${scdReport.tableName}`
            : tempReport
              ? `Relatório de Completude Temporal — ${tempReport.tableName}`
              : 'Relatório Temporal & SCD Tipo 2 — DataAudit',
      },
    };
    const content =
      format === 'md'
        ? exportAuditReportToMarkdown(payload)
        : exportAuditReportToJson(payload);

    await saveExportedTextFile({
      defaultFileName: `dataaudit-temporal-scd2.${format}`,
      content,
      mimeType: format === 'md' ? 'text/markdown' : 'application/json',
      filters: [
        format === 'md'
          ? { name: 'Markdown', extensions: ['md'] }
          : { name: 'JSON', extensions: ['json'] },
      ],
    });
  };

  const hasExportable = Boolean(tempReport || scdReport);

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Header Principal */}
      <div className="px-4 py-2.5 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <CalendarClock className="w-4 h-4 text-ink-secondary shrink-0" />
          <div className="inline-flex rounded-lg border border-border-subtle bg-inset p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveMode('temporal')}
              className={`px-3 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                activeMode === 'temporal'
                  ? 'bg-elevated text-ink-primary shadow-[var(--da-shadow-card)]'
                  : 'text-ink-muted hover:text-ink-primary'
              }`}
            >
              Completude Temporal
            </button>
            <button
              type="button"
              onClick={() => setActiveMode('scd2')}
              className={`px-3 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeMode === 'scd2'
                  ? 'bg-elevated text-ink-primary shadow-[var(--da-shadow-card)]'
                  : 'text-ink-muted hover:text-ink-primary'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Integridade SCD Tipo 2
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-border-subtle bg-elevated text-[11px] text-ink-secondary cursor-pointer select-none"
            title="Oculta chaves de negócio e exemplos brutos ao exportar Markdown/JSON (LGPD Safe)"
          >
            <input
              type="checkbox"
              checked={redactSamples}
              onChange={(e) => setRedactSamples(e.target.checked)}
              className="accent-ok"
            />
            <Lock className="w-3 h-3 text-ok" />
            <span>Metadata-Only</span>
          </label>

          <Button
            size="sm"
            variant="secondary"
            icon={<Sparkles className="w-3.5 h-3.5 text-ink-secondary" />}
            onClick={() => void handleLoadDemoScenario()}
            disabled={creatingDemo}
          >
            {creatingDemo ? 'Criando...' : 'Cenário Demo (Série + SCD2)'}
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            onClick={() => void handleExportReport('md')}
            disabled={!hasExportable}
          >
            Exportar MD
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            onClick={() => void handleExportReport('json')}
            disabled={!hasExportable}
          >
            JSON
          </Button>
        </div>
      </div>

      {/* Estado sem tabelas */}
      {tables.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
          <div className="w-11 h-11 rounded-xl bg-elevated border border-border-subtle flex items-center justify-center text-ink-secondary">
            <CalendarClock className="w-5 h-5" />
          </div>
          <h2 className="text-sm font-semibold text-ink-primary">
            Auditoria de Séries Temporais & Dimensões SCD Tipo 2
          </h2>
          <p className="text-xs text-ink-secondary max-w-md leading-relaxed">
            Detecte dias/horas faltantes, quedas de carga, datas futuras/sentinela (1970/2099) e
            quebras de histórico SCD Tipo 2 (<em>overlaps</em>, <em>gaps</em>, múltiplos vigentes)
            direto no DuckDB.
          </p>
          <div className="flex items-center gap-2 pt-1">
            <Button variant="secondary" onClick={() => setActiveView('sources')}>
              Ir para Fontes & Ingestão
            </Button>
            <Button
              variant="primary"
              icon={<Sparkles className="w-3.5 h-3.5" />}
              onClick={() => void handleLoadDemoScenario()}
              disabled={creatingDemo}
            >
              Carregar Cenário Demo
            </Button>
          </div>
        </div>
      ) : activeMode === 'temporal' ? (
        /* ==================== ABA 1: COMPLETUDE TEMPORAL ==================== */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-border-subtle bg-surface/60 flex flex-wrap items-end gap-3 shrink-0 text-xs">
            <label className="space-y-1 min-w-[175px]">
              <span className="text-[11px] text-ink-muted block">Tabela</span>
              <Select
                value={tempTable}
                onChange={(e) => setTempTable(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {tables.map((t) => (
                  <option key={t.tableName} value={t.tableName}>
                    {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[165px]">
              <span className="text-[11px] text-ink-muted block">Coluna de Data / Timestamp</span>
              <Select
                value={dateColumn}
                onChange={(e) => setDateColumn(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {(tempSchema?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} ({c.type})
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[125px]">
              <span className="text-[11px] text-ink-muted block">Granularidade</span>
              <Select
                value={granularity}
                onChange={(e) => setGranularity(e.target.value as TemporalGranularity | 'auto')}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="auto">Auto</option>
                <option value="hour">Hora</option>
                <option value="day">Dia</option>
                <option value="week">Semana</option>
                <option value="month">Mês</option>
              </Select>
            </label>

            <label className="space-y-1 min-w-[155px]">
              <span className="text-[11px] text-ink-muted block">Segmento / Grupo (opcional)</span>
              <Select
                value={groupByCol}
                onChange={(e) => setGroupByCol(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="">Tabela inteira</option>
                {(tempSchema?.columns ?? [])
                  .filter((c) => c.name !== dateColumn)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            </label>

            <Button
              variant="primary"
              icon={<Play className="w-3.5 h-3.5" />}
              onClick={() => void handleRunTemporal()}
              disabled={runningTemp || !tempTable || !dateColumn}
            >
              {runningTemp ? 'Auditando...' : 'Auditar Série Temporal'}
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-5 max-w-6xl w-full mx-auto space-y-5">
            {tempError && (
              <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs flex items-start gap-2">
                <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                <div className="font-mono text-danger whitespace-pre-wrap break-words">
                  {tempError}
                </div>
              </div>
            )}

            {!tempReport ? (
              <div className="py-16 text-center text-xs text-ink-muted">
                Selecione uma tabela e coluna de data acima e clique em{' '}
                <strong>Auditar Série Temporal</strong>.
              </div>
            ) : (
              <>
                {/* Status Banner */}
                <div className="p-3.5 rounded-xl border border-border-subtle bg-elevated flex flex-wrap items-center justify-between gap-2 text-xs studio-card">
                  <div className="flex items-center gap-2 font-semibold text-ink-primary">
                    {tempReport.overallStatus === 'pass' ? (
                      <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                    ) : tempReport.overallStatus === 'warn' ? (
                      <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                    ) : (
                      <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                    )}
                    <span>
                      Série {tempReport.overallStatus.toUpperCase()} — {tempReport.tableName}.
                      {tempReport.dateColumn}
                    </span>
                    <Badge tone="neutral">
                      Granularidade: {tempReport.granularity}
                      {tempReport.granularityAutoInferred ? ' (auto)' : ''}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono">
                    {tempReport.minValidDate && tempReport.maxValidDate && (
                      <Badge tone="neutral">
                        {tempReport.minValidDate.slice(0, 10)} →{' '}
                        {tempReport.maxValidDate.slice(0, 10)}
                      </Badge>
                    )}
                    <Badge tone="neutral">{tempReport.executionTimeMs.toFixed(0)} ms</Badge>
                    {tempReport.overallStatus !== 'pass' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Bot className="w-3 h-3" />}
                        onClick={() =>
                          openAiWithPrompt(
                            `Auditoria de completude temporal em "${tempReport.tableName}.${tempReport.dateColumn}" (status ${tempReport.overallStatus.toUpperCase()}, granularidade ${tempReport.granularity}): cobertura ${tempReport.coveragePct}%, ${tempReport.missingBucketCount} buraco(s), ${tempReport.volumeAnomalies.length} anomalia(s) de volume, ${tempReport.futureDateCount} data(s) futura(s) e ${tempReport.sentinelTotalCount} data(s) sentinela. Quais são as causas raiz mais prováveis no pipeline ETL e como mitigar com SQL/testes dbt?`,
                            { autoSend: true }
                          )
                        }
                      >
                        Perguntar à IA
                      </Button>
                    )}
                  </div>
                </div>

                {/* 6 KPIs alinhados */}
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums">
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Cobertura Temporal
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      {tempReport.coveragePct}%
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Buracos (Gaps)
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 ${
                        tempReport.missingBucketCount > 0 ? 'text-danger' : 'text-ok'
                      }`}
                    >
                      {tempReport.missingBucketCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Quedas / Picos
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 ${
                        tempReport.volumeAnomalies.length > 0 ? 'text-warn' : 'text-ink-primary'
                      }`}
                    >
                      {tempReport.volumeAnomalies.length}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Datas Futuras
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 ${
                        tempReport.futureDateCount > 0 ? 'text-danger' : 'text-ink-primary'
                      }`}
                    >
                      {tempReport.futureDateCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Datas Sentinela
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 ${
                        tempReport.sentinelTotalCount > 0 ? 'text-danger' : 'text-ink-primary'
                      }`}
                    >
                      {tempReport.sentinelTotalCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Freshness Lag
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      {tempReport.freshnessLagDays !== null
                        ? `${tempReport.freshnessLagDays}d`
                        : '—'}
                    </div>
                  </div>
                </div>

                {/* Faixa Visual de Atividade Temporal */}
                {tempReport.series.length > 0 && (
                  <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="font-semibold text-ink-primary">
                        Linha do Tempo de Volume ({tempReport.presentBucketCount}/
                        {tempReport.expectedBucketCount} períodos)
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-ink-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm bg-accent/80" /> Normal (mediana{' '}
                          {tempReport.medianBucketVolume})
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm bg-warn" /> Queda/Pico
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-sm bg-danger" /> Buraco (0 linhas)
                        </span>
                      </div>
                    </div>

                    <div className="h-28 px-2 pt-3 pb-1 rounded-lg bg-canvas border border-border-subtle flex items-end gap-[2px] overflow-x-auto">
                      {(() => {
                        const visible =
                          tempReport.series.length > 120
                            ? tempReport.series.slice(-120)
                            : tempReport.series;
                        const maxCnt = Math.max(...visible.map((p) => p.rowCount), 1);
                        return visible.map((pt) => {
                          const isGap = pt.status === 'gap';
                          const heightPct = isGap
                            ? 10
                            : Math.max(12, Math.round((pt.rowCount / maxCnt) * 100));
                          const barColor =
                            pt.status === 'gap'
                              ? 'bg-danger/85'
                              : pt.status === 'volume_drop' || pt.status === 'volume_spike'
                                ? 'bg-warn'
                                : 'bg-accent/80 hover:bg-accent';
                          return (
                            <div
                              key={pt.bucketLabel}
                              className="flex-1 min-w-[6px] h-full flex flex-col justify-end"
                              title={`${pt.bucketLabel}: ${pt.rowCount.toLocaleString('pt-BR')} linha(s) (${pt.status})`}
                            >
                              <div
                                className={`w-full rounded-t transition-colors ${barColor}`}
                                style={{ height: `${heightPct}%` }}
                              />
                            </div>
                          );
                        });
                      })()}
                    </div>

                    <div className="flex items-center justify-between font-mono text-[10px] text-ink-muted">
                      <span>{tempReport.series[0]?.bucketLabel}</span>
                      {tempReport.windowTruncated && (
                        <span>Janela limitada aos 3.000 períodos mais recentes</span>
                      )}
                      <span>{tempReport.series[tempReport.series.length - 1]?.bucketLabel}</span>
                    </div>
                  </div>
                )}

                {/* Detalhes em 2 colunas (items-start) */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                  {/* Esquerda: Lacunas + Quedas/Picos */}
                  <div className="space-y-4">
                    <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-primary">
                          Lacunas Temporais Detectadas ({tempReport.gaps.length})
                        </span>
                        <Badge tone={tempReport.gaps.length > 0 ? 'red' : 'green'}>
                          {tempReport.missingBucketCount} período(s) ausente(s)
                        </Badge>
                      </div>
                      {tempReport.gaps.length === 0 ? (
                        <div className="text-xs text-ink-muted">
                          Série contínua — nenhum buraco encontrado na faixa operacional.
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {tempReport.gaps.map((g, idx) => (
                            <div
                              key={idx}
                              className="px-3 py-2 rounded-lg bg-canvas border border-border-subtle flex items-center justify-between gap-2 text-xs font-mono"
                            >
                              <div>
                                <span className="text-ink-primary font-semibold">
                                  {g.startBucket === g.endBucket
                                    ? g.startBucket
                                    : `${g.startBucket} → ${g.endBucket}`}
                                </span>
                                <span className="text-ink-muted ml-2">
                                  ({g.missingBucketCount}{' '}
                                  {g.missingBucketCount === 1 ? 'período' : 'períodos'})
                                </span>
                              </div>
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Code2 className="w-3 h-3" />}
                                onClick={() => openInvestigationSql(g.investigationSql)}
                              >
                                SQL
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-primary">
                          Anomalias de Volume ({tempReport.volumeAnomalies.length})
                        </span>
                        <Badge tone={tempReport.volumeAnomalies.length > 0 ? 'amber' : 'green'}>
                          Mediana: {tempReport.medianBucketVolume}
                        </Badge>
                      </div>
                      {tempReport.volumeAnomalies.length === 0 ? (
                        <div className="text-xs text-ink-muted">
                          Nenhuma queda brusca ou pico anômalo de volume detectado.
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {tempReport.volumeAnomalies.map((anom) => (
                            <div
                              key={anom.bucketLabel}
                              className="px-3 py-2 rounded-lg bg-canvas border border-border-subtle flex items-center justify-between gap-2 text-xs font-mono"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Badge tone="amber">
                                  {anom.kind === 'volume_drop' ? 'QUEDA' : 'PICO'}
                                </Badge>
                                <span className="text-ink-primary font-semibold">
                                  {anom.bucketLabel}
                                </span>
                                <span className="text-ink-secondary">
                                  {anom.rowCount} linhas ({Math.round(anom.ratioToMedian * 100)}% da
                                  mediana)
                                </span>
                              </div>
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Code2 className="w-3 h-3" />}
                                onClick={() => openInvestigationSql(anom.investigationSql)}
                              >
                                SQL
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Direita: Datas Sentinela / Futuras + Cobertura por Grupo */}
                  <div className="space-y-4">
                    <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-primary">
                          Datas Sentinela, Futuras & Nulas
                        </span>
                        <div className="flex items-center gap-1.5">
                          {tempReport.futureDateSql && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Code2 className="w-3 h-3" />}
                              onClick={() => openInvestigationSql(tempReport.futureDateSql!)}
                            >
                              Futuras SQL
                            </Button>
                          )}
                          {tempReport.sentinelSql && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Code2 className="w-3 h-3" />}
                              onClick={() => openInvestigationSql(tempReport.sentinelSql!)}
                            >
                              Sentinela SQL
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                        <div className="p-2 rounded bg-canvas border border-border-subtle">
                          <div className="text-[10px] text-ink-muted">Nulas</div>
                          <div className="font-semibold text-ink-primary mt-0.5">
                            {tempReport.nullDateCount}
                          </div>
                        </div>
                        <div className="p-2 rounded bg-canvas border border-border-subtle">
                          <div className="text-[10px] text-ink-muted">Não-parseáveis</div>
                          <div className="font-semibold text-ink-primary mt-0.5">
                            {tempReport.unparseableDateCount}
                          </div>
                        </div>
                        <div className="p-2 rounded bg-canvas border border-border-subtle">
                          <div className="text-[10px] text-ink-muted">Futuras</div>
                          <div
                            className={`font-semibold mt-0.5 ${
                              tempReport.futureDateCount > 0 ? 'text-danger' : 'text-ink-primary'
                            }`}
                          >
                            {tempReport.futureDateCount}
                          </div>
                        </div>
                      </div>

                      {tempReport.sentinelDates.length > 0 ? (
                        <div className="space-y-1.5 pt-1">
                          {tempReport.sentinelDates.map((s) => (
                            <div
                              key={s.dateLabel}
                              className="px-2.5 py-1.5 rounded bg-canvas border border-border-subtle flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Badge tone="red">{s.dateLabel}</Badge>
                                <span className="text-ink-secondary truncate">{s.reason}</span>
                              </div>
                              <span className="font-mono text-ink-primary tabular-nums shrink-0">
                                {s.rowCount} linha(s)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-xs text-ink-muted">
                          Nenhuma data sentinela (1900, 1970, 2099, 9999) detectada.
                        </div>
                      )}
                    </div>

                    {tempReport.groupCoverages.length > 0 && (
                      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                        <div className="text-xs font-semibold text-ink-primary">
                          Cobertura por Grupo ({tempReport.groupByColumn})
                        </div>
                        <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                          <table className="w-full text-left border-collapse font-mono text-[11px] tabular-nums">
                            <thead>
                              <tr className="bg-elevated border-b border-border-subtle text-ink-secondary">
                                <th className="py-1.5 px-2.5">Grupo</th>
                                <th className="py-1.5 px-2.5 text-right">Linhas</th>
                                <th className="py-1.5 px-2.5 text-right">Presentes</th>
                                <th className="py-1.5 px-2.5 text-right">Faltantes</th>
                                <th className="py-1.5 px-2.5 text-right">Cobertura</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border-subtle/50">
                              {tempReport.groupCoverages.map((gc) => (
                                <tr key={gc.groupValue}>
                                  <td className="py-1.5 px-2.5 font-semibold text-ink-primary">
                                    {gc.groupValue}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right text-ink-secondary">
                                    {gc.rowCount.toLocaleString('pt-BR')}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right text-ink-primary">
                                    {gc.presentBuckets}/{gc.expectedBuckets}
                                  </td>
                                  <td
                                    className={`py-1.5 px-2.5 text-right ${
                                      gc.missingBuckets > 0 ? 'text-danger font-semibold' : 'text-ok'
                                    }`}
                                  >
                                    {gc.missingBuckets}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right text-ink-primary">
                                    {gc.coveragePct}%
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* ==================== ABA 2: INTEGRIDADE SCD TIPO 2 ==================== */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-border-subtle bg-surface/60 flex flex-wrap items-end gap-2.5 shrink-0 text-xs">
            <label className="space-y-1 min-w-[155px]">
              <span className="text-[11px] text-ink-muted block">Tabela SCD2</span>
              <Select
                value={scdTable}
                onChange={(e) => setScdTable(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {tables.map((t) => (
                  <option key={t.tableName} value={t.tableName}>
                    {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[130px]">
              <span className="text-[11px] text-ink-muted block">Chave de Negócio</span>
              <Select
                value={bkColumn}
                onChange={(e) => setBkColumn(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {(scdSchema?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[125px]">
              <span className="text-[11px] text-ink-muted block">valid_from</span>
              <Select
                value={validFromCol}
                onChange={(e) => setValidFromCol(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {(scdSchema?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[125px]">
              <span className="text-[11px] text-ink-muted block">valid_to</span>
              <Select
                value={validToCol}
                onChange={(e) => setValidToCol(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {(scdSchema?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[125px]">
              <span className="text-[11px] text-ink-muted block">is_current (opc.)</span>
              <Select
                value={isCurrentCol}
                onChange={(e) => setIsCurrentCol(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="">Sem flag</option>
                {(scdSchema?.columns ?? []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[120px]">
              <span className="text-[11px] text-ink-muted block">Convenção</span>
              <Select
                value={convention}
                onChange={(e) => setConvention(e.target.value as Scd2IntervalConvention)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="half_open">[from, to) dbt</option>
                <option value="closed_day">[from, to] dia</option>
              </Select>
            </label>

            <label className="space-y-1 min-w-[120px]">
              <span className="text-[11px] text-ink-muted block">Fim Aberto</span>
              <Select
                value={openEndMode}
                onChange={(e) => setOpenEndMode(e.target.value as Scd2OpenEndMode)}
                className="w-full h-8 px-2 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="both">NULL ou 9999</option>
                <option value="null_only">Apenas NULL</option>
                <option value="sentinel_only">Apenas 9999</option>
              </Select>
            </label>

            <Button
              variant="primary"
              icon={<Play className="w-3.5 h-3.5" />}
              onClick={() => void handleRunScd2()}
              disabled={runningScd || !scdTable || !bkColumn || !validFromCol || !validToCol}
            >
              {runningScd ? 'Auditando...' : 'Auditar SCD2'}
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-5 max-w-6xl w-full mx-auto space-y-5">
            {scdError && (
              <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs flex items-start gap-2">
                <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                <div className="font-mono text-danger whitespace-pre-wrap break-words">
                  {scdError}
                </div>
              </div>
            )}

            {!scdReport ? (
              <div className="py-16 text-center text-xs text-ink-muted">
                Configure as colunas de chave e vigência acima e clique em{' '}
                <strong>Auditar SCD2</strong>.
              </div>
            ) : (
              <>
                {/* Banner de Status */}
                <div className="p-3.5 rounded-xl border border-border-subtle bg-elevated flex flex-wrap items-center justify-between gap-2 text-xs studio-card">
                  <div className="flex items-center gap-2 font-semibold text-ink-primary">
                    {scdReport.overallStatus === 'pass' ? (
                      <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                    ) : scdReport.overallStatus === 'warn' ? (
                      <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                    ) : (
                      <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                    )}
                    <span>
                      Integridade SCD Tipo 2 {scdReport.overallStatus.toUpperCase()} —{' '}
                      {scdReport.tableName}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono">
                    <Badge tone="neutral">
                      {scdReport.totalRows.toLocaleString('pt-BR')} versões
                    </Badge>
                    <Badge tone="neutral">
                      {scdReport.distinctEntityCount.toLocaleString('pt-BR')} entidades
                    </Badge>
                    <Badge tone="neutral">
                      {scdReport.activeRecordCount.toLocaleString('pt-BR')} ativas
                    </Badge>
                    <Badge tone="neutral">{scdReport.executionTimeMs.toFixed(0)} ms</Badge>
                  </div>
                </div>

                {/* 6 Checagens Determinísticas */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {scdReport.checks.map((chk) => (
                    <div
                      key={chk.code}
                      className="rounded-xl border border-border-subtle bg-surface p-4 space-y-2.5 studio-card text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold text-ink-primary">
                          {chk.severity === 'pass' ? (
                            <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                          ) : chk.severity === 'warn' ? (
                            <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                          ) : (
                            <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                          )}
                          <span>{chk.title}</span>
                        </div>
                        <Badge
                          tone={
                            chk.severity === 'pass'
                              ? 'green'
                              : chk.severity === 'warn'
                                ? 'amber'
                                : 'red'
                          }
                        >
                          {chk.violationCount === 0
                            ? 'PASS'
                            : `${chk.violationCount} (${chk.affectedEntityCount} ch.)`}
                        </Badge>
                      </div>

                      <p className="text-ink-secondary leading-relaxed">{chk.detail}</p>

                      {chk.violationCount > 0 && (
                        <div className="pt-1 flex flex-wrap justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Bot className="w-3 h-3" />}
                            onClick={() =>
                              openAiWithPrompt(
                                `Na auditoria SCD Tipo 2 da tabela "${scdReport.tableName}" (chave: ${scdReport.config.businessKeyColumns.join(', ')}, vigência: ${scdReport.config.validFromColumn}..${scdReport.config.validToColumn}), a checagem "${chk.title}" (${chk.code}) falhou com ${chk.violationCount} violação(ões) em ${chk.affectedEntityCount} entidade(s): ${chk.detail}. Como corrigir essa inconsistência de histórico em SQL/dbt snapshot sem corromper o passado?`,
                                { autoSend: true }
                              )
                            }
                          >
                            Perguntar à IA
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Code2 className="w-3 h-3" />}
                            onClick={() => openInvestigationSql(chk.investigationSql)}
                          >
                            Investigar no SQL
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Mini-Timeline Visual das Entidades Quebradas */}
                {scdReport.brokenEntitySamples.length > 0 && (
                  <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-ink-primary">
                          Mini-Timeline de Entidades com Violação (
                          {scdReport.brokenEntitySamples.length})
                        </div>
                        <p className="text-xs text-ink-muted mt-0.5">
                          Histórico ordenado por vigência mostrando exatamente onde ocorrem
                          sobreposições, lacunas, inversões ou duplicidade de registro atual.
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {scdReport.brokenEntitySamples.map((ent) => (
                        <div
                          key={ent.businessKeyDisplay}
                          className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 font-mono text-xs">
                              <span className="font-semibold text-ink-primary">
                                {scdReport.config.businessKeyColumns.join(', ')} ={' '}
                                {ent.businessKeyDisplay}
                              </span>
                              <Badge tone="neutral">{ent.versionCount} versão(ões)</Badge>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              {ent.issues.map((code) => {
                                const meta = SCD2_ISSUE_SHORT[code];
                                return (
                                  <Badge key={code} tone={meta.tone}>
                                    {meta.label}
                                  </Badge>
                                );
                              })}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            {ent.versions.map((ver, vIdx) => (
                              <div
                                key={vIdx}
                                className="px-2.5 py-1.5 rounded-md bg-surface border border-border-subtle flex items-center gap-2"
                              >
                                <span className="text-ink-muted">v{vIdx + 1}</span>
                                <span className="text-ink-primary">
                                  {ver.validFrom ?? 'NULL'} →{' '}
                                  {ver.isOpenEnded ? 'ATUAL (NULL)' : (ver.validTo ?? 'NULL')}
                                </span>
                                {ver.isCurrentFlag !== null && (
                                  <span className="text-[10px] text-ink-muted">
                                    cur={ver.isCurrentFlag ? 'true' : 'false'}
                                  </span>
                                )}
                                {ver.issues.map((ic) => (
                                  <Badge key={ic} tone={SCD2_ISSUE_SHORT[ic].tone}>
                                    {SCD2_ISSUE_SHORT[ic].label}
                                  </Badge>
                                ))}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Testes Singulares dbt Core */}
                <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                    <FileCode2 className="w-4 h-4 text-ink-secondary" />
                    <span>Testes Singulares dbt Core para SCD Tipo 2</span>
                  </div>
                  <div className="space-y-2.5">
                    {scdReport.dbtSingularTests.map((t) => (
                      <div
                        key={t.fileName}
                        className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <code className="font-mono text-xs text-ink-primary font-medium">
                              {t.fileName}
                            </code>
                            <span className="text-xs text-ink-muted">— {t.title}</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={
                                copiedKey === t.fileName ? (
                                  <Check className="w-3 h-3 text-ok" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )
                              }
                              onClick={() => void handleCopy(t.fileName, t.sql)}
                            >
                              {copiedKey === t.fileName ? 'Copiado' : 'Copiar'}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Download className="w-3 h-3" />}
                              onClick={() =>
                                void saveExportedTextFile({
                                  defaultFileName: t.fileName.split('/').pop() ?? 'scd2_test.sql',
                                  content: t.sql,
                                  mimeType: 'text/plain',
                                  filters: [{ name: 'SQL', extensions: ['sql'] }],
                                })
                              }
                            >
                              Salvar .sql
                            </Button>
                          </div>
                        </div>
                        <pre className="p-2.5 rounded bg-inset border border-border-subtle font-mono text-[11px] text-ink-primary overflow-x-auto leading-relaxed">
                          {t.sql}
                        </pre>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
