import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  ColumnProfile,
  DegenerateColumnFinding,
  LogicalColumnType,
  NumericHistogramBucket,
  NumericOutlierFinding,
  ProfilingStats,
  ValueFrequency,
} from '@/core/types';
import { buildAuditableSourceSql, formatTableTarget } from './sqlHelpers';

const SENTINEL_DOMINANT_VALUES = new Set([
  'unknown',
  'n/a',
  'na',
  'none',
  'null',
  '0',
  '-1',
  '999999',
  'indefinido',
  'nao informado',
  'não informado',
  '-',
  '',
]);

export function inferLogicalType(duckdbType: string): LogicalColumnType {
  const upper = duckdbType.toUpperCase();
  if (
    upper.includes('INT') ||
    upper.includes('DOUBLE') ||
    upper.includes('FLOAT') ||
    upper.includes('DECIMAL') ||
    upper.includes('NUMERIC') ||
    upper.includes('REAL')
  ) {
    return 'numeric';
  }
  if (upper.includes('TIMESTAMP') || upper.includes('DATETIME')) {
    return 'timestamp';
  }
  if (upper === 'DATE' || upper.startsWith('DATE')) {
    return 'date';
  }
  if (upper.includes('BOOL')) {
    return 'boolean';
  }
  if (
    upper.includes('CHAR') ||
    upper.includes('TEXT') ||
    upper.includes('STRING') ||
    upper.includes('UUID')
  ) {
    return 'string';
  }
  return 'other';
}

export function looksLikeIdentifierColumn(columnName: string): boolean {
  const lower = columnName.toLowerCase();
  return (
    lower === 'id' ||
    lower.endsWith('_id') ||
    lower.endsWith('_key') ||
    lower.endsWith('_sk') ||
    lower.endsWith('_pk') ||
    lower.endsWith('_code') ||
    lower.startsWith('id_') ||
    lower.startsWith('cd_') ||
    lower.startsWith('cod_')
  );
}

export function evaluatePkCandidate(params: {
  columnName: string;
  totalCount: number;
  nullCount: number;
  distinctCount: number;
}): {
  isUniqueCandidate: boolean;
  pkCandidateReason?: ColumnProfile['pkCandidateReason'];
} {
  const { columnName, totalCount, nullCount, distinctCount } = params;
  if (totalCount === 0) {
    return { isUniqueCandidate: false };
  }

  if (distinctCount === totalCount && nullCount === 0) {
    return {
      isUniqueCandidate: true,
      pkCandidateReason: 'exact_unique_non_null',
    };
  }

  const looksLikeId = looksLikeIdentifierColumn(columnName);
  const ratio = distinctCount / totalCount;

  if (looksLikeId && nullCount === 0 && ratio >= 0.15 && ratio < 1) {
    return {
      isUniqueCandidate: false,
      pkCandidateReason: 'composite_candidate',
    };
  }

  if (looksLikeId && ratio >= 0.9) {
    return {
      isUniqueCandidate: false,
      pkCandidateReason: 'high_cardinality_id_name',
    };
  }

  return { isUniqueCandidate: false };
}

