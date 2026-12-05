import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Code2,
  Download,
  GitCompareArrows,
  Layers,
  Lock,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  analyzeSchemaDrift,
  isNumericDuckType,
  runBatchDiff,
  runLayerReconciliation,
} from '@/core/audit';
import { formatCellDisplay, getDataEngine } from '@/core/engine';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
  saveExportedTextFile,
} from '@/core/exporters';
import type {
  BatchDiffReport,
  LayerReconciliationReport,
  ReconciliationAgg,
  ReconciliationMetricSpec,
  SchemaDriftKind,
  SchemaDriftReport,
} from '@/core/types';
import { Badge, Button, Select, type BadgeTone } from '@/shared/ui';

type WorkspaceMode = 'diff' | 'reconciliation';
type DiffResultTab = 'drift' | 'rows';
type KeyDiffSampleTab = 'modified' | 'inserted' | 'removed';

const DRIFT_BADGE_MAP: Record<SchemaDriftKind, { label: string; tone: BadgeTone }> = {
  unchanged: { label: 'IGUAL', tone: 'green' },
  added: { label: 'ADICIONADA', tone: 'cyan' },
  removed: { label: 'REMOVIDA', tone: 'red' },
  type_widened: { label: 'WIDENED', tone: 'amber' },
  type_narrowed: { label: 'NARROWED', tone: 'red' },
  type_incompatible: { label: 'INCOMPATÍVEL', tone: 'red' },
};

function formatNum(val: number | null): string {
  if (val === null) return '—';
  return val.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
}

