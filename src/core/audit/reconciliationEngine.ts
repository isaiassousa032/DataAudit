import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  LayerReconciliationReport,
  ReconciliationAgg,
  ReconciliationMetricDelta,
  ReconciliationMetricSpec,
  ReconciliationStageInput,
  ReconciliationStageSnapshot,
  ReconciliationTransition,
} from '@/core/types';
import { formatTableTarget } from './sqlHelpers';

export interface ReconciliationOptions {
  keyColumn?: string | null;
  metrics: ReconciliationMetricSpec[];
  /** Tolerância percentual aceita na diferença de contagem de linhas entre estágios (padrão 0%). */
  rowCountTolerancePct?: number;
}

function toNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function buildMetricSqlExpr(col: string, agg: ReconciliationAgg): string {
  const q = quoteSqlIdentifier(col);
  switch (agg) {
    case 'sum':
      return `CAST(SUM(TRY_CAST(${q} AS DOUBLE)) AS DOUBLE)`;
    case 'avg':
      return `CAST(AVG(TRY_CAST(${q} AS DOUBLE)) AS DOUBLE)`;
    case 'min':
      return `CAST(MIN(TRY_CAST(${q} AS DOUBLE)) AS DOUBLE)`;
    case 'max':
      return `CAST(MAX(TRY_CAST(${q} AS DOUBLE)) AS DOUBLE)`;
    case 'count_non_null':
      return `CAST(COUNT(${q}) AS DOUBLE)`;
  }
}

function roundTo(val: number, decimals = 4): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

/**
 * Executa reconciliação de volume, chaves distintas e métricas numéricas em cadeia
 * (ex.: Bronze → Silver → Gold ou Staging → Prod), calculando deltas exatos e tolerâncias.
 */