export function buildExactStatsSql(tableName: string, columnNames: string[]): string {
  const safeTable = formatTableTarget(tableName);
  const selectParts: string[] = ['COUNT(*) AS "__total_rows"'];

  columnNames.forEach((col, idx) => {
    const safeCol = quoteSqlIdentifier(col);
    selectParts.push(`COUNT(DISTINCT ${safeCol}) AS "__dist_${idx}"`);
    selectParts.push(`(COUNT(*) - COUNT(${safeCol})) AS "__null_${idx}"`);
  });

  return `SELECT ${selectParts.join(', ')} FROM ${safeTable};`;
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toScalarMinMax(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  return String(val);
}

export async function computeTableProfile(
  engine: DataEngine,
  tableName: string,
  options: { sampleLimit?: number; timeoutMs?: number } = {}
): Promise<ProfilingStats> {
  const startedAt = performance.now();
  const safeTable = formatTableTarget(tableName);
  const timeoutMs = options.timeoutMs ?? 20000;

  const summarizeResult = await engine.executeQuery(`SUMMARIZE ${safeTable};`, {
    maxRows: 500,
    timeoutMs,
  });

  const columnNames = summarizeResult.rows.map((r) => String(r['column_name'] ?? ''));
  const schemaHash = summarizeResult.rows
    .map((r) => `${String(r['column_name'])}:${String(r['column_type'])}`)
    .join('|');

  const exactStatsSql = buildExactStatsSql(tableName, columnNames);
  const sampleLimit = options.sampleLimit ?? 12;

  const exactResult = await engine.executeQuery(exactStatsSql, { maxRows: 1, timeoutMs });
  const sampleResult = await engine.executeQuery(
    `SELECT * FROM ${safeTable} LIMIT ${sampleLimit};`,
    { maxRows: sampleLimit, timeoutMs }
  );

  const statsRow = exactResult.rows[0] ?? {};
  const totalCount = Number(statsRow['__total_rows'] ?? 0);

  const columns: ColumnProfile[] = summarizeResult.rows.map((row, idx) => {
    const columnName = String(row['column_name'] ?? '');
    const duckdbType = String(row['column_type'] ?? 'UNKNOWN');
    const logicalType = inferLogicalType(duckdbType);

    const distinctCount = Number(statsRow[`__dist_${idx}`] ?? row['approx_unique'] ?? 0);
    const nullCount = Number(statsRow[`__null_${idx}`] ?? 0);
    const nonNullCount = Math.max(0, totalCount - nullCount);
    const nullPercentage =
      totalCount > 0 ? Math.round((nullCount / totalCount) * 10000) / 100 : 0;
    const distinctRatio =
      nonNullCount > 0
        ? Math.min(1, Math.round((distinctCount / nonNullCount) * 10000) / 10000)
        : 0;

    const pkEval = evaluatePkCandidate({
      columnName,
      totalCount,
      nullCount,
      distinctCount,
    });

    return {
      columnName,
      duckdbType,
      logicalType,
      totalCount,
      nullCount,
      nullPercentage,
      distinctCount,
      distinctRatio,
      isUniqueCandidate: pkEval.isUniqueCandidate,
      pkCandidateReason: pkEval.pkCandidateReason,
      minValue: toScalarMinMax(row['min']),
      maxValue: toScalarMinMax(row['max']),
      avgValue: logicalType === 'numeric' ? toFiniteNumber(row['avg']) : null,
      p50Value: logicalType === 'numeric' ? toFiniteNumber(row['q50']) : null,
    };
  });

  const executionTimeMs = Math.round((performance.now() - startedAt) * 100) / 100;

  return {
    tableName,
    schemaHash,
    rowCount: totalCount,
    columnCount: columns.length,
    columns,
    sampleRows: sampleResult.rows,
    computedAt: new Date().toISOString(),
    executionTimeMs,
  };
}

export async function fetchColumnDistribution(
  engine: DataEngine,
  tableName: string,
  columnName: string,
  logicalType: LogicalColumnType,
  totalCount: number
): Promise<{
  topValues: ValueFrequency[];
  histogram?: NumericHistogramBucket[];
}> {
  const safeTable = formatTableTarget(tableName);
  const safeCol = quoteSqlIdentifier(columnName);

  const topRes = await engine.executeQuery(
    `SELECT CAST(${safeCol} AS VARCHAR) AS val, COUNT(*) AS cnt
     FROM ${safeTable}
     GROUP BY 1
     ORDER BY cnt DESC, val ASC NULLS LAST
     LIMIT 8;`,
    { maxRows: 8, timeoutMs: 12000 }
  );

  const topValues: ValueFrequency[] = topRes.rows.map((r) => {
    const count = Number(r['cnt'] ?? 0);
    return {
      value: r['val'] === null || r['val'] === undefined ? null : String(r['val']),
      count,
      percentage: totalCount > 0 ? Math.round((count / totalCount) * 1000) / 10 : 0,
    };
  });

  if (logicalType !== 'numeric') {
    return { topValues };
  }

  const histRes = await engine.executeQuery(
    `WITH bounds AS (
       SELECT MIN(CAST(${safeCol} AS DOUBLE)) AS mn, MAX(CAST(${safeCol} AS DOUBLE)) AS mx
       FROM ${safeTable}
       WHERE ${safeCol} IS NOT NULL
     ),
     binned AS (
       SELECT
         CASE
           WHEN b.mx = b.mn THEN 0
           ELSE LEAST(7, FLOOR((CAST(t.${safeCol} AS DOUBLE) - b.mn) / NULLIF((b.mx - b.mn) / 8.0, 0))::INT)
         END AS bucket,
         b.mn,
         b.mx
       FROM ${safeTable} t, bounds b
       WHERE t.${safeCol} IS NOT NULL
     )
     SELECT
       bucket,
       MIN(mn) AS mn,
       MAX(mx) AS mx,
       COUNT(*) AS cnt
     FROM binned
     GROUP BY bucket
     ORDER BY bucket ASC;`,
    { maxRows: 10, timeoutMs: 12000 }
  );

  const histogram: NumericHistogramBucket[] = histRes.rows.map((r) => {
    const b = Number(r['bucket'] ?? 0);
    const mn = Number(r['mn'] ?? 0);
    const mx = Number(r['mx'] ?? 0);
    const width = mx > mn ? (mx - mn) / 8 : 0;
    return {
      min: Math.round((mn + b * width) * 100) / 100,
      max: Math.round((mn + (b + 1) * width) * 100) / 100,
      count: Number(r['cnt'] ?? 0),
    };
  });

  return { topValues, histogram };
}

/**
 * Detecta colunas degeneradas:
 * 1) 100% nulas;
 * 2) Constantes (apenas 1 valor distinto em toda a tabela);
 * 3) Alta concentração anômala (>= 70% em um único valor, com severidade maior se valor sentinela).
 */
export async function detectDegenerateColumns(
  engine: DataEngine,
  tableName: string,
  profile: ProfilingStats,
  options?: { forceFullScan?: boolean; concentrationThreshold?: number }
): Promise<DegenerateColumnFinding[]> {
  const findings: DegenerateColumnFinding[] = [];
  if (profile.rowCount === 0) return findings;

  const safeTable = formatTableTarget(tableName);
  const { fromSql } = buildAuditableSourceSql(tableName, profile.rowCount, options);
  const concentrationThreshold = options?.concentrationThreshold ?? 0.7;

  for (const col of profile.columns) {
    const safeCol = quoteSqlIdentifier(col.columnName);

    // 1. 100% NULL
    if (col.nullCount === col.totalCount) {
      findings.push({
        columnName: col.columnName,
        kind: 'all_null',
        severity: 'fail',
        dominantValue: null,
        dominantRatio: 1,
        distinctCount: 0,
        detail: `Coluna "${col.columnName}" está 100% NULL (${col.totalCount.toLocaleString('pt-BR')} linhas) — possível quebra de ingestão ou coluna legada obsoleta.`,
        investigationSql: `SELECT COUNT(*) AS total_rows, COUNT(${safeCol}) AS non_null_rows\nFROM ${safeTable};`,
      });
      continue;
    }

    // 2. Constante (apenas 1 valor não-nulo distinto em tabelas com 2+ linhas)
    if (profile.rowCount >= 2 && col.distinctCount === 1 && col.logicalType !== 'boolean') {
      const valuePreview = col.minValue !== null ? String(col.minValue) : 'NULL';
      const nonNullRatio = (col.totalCount - col.nullCount) / col.totalCount;
      findings.push({
        columnName: col.columnName,
        kind: 'constant_value',
        severity: 'warn',
        dominantValue: valuePreview,
        dominantRatio: Math.round(nonNullRatio * 10000) / 10000,
        distinctCount: 1,
        detail: `Coluna constante: todos os ${(col.totalCount - col.nullCount).toLocaleString('pt-BR')} registros preenchidos possuem o mesmo valor "${valuePreview}".`,
        investigationSql: `SELECT ${safeCol}, COUNT(*) AS cnt\nFROM ${safeTable}\nGROUP BY 1;`,
      });
      continue;
    }

    // 3. Concentração anormal (colunas não booleanas com >= 2 valores distintos, mas 1 valor domina >= 70%)
    if (
      profile.rowCount >= 5 &&
      col.distinctCount >= 2 &&
      col.logicalType !== 'boolean' &&
      !col.isUniqueCandidate
    ) {
      // Pula colunas com altíssima cardinalidade onde um valor não pode dominar >= 70%
      const maxPossibleDominance =
        (col.totalCount - col.nullCount - (col.distinctCount - 1)) / col.totalCount;
      if (maxPossibleDominance < concentrationThreshold) {
        continue;
      }

      const modeRes = await engine.executeQuery(
        `SELECT CAST(${safeCol} AS VARCHAR) AS val, COUNT(*) AS cnt
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL
         GROUP BY 1
         ORDER BY cnt DESC
         LIMIT 1;`,
        { maxRows: 1, timeoutMs: 10000 }
      );

      const topRow = modeRes.rows[0];
      if (!topRow) continue;
      const topCount = Number(topRow.cnt ?? 0);
      const topVal = topRow.val === null || topRow.val === undefined ? null : String(topRow.val);
      const denom = Math.min(profile.rowCount, 100_000);
      const ratio = denom > 0 ? topCount / denom : 0;

      if (ratio >= concentrationThreshold) {
        const isSentinel =
          topVal !== null && SENTINEL_DOMINANT_VALUES.has(topVal.trim().toLowerCase());
        const isIdLike = looksLikeIdentifierColumn(col.columnName);
        // Só alerta como warn se for sentinela, coluna ID/FK com fallback concentrado, ou >= 85%
        if (isSentinel || isIdLike || ratio >= 0.85) {
          findings.push({
            columnName: col.columnName,
            kind: 'high_concentration',
            severity: isSentinel || isIdLike ? 'warn' : 'info',
            dominantValue: topVal,
            dominantRatio: Math.round(ratio * 10000) / 10000,
            distinctCount: col.distinctCount,
            detail: `Concentração elevada: ${(ratio * 100).toFixed(1)}% dos registros apontam para "${topVal ?? 'NULL'}"${
              isSentinel ? ' (possível valor sentinela/default de erro)' : ''
            }.`,
            investigationSql: `SELECT ${safeCol}, COUNT(*) AS cnt\nFROM ${safeTable}\nGROUP BY 1\nORDER BY cnt DESC\nLIMIT 15;`,
          });
        }
      }
    }
  }

  return findings;
}

/**
 * Detecta outliers numéricos via cercas de Tukey (IQR 1.5x) e percentis P01/P99.
 * Ignora colunas que são claramente chaves primárias/IDs únicos.
 */
export async function detectNumericOutliers(
  engine: DataEngine,
  tableName: string,
  profile: ProfilingStats,
  options?: { forceFullScan?: boolean }
): Promise<NumericOutlierFinding[]> {
  const findings: NumericOutlierFinding[] = [];
  if (profile.rowCount < 4) return findings;

  const safeTable = formatTableTarget(tableName);
  const { fromSql } = buildAuditableSourceSql(tableName, profile.rowCount, options);

  const numericCols = profile.columns.filter((col) => {
    if (col.logicalType !== 'numeric') return false;
    if (col.nullCount === col.totalCount) return false;
    if (col.distinctCount < 3) return false;
    if (looksLikeIdentifierColumn(col.columnName)) return false;
    return true;
  });

  for (const col of numericCols) {
    const safeCol = quoteSqlIdentifier(col.columnName);
    const statsRes = await engine.executeQuery(
      `WITH base AS (
         SELECT CAST(${safeCol} AS DOUBLE) AS v
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL
       ),
       q AS (
         SELECT
           COUNT(*) AS non_null_cnt,
           QUANTILE_CONT(v, 0.01) AS p01,
           QUANTILE_CONT(v, 0.25) AS q25,
           QUANTILE_CONT(v, 0.50) AS p50,
           QUANTILE_CONT(v, 0.75) AS q75,
           QUANTILE_CONT(v, 0.99) AS p99,
           COUNT(*) FILTER (WHERE v < 0) AS neg_cnt
         FROM base
       )
       SELECT
         q.non_null_cnt,
         q.p01, q.q25, q.p50, q.q75, q.p99, q.neg_cnt,
         COUNT(*) FILTER (WHERE b.v < (q.q25 - 1.5 * (q.q75 - q.q25)) OR b.v > (q.q75 + 1.5 * (q.q75 - q.q25))) AS outlier_cnt,
         MIN(CASE WHEN b.v < (q.q25 - 1.5 * (q.q75 - q.q25)) OR b.v > (q.q75 + 1.5 * (q.q75 - q.q25)) THEN b.v ELSE NULL END) AS min_out,
         MAX(CASE WHEN b.v < (q.q25 - 1.5 * (q.q75 - q.q25)) OR b.v > (q.q75 + 1.5 * (q.q75 - q.q25)) THEN b.v ELSE NULL END) AS max_out
       FROM base b, q
       GROUP BY q.non_null_cnt, q.p01, q.q25, q.p50, q.q75, q.p99, q.neg_cnt;`,
      { maxRows: 1, timeoutMs: 12000 }
    );

    const row = statsRes.rows[0];
    if (!row) continue;

    const nonNullCount = Number(row.non_null_cnt ?? 0);
    if (nonNullCount < 4) continue;

    const p01 = Number(row.p01 ?? 0);
    const q25 = Number(row.q25 ?? 0);
    const p50 = Number(row.p50 ?? 0);
    const q75 = Number(row.q75 ?? 0);
    const p99 = Number(row.p99 ?? 0);
    const iqr = q75 - q25;
    const lowerFence = q25 - 1.5 * iqr;
    const upperFence = q75 + 1.5 * iqr;
    const outlierCount = Number(row.outlier_cnt ?? 0);
    const negativeCount = Number(row.neg_cnt ?? 0);

    if (outlierCount === 0 && negativeCount === 0) continue;
    if (outlierCount === 0) {
      // Só reporta negativos se o nome sugerir valor monetário/quantidade que não deveria ser negativo
      const lowerName = col.columnName.toLowerCase();
      const nonNegativeHint = /(amount|price|valor|preco|total|qty|quantity|qtd|revenue|receita|age|idade)/i.test(
        lowerName
      );
      if (!nonNegativeHint) continue;
    }

    const outlierRatio = nonNullCount > 0 ? outlierCount / nonNullCount : 0;
    const minOutlier = toFiniteNumber(row.min_out);
    const maxOutlier = toFiniteNumber(row.max_out);

    const lowerRounded = Math.round(lowerFence * 100) / 100;
    const upperRounded = Math.round(upperFence * 100) / 100;

    findings.push({
      columnName: col.columnName,
      q25: Math.round(q25 * 100) / 100,
      q75: Math.round(q75 * 100) / 100,
      iqr: Math.round(iqr * 100) / 100,
      p01: Math.round(p01 * 100) / 100,
      p50: Math.round(p50 * 100) / 100,
      p99: Math.round(p99 * 100) / 100,
      lowerFence: lowerRounded,
      upperFence: upperRounded,
      outlierCount,
      outlierRatio: Math.round(outlierRatio * 10000) / 10000,
      negativeCount,
      minOutlier,
      maxOutlier,
      severity: outlierCount > 0 || negativeCount > 0 ? 'warn' : 'info',
      investigationSql: `SELECT *\nFROM ${safeTable}\nWHERE CAST(${safeCol} AS DOUBLE) < ${lowerRounded}\n   OR CAST(${safeCol} AS DOUBLE) > ${upperRounded}\nORDER BY ABS(CAST(${safeCol} AS DOUBLE) - ${Math.round(p50 * 100) / 100}) DESC\nLIMIT 50;`,
    });
  }

  return findings;
}