export function DiffReconciliationWorkspace() {
  const {
    tables,
    preferences,
    refreshCatalog,
    openInvestigationSql,
    setActiveView,
  } = useAuditStore();

  const [mode, setMode] = useState<WorkspaceMode>('diff');
  const [diffTab, setDiffTab] = useState<DiffResultTab>('drift');
  const [keySampleTab, setKeySampleTab] = useState<KeyDiffSampleTab>('modified');
  const [exceptSampleSide, setExceptSampleSide] = useState<'source' | 'target'>('source');
  const [redactSamples, setRedactSamples] = useState<boolean>(preferences.redactSamplesInExports);

  // Estado: Schema Drift & Batch Diff
  const [sourceTable, setSourceTable] = useState<string>('');
  const [targetTable, setTargetTable] = useState<string>('');
  const [keyColumn, setKeyColumn] = useState<string>('');
  const [normalizeDriftedTypes, setNormalizeDriftedTypes] = useState<boolean>(true);
  const [runningDiff, setRunningDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [driftReport, setDriftReport] = useState<SchemaDriftReport | null>(null);
  const [batchDiffReport, setBatchDiffReport] = useState<BatchDiffReport | null>(null);

  // Estado: Reconciliação de Camadas (Bronze -> Silver -> Gold)
  const [bronzeTable, setBronzeTable] = useState<string>('');
  const [silverTable, setSilverTable] = useState<string>('');
  const [goldTable, setGoldTable] = useState<string>('');
  const [reconKeyCol, setReconKeyCol] = useState<string>('');
  const [rowTolPct, setRowTolPct] = useState<number>(0);
  const [metrics, setMetrics] = useState<ReconciliationMetricSpec[]>([]);
  const [newMetricCol, setNewMetricCol] = useState<string>('');
  const [newMetricAgg, setNewMetricAgg] = useState<ReconciliationAgg>('sum');
  const [newMetricTolAbs, setNewMetricTolAbs] = useState<string>('0.01');
  const [runningRecon, setRunningRecon] = useState(false);
  const [reconError, setReconError] = useState<string | null>(null);
  const [reconReport, setReconReport] = useState<LayerReconciliationReport | null>(null);

  const [creatingDemo, setCreatingDemo] = useState(false);

  // Inicializa seletores quando chegam tabelas na sessão
  useEffect(() => {
    if (tables.length === 0) return;
    const names = new Set(tables.map((t) => t.tableName));
    if (!sourceTable || !names.has(sourceTable)) {
      setSourceTable(tables[0].tableName);
    }
    if (!targetTable || !names.has(targetTable)) {
      setTargetTable(tables[1]?.tableName ?? tables[0].tableName);
    }
    if (!bronzeTable || !names.has(bronzeTable)) {
      setBronzeTable(tables[0].tableName);
    }
    if (!silverTable || !names.has(silverTable)) {
      setSilverTable(tables[1]?.tableName ?? tables[0].tableName);
    }
  }, [tables, sourceTable, targetTable, bronzeTable, silverTable]);

  // Colunas compartilhadas entre A e B para seletor de chave
  const sharedDiffColumns = useMemo(() => {
    const src = tables.find((t) => t.tableName === sourceTable);
    const dst = tables.find((t) => t.tableName === targetTable);
    if (!src || !dst) return [];
    const dstSet = new Set(dst.columns.map((c) => c.name));
    return src.columns.filter((c) => dstSet.has(c.name)).map((c) => c.name);
  }, [tables, sourceTable, targetTable]);

  // Sugere chave primária automática se vazia ou inválida
  useEffect(() => {
    if (sharedDiffColumns.length === 0) {
      setKeyColumn('');
      return;
    }
    if (!keyColumn || !sharedDiffColumns.includes(keyColumn)) {
      const candidate =
        sharedDiffColumns.find((c) => /(^id$|_id$|^codigo|^code$)/i.test(c)) ?? '';
      setKeyColumn(candidate);
    }
  }, [sharedDiffColumns, keyColumn]);

  // Colunas disponíveis na reconciliação (interseção Bronze ∩ Silver)
  const reconCandidateColumns = useMemo(() => {
    const b = tables.find((t) => t.tableName === bronzeTable);
    const s = tables.find((t) => t.tableName === silverTable);
    if (!b) return [];
    if (!s) return b.columns;
    const sSet = new Set(s.columns.map((c) => c.name));
    return b.columns.filter((c) => sSet.has(c.name));
  }, [tables, bronzeTable, silverTable]);

  useEffect(() => {
    if (reconCandidateColumns.length === 0) return;
    if (!reconKeyCol || !reconCandidateColumns.some((c) => c.name === reconKeyCol)) {
      const keyGuess = reconCandidateColumns.find((c) => /(^id$|_id$)/i.test(c.name))?.name ?? '';
      setReconKeyCol(keyGuess);
    }
    const numericCols = reconCandidateColumns.filter((c) => isNumericDuckType(c.type));
    if (!newMetricCol || !reconCandidateColumns.some((c) => c.name === newMetricCol)) {
      setNewMetricCol(numericCols[0]?.name ?? reconCandidateColumns[0]?.name ?? '');
    }
    if (metrics.length === 0 && numericCols.length > 0) {
      const preferred =
        numericCols.find((c) => /(amount|total|revenue|valor|net|price|qty)/i.test(c.name)) ??
        numericCols[0];
      setMetrics([
        {
          id: `m_${preferred.name}_sum`,
          columnName: preferred.name,
          aggregation: 'sum',
          toleranceAbs: 0.01,
          tolerancePct: 0,
        },
      ]);
    }
  }, [reconCandidateColumns, reconKeyCol, newMetricCol, metrics.length]);

  const handleRunDiff = async (
    overrideSource?: string,
    overrideTarget?: string,
    overrideKey?: string
  ) => {
    const src = overrideSource ?? sourceTable;
    const dst = overrideTarget ?? targetTable;
    const pk = overrideKey !== undefined ? overrideKey : keyColumn;
    if (!src || !dst) return;

    setRunningDiff(true);
    setDiffError(null);
    try {
      const engine = getDataEngine();
      const drift = await analyzeSchemaDrift(engine, src, dst);
      const diff = await runBatchDiff(engine, src, dst, {
        keyColumns: pk ? [pk] : [],
        normalizeDriftedTypes,
        existingDriftReport: drift,
      });
      setDriftReport(drift);
      setBatchDiffReport(diff);
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : 'Falha ao executar comparação de lotes.');
    } finally {
      setRunningDiff(false);
    }
  };

  const handleRunReconciliation = async (
    overrideStages?: Array<{ stageName: string; tableName: string }>,
    overrideKey?: string,
    overrideMetrics?: ReconciliationMetricSpec[]
  ) => {
    const stagesToUse =
      overrideStages ??
      [
        { stageName: 'Bronze', tableName: bronzeTable },
        { stageName: 'Silver', tableName: silverTable },
        ...(goldTable ? [{ stageName: 'Gold', tableName: goldTable }] : []),
      ].filter((s) => s.tableName.trim().length > 0);

    if (stagesToUse.length < 2) return;

    setRunningRecon(true);
    setReconError(null);
    try {
      const engine = getDataEngine();
      const rep = await runLayerReconciliation(engine, stagesToUse, {
        keyColumn: overrideKey !== undefined ? overrideKey : reconKeyCol || null,
        metrics: overrideMetrics ?? metrics,
        rowCountTolerancePct: rowTolPct,
      });
      setReconReport(rep);
    } catch (err) {
      setReconError(err instanceof Error ? err.message : 'Falha ao reconciliar camadas.');
    } finally {
      setRunningRecon(false);
    }
  };

  const handleLoadDemoScenario = async () => {
    setCreatingDemo(true);
    setDiffError(null);
    setReconError(null);
    try {
      const engine = getDataEngine();
      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_batch_jan AS
        SELECT
          order_id::INTEGER AS order_id,
          customer_id::INTEGER AS customer_id,
          status::VARCHAR AS status,
          amount::DECIMAL(10,2) AS amount,
          legacy_channel::VARCHAR AS legacy_channel,
          updated_at::TIMESTAMP AS updated_at
        FROM (VALUES
          (101, 501, 'PAID',      250.00, 'WEB', TIMESTAMP '2026-01-10 10:00:00'),
          (102, 502, 'PENDING',   180.50, 'APP', TIMESTAMP '2026-01-11 11:30:00'),
          (103, 503, 'PAID',      420.00, 'WEB', TIMESTAMP '2026-01-12 09:15:00'),
          (104, 504, 'CANCELLED',  95.00, 'POS', TIMESTAMP '2026-01-13 16:45:00'),
          (105, 505, 'PAID',      310.00, 'APP', TIMESTAMP '2026-01-14 14:20:00')
        ) AS t(order_id, customer_id, status, amount, legacy_channel, updated_at);
      `);

      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_batch_fev AS
        SELECT
          order_id::BIGINT AS order_id,
          customer_id::VARCHAR AS customer_id,
          status::VARCHAR AS status,
          amount::DECIMAL(8,1) AS amount,
          updated_at::DATE AS updated_at,
          discount_pct::DOUBLE AS discount_pct
        FROM (VALUES
          (101, '501', 'PAID',    250.0, DATE '2026-01-10', 0.0),
          (102, '502', 'PAID',    195.0, DATE '2026-01-11', 5.0),
          (103, '503', 'REFUND',  420.0, DATE '2026-01-12', 0.0),
          (105, '505', 'PAID',    310.0, DATE '2026-01-14', 10.0),
          (106, '506', 'PAID',    540.0, DATE '2026-02-01', 0.0)
        ) AS t(order_id, customer_id, status, amount, updated_at, discount_pct);
      `);

      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_recon_bronze AS
        SELECT * FROM (VALUES
          (1, 200.00, 2),
          (2, 150.00, 1),
          (3, 300.00, 3),
          (4, 170.00, 2),
          (5, 180.00, 1)
        ) AS t(order_id, net_amount, qty);
      `);

      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_recon_silver AS
        SELECT * FROM (VALUES
          (1, 200.00, 2),
          (2, 150.00, 1),
          (3, 300.00, 3),
          (4, 170.00, 2),
          (5, 180.00, 1)
        ) AS t(order_id, net_amount, qty);
      `);

      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_recon_gold AS
        SELECT * FROM (VALUES
          (1, 200.00, 2),
          (2, 150.00, 1),
          (3, 300.00, 3),
          (4, 170.00, 2)
        ) AS t(order_id, net_amount, qty);
      `);

      await refreshCatalog();

      setSourceTable('demo_batch_jan');
      setTargetTable('demo_batch_fev');
      setKeyColumn('order_id');
      setBronzeTable('demo_recon_bronze');
      setSilverTable('demo_recon_silver');
      setGoldTable('demo_recon_gold');
      setReconKeyCol('order_id');

      const demoMetrics: ReconciliationMetricSpec[] = [
        {
          id: 'demo_net_sum',
          columnName: 'net_amount',
          aggregation: 'sum',
          label: 'SUM(net_amount)',
          toleranceAbs: 0.01,
          tolerancePct: 0,
        },
        {
          id: 'demo_qty_sum',
          columnName: 'qty',
          aggregation: 'sum',
          label: 'SUM(qty)',
          toleranceAbs: 0,
          tolerancePct: 0,
        },
      ];
      setMetrics(demoMetrics);

      await handleRunDiff('demo_batch_jan', 'demo_batch_fev', 'order_id');
      await handleRunReconciliation(
        [
          { stageName: 'Bronze', tableName: 'demo_recon_bronze' },
          { stageName: 'Silver', tableName: 'demo_recon_silver' },
          { stageName: 'Gold', tableName: 'demo_recon_gold' },
        ],
        'order_id',
        demoMetrics
      );
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : 'Erro ao criar cenário demo.');
    } finally {
      setCreatingDemo(false);
    }
  };

  const handleAddMetric = () => {
    if (!newMetricCol) return;
    const tolAbs = Number(newMetricTolAbs);
    const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setMetrics((prev) => [
      ...prev,
      {
        id,
        columnName: newMetricCol,
        aggregation: newMetricAgg,
        toleranceAbs: Number.isFinite(tolAbs) && tolAbs >= 0 ? tolAbs : 0.01,
        tolerancePct: 0,
      },
    ]);
  };

  const handleExportReport = async (format: 'md' | 'json') => {
    if (!driftReport && !batchDiffReport && !reconReport) return;
    const payload = {
      schemaDrift: driftReport ?? undefined,
      batchDiff: batchDiffReport ?? undefined,
      reconciliation: reconReport ?? undefined,
      options: {
        redactRowSamples: redactSamples,
        title:
          mode === 'reconciliation'
            ? 'Relatório de Reconciliação de Camadas — DataAudit'
            : `Relatório de Schema Drift & Batch Diff (${sourceTable} → ${targetTable})`,
      },
    };
    const content =
      format === 'md'
        ? exportAuditReportToMarkdown(payload)
        : exportAuditReportToJson(payload);

    await saveExportedTextFile({
      defaultFileName: `dataaudit-diff-reconciliation.${format}`,
      content,
      mimeType: format === 'md' ? 'text/markdown' : 'application/json',
      filters: [
        format === 'md'
          ? { name: 'Markdown', extensions: ['md'] }
          : { name: 'JSON', extensions: ['json'] },
      ],
    });
  };

  const hasExportableData = Boolean(driftReport || batchDiffReport || reconReport);

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Header Principal */}
      <div className="px-4 py-2.5 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompareArrows className="w-4 h-4 text-ink-secondary shrink-0" />
          <div className="inline-flex rounded-lg border border-border-subtle bg-inset p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('diff')}
              className={`px-3 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                mode === 'diff'
                  ? 'bg-elevated text-ink-primary shadow-[var(--da-shadow-card)]'
                  : 'text-ink-muted hover:text-ink-primary'
              }`}
            >
              Schema Drift & Batch Diff
            </button>
            <button
              type="button"
              onClick={() => setMode('reconciliation')}
              className={`px-3 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                mode === 'reconciliation'
                  ? 'bg-elevated text-ink-primary shadow-[var(--da-shadow-card)]'
                  : 'text-ink-muted hover:text-ink-primary'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Reconciliação de Camadas
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-border-subtle bg-elevated text-[11px] text-ink-secondary cursor-pointer select-none"
            title="Oculta amostras de linhas brutas ao exportar Markdown/JSON (LGPD Safe)"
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
            {creatingDemo ? 'Criando...' : 'Cenário Demo (Lotes + Camadas)'}
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            onClick={() => void handleExportReport('md')}
            disabled={!hasExportableData}
          >
            Exportar MD
          </Button>

          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            onClick={() => void handleExportReport('json')}
            disabled={!hasExportableData}
          >
            JSON
          </Button>
        </div>
      </div>

      {/* Estado sem tabelas */}
      {tables.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
          <div className="w-11 h-11 rounded-xl bg-elevated border border-border-subtle flex items-center justify-center text-ink-secondary">
            <GitCompareArrows className="w-5 h-5" />
          </div>
          <h2 className="text-sm font-semibold text-ink-primary">
            Compare Lotes, Detecte Schema Drift e Reconcilie Camadas
          </h2>
          <p className="text-xs text-ink-secondary max-w-md leading-relaxed">
            Importe ao menos 2 tabelas (ex.: lote anterior vs. lote novo, ou Bronze / Silver / Gold)
            ou clique em <strong>Cenário Demo (Lotes + Camadas)</strong> acima para testar agora.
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
      ) : mode === 'diff' ? (
        /* ==================== MODO 1: SCHEMA DRIFT & BATCH DIFF ==================== */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Barra de configuração de comparação */}
          <div className="px-4 py-3 border-b border-border-subtle bg-surface/60 flex flex-wrap items-end gap-3 shrink-0 text-xs">
            <label className="space-y-1 min-w-[170px]">
              <span className="text-[11px] text-ink-muted block">Tabela Origem (A / Lote Antigo)</span>
              <Select
                value={sourceTable}
                onChange={(e) => setSourceTable(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {tables.map((t) => (
                  <option key={t.tableName} value={t.tableName}>
                    {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                  </option>
                ))}
              </Select>
            </label>

            <Button
              size="sm"
              variant="secondary"
              className="h-8 mb-[1px]"
              icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
              onClick={() => {
                setSourceTable(targetTable);
                setTargetTable(sourceTable);
              }}
              title="Inverter Origem (A) e Destino (B)"
            />

            <label className="space-y-1 min-w-[170px]">
              <span className="text-[11px] text-ink-muted block">Tabela Destino (B / Lote Novo)</span>
              <Select
                value={targetTable}
                onChange={(e) => setTargetTable(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                {tables.map((t) => (
                  <option key={t.tableName} value={t.tableName}>
                    {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-[155px]">
              <span className="text-[11px] text-ink-muted block">Chave Primária (opcional)</span>
              <Select
                value={keyColumn}
                onChange={(e) => setKeyColumn(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
              >
                <option value="">Apenas EXCEPT ALL</option>
                {sharedDiffColumns.map((col) => (
                  <option key={col} value={col}>
                    {col}
                  </option>
                ))}
              </Select>
            </label>

            <label className="inline-flex items-center gap-1.5 h-8 text-xs text-ink-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={normalizeDriftedTypes}
                onChange={(e) => setNormalizeDriftedTypes(e.target.checked)}
                className="accent-info"
              />
              <span>Normalizar tipos (CAST)</span>
            </label>

            <Button
              variant="primary"
              icon={<Play className="w-3.5 h-3.5" />}
              onClick={() => void handleRunDiff()}
              disabled={runningDiff || !sourceTable || !targetTable}
            >
              {runningDiff ? 'Comparando...' : 'Comparar Lotes'}
            </Button>
          </div>

          {/* Sub-abas de Resultado */}
          {driftReport && batchDiffReport && (
            <div className="px-4 py-1.5 border-b border-border-subtle bg-surface/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDiffTab('drift')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer border transition-colors ${
                    diffTab === 'drift'
                      ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                      : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
                  }`}
                >
                  <span>Schema Drift</span>
                  <span className="px-1.5 py-0.5 rounded bg-canvas border border-border-subtle text-[10px] font-mono text-ink-secondary tabular-nums leading-none">
                    {driftReport.columns.filter((c) => c.kind !== 'unchanged' || c.reordered).length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDiffTab('rows')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer border transition-colors ${
                    diffTab === 'rows'
                      ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                      : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
                  }`}
                >
                  <span>Diff de Linhas (EXCEPT ALL / Chave)</span>
                  <span className="px-1.5 py-0.5 rounded bg-canvas border border-border-subtle text-[10px] font-mono text-ink-secondary tabular-nums leading-none">
                    {batchDiffReport.onlyInSourceCount + batchDiffReport.onlyInTargetCount}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 font-mono">
                <Badge
                  tone={
                    driftReport.isBreaking
                      ? 'red'
                      : driftReport.hasAnyDrift
                        ? 'amber'
                        : 'green'
                  }
                >
                  {driftReport.isBreaking
                    ? 'BREAKING DRIFT'
                    : driftReport.hasAnyDrift
                      ? 'DRIFT NÃO-BREAKING'
                      : 'SCHEMA IDÊNTICO'}
                </Badge>
                <Badge tone={batchDiffReport.isIdentical ? 'green' : 'amber'}>
                  {batchDiffReport.isIdentical
                    ? 'DADOS IDÊNTICOS'
                    : `${batchDiffReport.onlyInSourceCount}↓ / ${batchDiffReport.onlyInTargetCount}↑ EXCEPT ALL`}
                </Badge>
                <Badge tone="neutral">
                  {(driftReport.executionTimeMs + batchDiffReport.executionTimeMs).toFixed(0)} ms
                </Badge>
              </div>
            </div>
          )}

          {/* Conteúdo rolável do Diff */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5 max-w-6xl w-full mx-auto space-y-5">
            {diffError && (
              <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs flex items-start gap-2">
                <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                <div className="font-mono text-danger whitespace-pre-wrap break-words">
                  {diffError}
                </div>
              </div>
            )}

            {!driftReport || !batchDiffReport ? (
              <div className="py-16 text-center space-y-2 text-xs text-ink-muted">
                <p>
                  Escolha as tabelas <strong>Origem (A)</strong> e <strong>Destino (B)</strong>{' '}
                  acima e clique em <strong>Comparar Lotes</strong>.
                </p>
              </div>
            ) : diffTab === 'drift' ? (
              /* ---- SUB-ABA SCHEMA DRIFT ---- */
              <div className="space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 font-mono tabular-nums">
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Colunas (A → B)
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      {driftReport.sourceColumnCount} → {driftReport.targetColumnCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Mudanças Breaking
                    </div>
                    <div
                      className={`text-base font-semibold mt-1 ${
                        driftReport.isBreaking ? 'text-danger' : 'text-ok'
                      }`}
                    >
                      {driftReport.counts.removed +
                        driftReport.counts.typeNarrowed +
                        driftReport.counts.typeIncompatible}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Adicionadas / Remov.
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      +{driftReport.counts.added} / -{driftReport.counts.removed}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Tipo Alterado
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      {driftReport.counts.typeWidened +
                        driftReport.counts.typeNarrowed +
                        driftReport.counts.typeIncompatible}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-surface border border-border-subtle flex flex-col justify-between studio-card">
                    <div className="text-[10px] text-ink-muted whitespace-nowrap truncate">
                      Reordenadas
                    </div>
                    <div className="text-base font-semibold text-ink-primary mt-1">
                      {driftReport.counts.reordered}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-border-subtle bg-surface overflow-hidden studio-card">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border-subtle bg-elevated font-mono text-[11px] text-ink-secondary">
                        <th className="py-2 px-3">Coluna</th>
                        <th className="py-2 px-3">Classificação</th>
                        <th className="py-2 px-3">Tipo Origem (A)</th>
                        <th className="py-2 px-3">Tipo Destino (B)</th>
                        <th className="py-2 px-3">Posição</th>
                        <th className="py-2 px-3">Diagnóstico</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle/60">
                      {driftReport.columns.map((col) => {
                        const meta = DRIFT_BADGE_MAP[col.kind];
                        return (
                          <tr key={col.columnName} className="hover:bg-elevated/40">
                            <td className="py-2.5 px-3 font-mono font-semibold text-ink-primary">
                              {col.columnName}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-1.5">
                                <Badge tone={meta.tone}>{meta.label}</Badge>
                                {col.isBreaking && <Badge tone="red">BREAKING</Badge>}
                                {col.reordered && col.kind === 'unchanged' && (
                                  <Badge tone="neutral">ORDEM</Badge>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-ink-secondary">
                              {col.sourceType ?? '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-ink-primary">
                              {col.targetType ?? '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-ink-muted tabular-nums">
                              {col.sourceOrdinal ? `#${col.sourceOrdinal}` : '—'} →{' '}
                              {col.targetOrdinal ? `#${col.targetOrdinal}` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-ink-secondary">{col.detail}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              /* ---- SUB-ABA DIFF DE LINHAS (EXCEPT ALL + CHAVE) ---- */
              <div className="space-y-5">
                {/* Bloco 1: Key-Based Diff (quando PK informada) */}
                {batchDiffReport.keyDiff && (
                  <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-ink-primary">
                          Diff Orientado por Chave
                        </span>
                        <Badge tone="neutral">
                          PK: {batchDiffReport.keyDiff.keyColumns.join(', ')}
                        </Badge>
                        {batchDiffReport.typesNormalized && (
                          <Badge tone="neutral">Tipos normalizados (CAST)</Badge>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Code2 className="w-3 h-3" />}
                        onClick={() => openInvestigationSql(batchDiffReport.keyDiff!.investigationSql)}
                      >
                        Abrir Diff no SQL
                      </Button>
                    </div>

                    {(batchDiffReport.keyDiff.sourceHasDuplicateKeys ||
                      batchDiffReport.keyDiff.targetHasDuplicateKeys) && (
                      <div className="p-2.5 rounded-lg bg-elevated border border-border-subtle text-xs text-ink-primary flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                        <span>
                          Chave não-única detectada (duplicatas: Origem=
                          {batchDiffReport.keyDiff.sourceDuplicateKeyGroups}, Destino=
                          {batchDiffReport.keyDiff.targetDuplicateKeyGroups}). A comparação por
                          chave usou a 1ª ocorrência de cada grupo; confira o bloco{' '}
                          <code className="font-mono px-1 py-0.5 rounded bg-canvas">
                            EXCEPT ALL
                          </code>{' '}
                          abaixo para divergências exatas de multiplicidade.
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono tabular-nums">
                      <div className="p-3 rounded-lg bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Inseridas (só em B)</div>
                        <div className="text-base font-semibold text-ok mt-0.5">
                          +{batchDiffReport.keyDiff.insertedCount.toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Removidas (só em A)</div>
                        <div className="text-base font-semibold text-danger mt-0.5">
                          -{batchDiffReport.keyDiff.removedCount.toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Modificadas (A ≠ B)</div>
                        <div className="text-base font-semibold text-warn mt-0.5">
                          ~{batchDiffReport.keyDiff.modifiedCount.toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Inalteradas</div>
                        <div className="text-base font-semibold text-ink-primary mt-0.5">
                          {batchDiffReport.keyDiff.unchangedCount.toLocaleString('pt-BR')}
                        </div>
                      </div>
                    </div>

                    {/* Ranking de colunas que mudaram */}
                    {batchDiffReport.keyDiff.columnChangeStats.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
                          Colunas Alteradas nas Chaves Correspondentes
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {batchDiffReport.keyDiff.columnChangeStats.map((stat) => (
                            <div
                              key={stat.columnName}
                              className="p-2.5 rounded-lg bg-canvas border border-border-subtle space-y-1.5 font-mono text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-ink-primary truncate">
                                  {stat.columnName}
                                </span>
                                <span className="text-[11px] text-ink-secondary tabular-nums shrink-0">
                                  {stat.changedRowCount} ({(stat.changedRatio * 100).toFixed(0)}%)
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded bg-elevated overflow-hidden">
                                <div
                                  className="h-full bg-accent/80 rounded"
                                  style={{
                                    width: `${Math.max(4, Math.min(100, Math.round(stat.changedRatio * 100)))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Amostras: Modificadas / Inseridas / Removidas */}
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1 border-b border-border-subtle pb-2">
                        {(
                          [
                            ['modified', `Modificadas (${batchDiffReport.keyDiff.modifiedCount})`],
                            ['inserted', `Inseridas (${batchDiffReport.keyDiff.insertedCount})`],
                            ['removed', `Removidas (${batchDiffReport.keyDiff.removedCount})`],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setKeySampleTab(id)}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer border transition-colors ${
                              keySampleTab === id
                                ? 'bg-elevated text-ink-primary border-border-subtle'
                                : 'border-transparent text-ink-muted hover:text-ink-primary'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {keySampleTab === 'modified' ? (
                        batchDiffReport.keyDiff.modifiedSamples.length === 0 ? (
                          <div className="text-xs text-ink-muted py-4 text-center">
                            Nenhum registro modificado para a chave selecionada.
                          </div>
                        ) : (
                          <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                            <table className="w-full text-left border-collapse font-mono text-xs">
                              <thead>
                                <tr className="bg-elevated border-b border-border-subtle text-[11px] text-ink-secondary">
                                  <th className="py-2 px-3">Chave</th>
                                  <th className="py-2 px-3">Alterações (Antes → Depois)</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border-subtle/60">
                                {batchDiffReport.keyDiff.modifiedSamples.map((mod, idx) => (
                                  <tr key={idx} className="hover:bg-elevated/40">
                                    <td className="py-2 px-3 font-semibold text-ink-primary whitespace-nowrap">
                                      {Object.entries(mod.keyValues)
                                        .map(([k, v]) => `${k}=${formatCellDisplay(v)}`)
                                        .join(', ')}
                                    </td>
                                    <td className="py-2 px-3">
                                      <div className="flex flex-wrap gap-1.5">
                                        {mod.changes.map((chg) => (
                                          <span
                                            key={chg.columnName}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-elevated border border-border-subtle text-[11px]"
                                          >
                                            <span className="text-ink-muted">{chg.columnName}:</span>
                                            <span className="text-danger line-through">
                                              {formatCellDisplay(chg.before)}
                                            </span>
                                            <span className="text-ink-muted">→</span>
                                            <span className="text-ok font-semibold">
                                              {formatCellDisplay(chg.after)}
                                            </span>
                                          </span>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )
                      ) : (
                        <SampleRowsMiniTable
                          rows={
                            keySampleTab === 'inserted'
                              ? batchDiffReport.keyDiff.insertedSamples
                              : batchDiffReport.keyDiff.removedSamples
                          }
                          emptyLabel={
                            keySampleTab === 'inserted'
                              ? 'Nenhum registro inserido.'
                              : 'Nenhum registro removido.'
                          }
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* Bloco 2: Multiset EXCEPT ALL */}
                <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-ink-primary">
                        Diff Exato Multiset (
                        <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-elevated">
                          EXCEPT ALL
                        </code>
                        )
                      </div>
                      <p className="text-xs text-ink-muted mt-0.5">
                        Compara {batchDiffReport.comparedColumns.length} coluna(s) compartilhada(s)
                        preservando multiplicidade exata de linhas duplicadas.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Code2 className="w-3 h-3" />}
                      onClick={() => openInvestigationSql(batchDiffReport.exceptAllSql)}
                    >
                      Abrir EXCEPT ALL no SQL
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExceptSampleSide('source')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono cursor-pointer border transition-colors ${
                        exceptSampleSide === 'source'
                          ? 'bg-elevated text-ink-primary border-border-subtle font-medium'
                          : 'border-transparent text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      A EXCEPT ALL B ({batchDiffReport.onlyInSourceCount.toLocaleString('pt-BR')})
                    </button>
                    <button
                      type="button"
                      onClick={() => setExceptSampleSide('target')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono cursor-pointer border transition-colors ${
                        exceptSampleSide === 'target'
                          ? 'bg-elevated text-ink-primary border-border-subtle font-medium'
                          : 'border-transparent text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      B EXCEPT ALL A ({batchDiffReport.onlyInTargetCount.toLocaleString('pt-BR')})
                    </button>
                  </div>

                  <SampleRowsMiniTable
                    rows={
                      exceptSampleSide === 'source'
                        ? batchDiffReport.onlyInSourceSamples
                        : batchDiffReport.onlyInTargetSamples
                    }
                    emptyLabel="Nenhuma divergência nesta direção (0 linhas)."
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ==================== MODO 2: RECONCILIAÇÃO BRONZE -> SILVER -> GOLD ==================== */
        <div className="flex-1 min-h-0 overflow-y-auto p-5 max-w-6xl w-full mx-auto space-y-5">
          {/* Card Configurador da Cadeia */}
          <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
              <div>
                <div className="text-sm font-semibold text-ink-primary">
                  Reconciliação de Camadas (Bronze → Silver → Gold)
                </div>
                <p className="text-xs text-ink-muted mt-0.5">
                  Valide preservação de volume, chaves distintas e somatórios financeiros entre 2 ou
                  3 estágios do pipeline.
                </p>
              </div>
              <Button
                variant="primary"
                icon={<Play className="w-3.5 h-3.5" />}
                onClick={() => void handleRunReconciliation()}
                disabled={runningRecon || !bronzeTable || !silverTable}
              >
                {runningRecon ? 'Reconciliando...' : 'Executar Reconciliação'}
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-ink-muted block">Estágio 1 — Bronze</span>
                <Select
                  value={bronzeTable}
                  onChange={(e) => setBronzeTable(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  {tables.map((t) => (
                    <option key={t.tableName} value={t.tableName}>
                      {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                    </option>
                  ))}
                </Select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-ink-muted block">Estágio 2 — Silver</span>
                <Select
                  value={silverTable}
                  onChange={(e) => setSilverTable(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  {tables.map((t) => (
                    <option key={t.tableName} value={t.tableName}>
                      {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                    </option>
                  ))}
                </Select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-ink-muted block">
                  Estágio 3 — Gold (opcional)
                </span>
                <Select
                  value={goldTable}
                  onChange={(e) => setGoldTable(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  <option value="">— Apenas 2 estágios —</option>
                  {tables.map((t) => (
                    <option key={t.tableName} value={t.tableName}>
                      {t.tableName} ({t.rowCount.toLocaleString('pt-BR')})
                    </option>
                  ))}
                </Select>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <label className="space-y-1">
                <span className="text-[11px] text-ink-muted block">
                  Coluna Chave (para COUNT DISTINCT e SQL de faltantes)
                </span>
                <Select
                  value={reconKeyCol}
                  onChange={(e) => setReconKeyCol(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  <option value="">Sem chave</option>
                  {reconCandidateColumns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </Select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-ink-muted block">
                  Tolerância de Volume entre Estágios (%)
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={rowTolPct}
                  onChange={(e) => setRowTolPct(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                />
              </label>
            </div>

            {/* Construtor de Métricas de Controle */}
            <div className="pt-2 border-t border-border-subtle space-y-2.5">
              <div className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
                Métricas de Controle ({metrics.length})
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={newMetricCol}
                  onChange={(e) => setNewMetricCol(e.target.value)}
                  className="h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  {reconCandidateColumns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </Select>

                <Select
                  value={newMetricAgg}
                  onChange={(e) => setNewMetricAgg(e.target.value as ReconciliationAgg)}
                  className="h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                >
                  <option value="sum">SUM</option>
                  <option value="avg">AVG</option>
                  <option value="min">MIN</option>
                  <option value="max">MAX</option>
                  <option value="count_non_null">COUNT (não nulos)</option>
                </Select>

                <input
                  type="number"
                  min={0}
                  step={0.01}
                  value={newMetricTolAbs}
                  onChange={(e) => setNewMetricTolAbs(e.target.value)}
                  placeholder="Tol. abs"
                  title="Tolerância absoluta (ex.: 0.01)"
                  className="w-28 h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
                />

                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={handleAddMetric}
                  disabled={!newMetricCol}
                >
                  Adicionar Métrica
                </Button>
              </div>

              {metrics.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {metrics.map((m) => (
                    <span
                      key={m.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-elevated border border-border-subtle font-mono text-[11px] text-ink-primary"
                    >
                      <span>
                        {m.aggregation.toUpperCase()}({m.columnName})
                      </span>
                      <span className="text-ink-muted">±{m.toleranceAbs ?? 0.01}</span>
                      <button
                        type="button"
                        onClick={() => setMetrics((prev) => prev.filter((item) => item.id !== m.id))}
                        className="text-ink-muted hover:text-danger cursor-pointer"
                        title="Remover métrica"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {reconError && (
            <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs flex items-start gap-2">
              <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
              <div className="font-mono text-danger">{reconError}</div>
            </div>
          )}

          {/* Resultado da Reconciliação */}
          {reconReport && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl border border-border-subtle bg-elevated flex flex-wrap items-center justify-between gap-2 text-xs studio-card">
                <div className="flex items-center gap-2 font-semibold text-ink-primary">
                  {reconReport.overallStatus === 'pass' ? (
                    <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                  ) : reconReport.overallStatus === 'warn' ? (
                    <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                  ) : (
                    <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                  )}
                  <span>
                    Reconciliação {reconReport.overallStatus.toUpperCase()} —{' '}
                    {reconReport.stages.map((s) => s.stageName).join(' → ')}
                  </span>
                </div>
                <Badge tone="neutral">{reconReport.executionTimeMs.toFixed(1)} ms</Badge>
              </div>

              {/* Cards dos Estágios */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {reconReport.stages.map((st, idx) => (
                  <div
                    key={`${st.stageName}_${idx}`}
                    className="rounded-xl border border-border-subtle bg-surface p-4 space-y-2.5 studio-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink-primary">{st.stageName}</span>
                      <Badge tone="neutral">{st.tableName}</Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                      <div className="p-2 rounded bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Linhas</div>
                        <div className="text-sm font-semibold text-ink-primary mt-0.5">
                          {st.rowCount.toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-canvas border border-border-subtle">
                        <div className="text-[10px] text-ink-muted">Chaves Distintas</div>
                        <div className="text-sm font-semibold text-ink-primary mt-0.5">
                          {st.distinctKeyCount !== null
                            ? st.distinctKeyCount.toLocaleString('pt-BR')
                            : '—'}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Transições detalhadas */}
              {reconReport.transitions.map((tr) => (
                <div
                  key={`${tr.fromStage}_${tr.toStage}`}
                  className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                      <span>{tr.fromStage}</span>
                      <ArrowRight className="w-4 h-4 text-ink-muted" />
                      <span>{tr.toStage}</span>
                      <Badge tone={tr.rowStatus === 'pass' ? 'green' : 'red'}>
                        Volume: {tr.rowDelta >= 0 ? '+' : ''}
                        {tr.rowDelta.toLocaleString('pt-BR')} ({tr.rowDeltaPct}%)
                      </Badge>
                      {tr.distinctKeyDelta !== null && (
                        <Badge tone={tr.distinctKeyDelta === 0 ? 'green' : 'amber'}>
                          Chaves: {tr.distinctKeyDelta >= 0 ? '+' : ''}
                          {tr.distinctKeyDelta.toLocaleString('pt-BR')}
                        </Badge>
                      )}
                    </div>

                    {tr.missingKeysSql && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Code2 className="w-3 h-3" />}
                        onClick={() => openInvestigationSql(tr.missingKeysSql!)}
                      >
                        Chaves faltantes no SQL
                      </Button>
                    )}
                  </div>

                  {tr.metricDeltas.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                      <table className="w-full text-left border-collapse font-mono text-xs tabular-nums">
                        <thead>
                          <tr className="bg-elevated border-b border-border-subtle text-[11px] text-ink-secondary">
                            <th className="py-2 px-3">Métrica</th>
                            <th className="py-2 px-3 text-right">{tr.fromStage}</th>
                            <th className="py-2 px-3 text-right">{tr.toStage}</th>
                            <th className="py-2 px-3 text-right">Delta (Δ)</th>
                            <th className="py-2 px-3 text-right">Delta (%)</th>
                            <th className="py-2 px-3 text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-subtle/60">
                          {tr.metricDeltas.map((md) => (
                            <tr key={md.metricId}>
                              <td className="py-2 px-3 font-semibold text-ink-primary">
                                {md.label}
                              </td>
                              <td className="py-2 px-3 text-right text-ink-secondary">
                                {formatNum(md.sourceValue)}
                              </td>
                              <td className="py-2 px-3 text-right text-ink-primary">
                                {formatNum(md.targetValue)}
                              </td>
                              <td
                                className={`py-2 px-3 text-right font-semibold ${
                                  md.status === 'fail'
                                    ? 'text-danger'
                                    : md.status === 'warn'
                                      ? 'text-warn'
                                      : 'text-ok'
                                }`}
                              >
                                {md.deltaAbs !== null
                                  ? `${md.deltaAbs >= 0 ? '+' : ''}${formatNum(md.deltaAbs)}`
                                  : '—'}
                              </td>
                              <td className="py-2 px-3 text-right text-ink-secondary">
                                {md.deltaPct !== null ? `${md.deltaPct}%` : '—'}
                              </td>
                              <td className="py-2 px-3 text-right">
                                <Badge
                                  tone={
                                    md.status === 'pass'
                                      ? 'green'
                                      : md.status === 'warn'
                                        ? 'amber'
                                        : 'red'
                                  }
                                >
                                  {md.status.toUpperCase()}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SampleRowsMiniTable({
  rows,
  emptyLabel,
}: {
  rows: Record<string, unknown>[];
  emptyLabel: string;
}) {
  if (rows.length === 0) {
    return <div className="text-xs text-ink-muted py-4 text-center">{emptyLabel}</div>;
  }
  const cols = Object.keys(rows[0]);
  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
      <table className="w-full text-left border-collapse font-mono text-[11px] tabular-nums">
        <thead>
          <tr className="bg-elevated border-b border-border-subtle text-ink-secondary">
            {cols.map((c) => (
              <th key={c} className="py-1.5 px-2.5 whitespace-nowrap">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle/50">
          {rows.slice(0, 25).map((row, idx) => (
            <tr key={idx} className="hover:bg-elevated/40">
              {cols.map((c) => {
                const text = formatCellDisplay(row[c]);
                const isNull = row[c] === null || row[c] === undefined;
                return (
                  <td
                    key={c}
                    className={`py-1.5 px-2.5 whitespace-nowrap max-w-44 truncate ${
                      isNull ? 'text-ink-muted italic' : 'text-ink-primary'
                    }`}
                    title={text}
                  >
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