export async function runLayerReconciliation(
  engine: DataEngine,
  stageInputs: ReconciliationStageInput[],
  options: ReconciliationOptions
): Promise<LayerReconciliationReport> {
  const startedAt = performance.now();
  const validStages = stageInputs.filter((s) => s.tableName.trim().length > 0);
  const keyColumn = options.keyColumn?.trim() || null;
  const rowCountTolerancePct = Math.max(0, options.rowCountTolerancePct ?? 0);

  if (validStages.length < 2) {
    throw new Error('Selecione ao menos 2 estágios (tabelas) para executar a reconciliação.');
  }

  const stageSnapshots: ReconciliationStageSnapshot[] = [];
  const stageColumnsMap = new Map<string, Set<string>>();

  for (const stage of validStages) {
    const safeRef = formatTableTarget(stage.tableName);
    const descRes = await engine.executeQuery(`DESCRIBE ${safeRef};`);
    const colSet = new Set(descRes.rows.map((r) => String(r.column_name ?? '')));
    stageColumnsMap.set(stage.tableName, colSet);

    const selectParts: string[] = ['COUNT(*) AS __row_cnt'];
    if (keyColumn && colSet.has(keyColumn)) {
      selectParts.push(`COUNT(DISTINCT ${quoteSqlIdentifier(keyColumn)}) AS __distinct_keys`);
    }

    const activeMetrics: Array<{ spec: ReconciliationMetricSpec; alias: string }> = [];
    for (let i = 0; i < options.metrics.length; i++) {
      const m = options.metrics[i];
      if (colSet.has(m.columnName)) {
        const alias = `__m_${i}`;
        selectParts.push(`${buildMetricSqlExpr(m.columnName, m.aggregation)} AS ${alias}`);
        activeMetrics.push({ spec: m, alias });
      }
    }

    const res = await engine.executeQuery(`SELECT ${selectParts.join(', ')} FROM ${safeRef};`);
    const row = res.rows[0] ?? {};

    const metricValues: Record<string, number | null> = {};
    for (const m of options.metrics) {
      metricValues[m.id] = null;
    }
    for (const { spec, alias } of activeMetrics) {
      const val = toNumberOrNull(row[alias]);
      metricValues[spec.id] = val !== null ? roundTo(val, 4) : null;
    }

    stageSnapshots.push({
      stageName: stage.stageName,
      tableName: stage.tableName,
      rowCount: toNumberOrNull(row.__row_cnt) ?? 0,
      distinctKeyCount:
        keyColumn && colSet.has(keyColumn) ? toNumberOrNull(row.__distinct_keys) : null,
      metricValues,
    });
  }

  const transitions: ReconciliationTransition[] = [];
  let hasFail = false;
  let hasWarn = false;

  for (let i = 0; i < stageSnapshots.length - 1; i++) {
    const from = stageSnapshots[i];
    const to = stageSnapshots[i + 1];

    const rowDelta = to.rowCount - from.rowCount;
    const rowDeltaPct =
      from.rowCount === 0
        ? to.rowCount === 0
          ? 0
          : 100
        : roundTo((rowDelta / from.rowCount) * 100, 2);

    const rowStatus: 'pass' | 'warn' | 'fail' =
      Math.abs(rowDeltaPct) <= rowCountTolerancePct ? 'pass' : 'fail';
    if (rowStatus === 'fail') hasFail = true;

    const distinctKeyDelta =
      from.distinctKeyCount !== null && to.distinctKeyCount !== null
        ? to.distinctKeyCount - from.distinctKeyCount
        : null;

    const metricDeltas: ReconciliationMetricDelta[] = options.metrics.map((spec) => {
      const srcVal = from.metricValues[spec.id] ?? null;
      const dstVal = to.metricValues[spec.id] ?? null;
      const tolAbs = Math.max(0, spec.toleranceAbs ?? 0.01);
      const tolPct = Math.max(0, spec.tolerancePct ?? 0);
      const label = spec.label?.trim() || `${spec.aggregation.toUpperCase()}(${spec.columnName})`;

      if (srcVal === null || dstVal === null) {
        if (srcVal === null && dstVal === null) {
          return {
            metricId: spec.id,
            label,
            columnName: spec.columnName,
            aggregation: spec.aggregation,
            sourceValue: null,
            targetValue: null,
            deltaAbs: 0,
            deltaPct: 0,
            toleranceAbs: tolAbs,
            tolerancePct: tolPct,
            status: 'pass',
          };
        }
        hasWarn = true;
        return {
          metricId: spec.id,
          label,
          columnName: spec.columnName,
          aggregation: spec.aggregation,
          sourceValue: srcVal,
          targetValue: dstVal,
          deltaAbs: null,
          deltaPct: null,
          toleranceAbs: tolAbs,
          tolerancePct: tolPct,
          status: 'warn',
        };
      }

      const deltaAbs = roundTo(dstVal - srcVal, 4);
      const deltaPct =
        srcVal === 0 ? (dstVal === 0 ? 0 : 100) : roundTo((deltaAbs / Math.abs(srcVal)) * 100, 4);

      const withinTol = Math.abs(deltaAbs) <= tolAbs || Math.abs(deltaPct) <= tolPct;
      const status: 'pass' | 'warn' | 'fail' = withinTol ? 'pass' : 'fail';
      if (status === 'fail') hasFail = true;

      return {
        metricId: spec.id,
        label,
        columnName: spec.columnName,
        aggregation: spec.aggregation,
        sourceValue: srcVal,
        targetValue: dstVal,
        deltaAbs,
        deltaPct,
        toleranceAbs: tolAbs,
        tolerancePct: tolPct,
        status,
      };
    });

    const fromCols = stageColumnsMap.get(from.tableName);
    const toCols = stageColumnsMap.get(to.tableName);
    let missingKeysSql: string | undefined;
    if (keyColumn && fromCols?.has(keyColumn) && toCols?.has(keyColumn)) {
      const qKey = quoteSqlIdentifier(keyColumn);
      missingKeysSql = `-- Chaves presentes em ${from.stageName} (${from.tableName}) e ausentes em ${to.stageName} (${to.tableName})
SELECT ${qKey} FROM ${formatTableTarget(from.tableName)}
EXCEPT
SELECT ${qKey} FROM ${formatTableTarget(to.tableName)}
LIMIT 200;`;
    }

    transitions.push({
      fromStage: from.stageName,
      toStage: to.stageName,
      fromTable: from.tableName,
      toTable: to.tableName,
      rowDelta,
      rowDeltaPct,
      rowStatus,
      distinctKeyDelta,
      metricDeltas,
      missingKeysSql,
    });
  }

  return {
    stages: stageSnapshots,
    transitions,
    keyColumn,
    rowCountTolerancePct,
    overallStatus: hasFail ? 'fail' : hasWarn ? 'warn' : 'pass',
    executionTimeMs: performance.now() - startedAt,
  };
}
