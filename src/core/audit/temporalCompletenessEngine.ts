import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  TemporalBucketPoint,
  TemporalCompletenessReport,
  TemporalGapRange,
  TemporalGranularity,
  TemporalGroupCoverage,
  TemporalSentinelMatch,
  TemporalVolumeAnomaly,
} from '@/core/types';
import { formatTableTarget } from './sqlHelpers';

const MAX_SERIES_BUCKETS = 3000;

export interface TemporalAuditOptions {
  granularity?: TemporalGranularity | 'auto';
  groupByColumn?: string | null;
}

function toSafeNumber(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function getIntervalSpec(granularity: TemporalGranularity): {
  truncUnit: string;
  stepInterval: string;
  strftimeFmt: string;
  capBackInterval: string;
} {
  switch (granularity) {
    case 'hour':
      return {
        truncUnit: 'hour',
        stepInterval: 'INTERVAL 1 HOUR',
        strftimeFmt: '%Y-%m-%d %H:00',
        capBackInterval: `INTERVAL ${MAX_SERIES_BUCKETS - 1} HOUR`,
      };
    case 'week':
      return {
        truncUnit: 'week',
        stepInterval: 'INTERVAL 7 DAY',
        strftimeFmt: '%Y-%m-%d',
        capBackInterval: `INTERVAL ${(MAX_SERIES_BUCKETS - 1) * 7} DAY`,
      };
    case 'month':
      return {
        truncUnit: 'month',
        stepInterval: 'INTERVAL 1 MONTH',
        strftimeFmt: '%Y-%m',
        capBackInterval: `INTERVAL ${MAX_SERIES_BUCKETS - 1} MONTH`,
      };
    case 'day':
    default:
      return {
        truncUnit: 'day',
        stepInterval: 'INTERVAL 1 DAY',
        strftimeFmt: '%Y-%m-%d',
        capBackInterval: `INTERVAL ${MAX_SERIES_BUCKETS - 1} DAY`,
      };
  }
}

export function isTemporalColumnType(rawType: string): boolean {
  return /^(DATE|TIMESTAMP)/i.test(rawType.trim());
}

/**
 * Executa auditoria determinística de Completude Temporal no DuckDB:
 * - Detecta datas nulas, não-parseáveis, futuras (> CURRENT_TIMESTAMP) e sentinela/epoch (1900, 1970, 2099, 9999).
 * - Exclui sentinela/futuras ao gerar a série (`generate_series`) para evitar explosão de décadas.
 * - Consolida lacunas consecutivas (*gaps*), anomalias de volume (quedas/picos via mediana/IQR) e *freshness lag*.
 */
export async function runTemporalCompletenessAudit(
  engine: DataEngine,
  tableName: string,
  dateColumn: string,
  options?: TemporalAuditOptions
): Promise<TemporalCompletenessReport> {
  const startedAt = performance.now();
  const safeTable = formatTableTarget(tableName);
  const qCol = quoteSqlIdentifier(dateColumn);
  const groupByColumn = options?.groupByColumn?.trim() || null;

  // Expressão segura de conversão para TIMESTAMP (suporta DATE, TIMESTAMP, TIMESTAMPTZ e VARCHAR ISO)
  const tsExpr = `TRY_CAST(${qCol} AS TIMESTAMP)`;
  const sentinelPred = `(
    CAST(_ts AS DATE) IN (DATE '0001-01-01', DATE '1900-01-01', DATE '1970-01-01', DATE '2099-12-31', DATE '9999-12-31')
    OR EXTRACT(YEAR FROM _ts) < 1920
    OR EXTRACT(YEAR FROM _ts) >= 2090
  )`;
  const futurePred = `(_ts > CURRENT_TIMESTAMP)`;
  const validOperationalPred = `(_ts IS NOT NULL AND NOT ${sentinelPred} AND NOT ${futurePred})`;

  // 1) Diagnóstico de saúde das datas + intervalo válido
  const baseStatsRes = await engine.executeQuery(`
    WITH _parsed AS (
      SELECT ${qCol} AS _raw, ${tsExpr} AS _ts
      FROM ${safeTable}
    )
    SELECT
      COUNT(*) AS total_rows,
      COUNT(*) FILTER (WHERE _raw IS NULL) AS null_cnt,
      COUNT(*) FILTER (WHERE _raw IS NOT NULL AND _ts IS NULL) AS unparseable_cnt,
      COUNT(*) FILTER (WHERE _ts IS NOT NULL AND ${futurePred}) AS future_cnt,
      COUNT(*) FILTER (WHERE _ts IS NOT NULL AND ${sentinelPred}) AS sentinel_cnt,
      COUNT(*) FILTER (WHERE ${validOperationalPred}) AS valid_cnt,
      strftime(MIN(_ts) FILTER (WHERE ${validOperationalPred}), '%Y-%m-%d %H:%M:%S') AS min_valid_ts,
      strftime(MAX(_ts) FILTER (WHERE ${validOperationalPred}), '%Y-%m-%d %H:%M:%S') AS max_valid_ts,
      date_diff('hour', MAX(_ts) FILTER (WHERE ${validOperationalPred}), CURRENT_TIMESTAMP) AS lag_hours,
      COUNT(*) FILTER (WHERE ${validOperationalPred} AND (EXTRACT(HOUR FROM _ts) <> 0 OR EXTRACT(MINUTE FROM _ts) <> 0)) AS has_time_cnt
    FROM _parsed;
  `);

  const stats = baseStatsRes.rows[0] ?? {};
  const totalRows = toSafeNumber(stats.total_rows);
  const nullDateCount = toSafeNumber(stats.null_cnt);
  const unparseableDateCount = toSafeNumber(stats.unparseable_cnt);
  const futureDateCount = toSafeNumber(stats.future_cnt);
  const sentinelTotalCount = toSafeNumber(stats.sentinel_cnt);
  const validRowCount = toSafeNumber(stats.valid_cnt);
  const minValidDate = stats.min_valid_ts ? String(stats.min_valid_ts) : null;
  const maxValidDate = stats.max_valid_ts ? String(stats.max_valid_ts) : null;
  const freshnessLagHours =
    stats.lag_hours !== null && stats.lag_hours !== undefined ? toSafeNumber(stats.lag_hours) : null;
  const freshnessLagDays =
    freshnessLagHours !== null ? Math.round((freshnessLagHours / 24) * 10) / 10 : null;
  const hasTimeComponent = toSafeNumber(stats.has_time_cnt) > 0;

  // 2) Lista datas sentinela específicas
  const sentinelDates: TemporalSentinelMatch[] = [];
  if (sentinelTotalCount > 0) {
    const sentRes = await engine.executeQuery(`
      WITH _parsed AS (SELECT ${tsExpr} AS _ts FROM ${safeTable})
      SELECT strftime(CAST(_ts AS DATE), '%Y-%m-%d') AS dt, COUNT(*) AS cnt
      FROM _parsed
      WHERE _ts IS NOT NULL AND ${sentinelPred}
      GROUP BY 1
      ORDER BY cnt DESC
      LIMIT 15;
    `);
    for (const r of sentRes.rows) {
      const dt = String(r.dt ?? '');
      const reason =
        dt === '1970-01-01'
          ? 'Epoch Unix (1970-01-01)'
          : dt === '1900-01-01' || dt === '0001-01-01'
            ? 'Sentinela legada / default'
            : dt.startsWith('9999') || dt.startsWith('2099') || Number(dt.slice(0, 4)) >= 2090
              ? 'Sentinela de fim aberto / futuro distante'
              : 'Ano fora da faixa operacional (< 1920)';
      sentinelDates.push({
        dateLabel: dt,
        rowCount: toSafeNumber(r.cnt),
        reason,
      });
    }
  }

  const futureDateSql =
    futureDateCount > 0
      ? `-- Registros com data futura em ${tableName}.${dateColumn}\nSELECT *\nFROM ${safeTable}\nWHERE ${tsExpr} > CURRENT_TIMESTAMP\nORDER BY ${tsExpr} DESC\nLIMIT 200;`
      : null;

  const sentinelSql =
    sentinelTotalCount > 0
      ? `-- Registros com datas sentinela/epoch em ${tableName}.${dateColumn}\nSELECT *\nFROM ${safeTable}\nWHERE ${tsExpr} IS NOT NULL\n  AND (\n    CAST(${tsExpr} AS DATE) IN (DATE '0001-01-01', DATE '1900-01-01', DATE '1970-01-01', DATE '2099-12-31', DATE '9999-12-31')\n    OR EXTRACT(YEAR FROM ${tsExpr}) < 1920\n    OR EXTRACT(YEAR FROM ${tsExpr}) >= 2090\n  )\nLIMIT 200;`
      : null;

  // 3) Infere granularidade quando 'auto'
  let granularity: TemporalGranularity =
    options?.granularity && options.granularity !== 'auto' ? options.granularity : 'day';
  const granularityAutoInferred = !options?.granularity || options.granularity === 'auto';

  if (granularityAutoInferred && validRowCount > 1) {
    const gapInferRes = await engine.executeQuery(`
      WITH _valid AS (
        SELECT DISTINCT ${tsExpr} AS _ts
        FROM ${safeTable}
        WHERE ${tsExpr} IS NOT NULL
          AND NOT (
            CAST(${tsExpr} AS DATE) IN (DATE '0001-01-01', DATE '1900-01-01', DATE '1970-01-01', DATE '2099-12-31', DATE '9999-12-31')
            OR EXTRACT(YEAR FROM ${tsExpr}) < 1920
            OR EXTRACT(YEAR FROM ${tsExpr}) >= 2090
          )
          AND ${tsExpr} <= CURRENT_TIMESTAMP
      ),
      _diffs AS (
        SELECT date_diff('hour', LAG(_ts) OVER (ORDER BY _ts), _ts) AS diff_h
        FROM _valid
      )
      SELECT
        CAST(QUANTILE_CONT(diff_h, 0.5) AS DOUBLE) AS median_h,
        date_diff('day', MIN(_ts), MAX(_ts)) AS span_days
      FROM _diffs, _valid
      WHERE diff_h IS NOT NULL AND diff_h > 0;
    `);
    const medH = toSafeNumber(gapInferRes.rows[0]?.median_h);
    const spanDays = toSafeNumber(gapInferRes.rows[0]?.span_days);

    if (hasTimeComponent && medH > 0 && medH <= 6 && spanDays <= 45) {
      granularity = 'hour';
    } else if (medH >= 26 * 24) {
      granularity = 'month';
    } else if (medH >= 6 * 24 && medH <= 8 * 24) {
      granularity = 'week';
    } else {
      granularity = 'day';
    }
  }

  if (validRowCount === 0 || !minValidDate || !maxValidDate) {
    return {
      tableName,
      dateColumn,
      granularity,
      granularityAutoInferred,
      groupByColumn,
      totalRows,
      nullDateCount,
      unparseableDateCount,
      validRowCount,
      minValidDate,
      maxValidDate,
      expectedBucketCount: 0,
      presentBucketCount: 0,
      missingBucketCount: 0,
      coveragePct: 0,
      windowTruncated: false,
      freshnessLagHours,
      freshnessLagDays,
      futureDateCount,
      futureDateSql,
      sentinelDates,
      sentinelTotalCount,
      sentinelSql,
      medianBucketVolume: 0,
      gaps: [],
      volumeAnomalies: [],
      series: [],
      groupCoverages: [],
      overallStatus: totalRows > 0 ? 'fail' : 'warn',
      executionTimeMs: performance.now() - startedAt,
    };
  }

  // 4) Gera série contínua com generate_series + contagens reais por bucket
  const spec = getIntervalSpec(granularity);
  const seriesRes = await engine.executeQuery(`
    WITH _valid AS (
      SELECT date_trunc('${spec.truncUnit}', ${tsExpr}) AS _bucket
      FROM ${safeTable}
      WHERE ${tsExpr} IS NOT NULL
        AND NOT (
          CAST(${tsExpr} AS DATE) IN (DATE '0001-01-01', DATE '1900-01-01', DATE '1970-01-01', DATE '2099-12-31', DATE '9999-12-31')
          OR EXTRACT(YEAR FROM ${tsExpr}) < 1920
          OR EXTRACT(YEAR FROM ${tsExpr}) >= 2090
        )
        AND ${tsExpr} <= CURRENT_TIMESTAMP
    ),
    _bounds AS (
      SELECT
        MIN(_bucket) AS raw_min_b,
        MAX(_bucket) AS max_b,
        GREATEST(MIN(_bucket), MAX(_bucket) - ${spec.capBackInterval}) AS eff_min_b
      FROM _valid
    ),
    _expected AS (
      SELECT gs.ts AS _bucket, (b.eff_min_b > b.raw_min_b) AS was_truncated
      FROM _bounds b,
      LATERAL generate_series(b.eff_min_b, b.max_b, ${spec.stepInterval}) AS gs(ts)
    ),
    _actual AS (
      SELECT _bucket, COUNT(*) AS cnt
      FROM _valid
      GROUP BY 1
    )
    SELECT
      strftime(e._bucket, '${spec.strftimeFmt}') AS bucket_label,
      COALESCE(a.cnt, 0) AS row_cnt,
      e.was_truncated
    FROM _expected e
    LEFT JOIN _actual a ON e._bucket = a._bucket
    ORDER BY e._bucket ASC;
  `);

  const windowTruncated = Boolean(seriesRes.rows[0]?.was_truncated);
  const rawSeries = seriesRes.rows.map((r) => ({
    bucketLabel: String(r.bucket_label ?? ''),
    rowCount: toSafeNumber(r.row_cnt),
  }));

  const expectedBucketCount = rawSeries.length;
  const nonZeroCounts = rawSeries
    .map((p) => p.rowCount)
    .filter((c) => c > 0)
    .sort((a, b) => a - b);
  const presentBucketCount = nonZeroCounts.length;
  const missingBucketCount = expectedBucketCount - presentBucketCount;
  const coveragePct =
    expectedBucketCount === 0
      ? 100
      : Math.round((presentBucketCount / expectedBucketCount) * 1000) / 10;

  // Estatística robusta (mediana + IQR) para quedas/picos de volume
  const quantile = (sorted: number[], q: number) => {
    if (sorted.length === 0) return 0;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };
  const medianBucketVolume = Math.round(quantile(nonZeroCounts, 0.5) * 100) / 100;
  const q25 = quantile(nonZeroCounts, 0.25);
  const q75 = quantile(nonZeroCounts, 0.75);
  const iqr = q75 - q25;

  const canFlagVolume = nonZeroCounts.length >= 4 && medianBucketVolume >= 3;
  const dropThreshold = Math.min(
    medianBucketVolume * 0.35,
    iqr > 0 ? Math.max(1, q25 - 1.5 * iqr) : medianBucketVolume * 0.35
  );
  const spikeThreshold = Math.max(
    medianBucketVolume * 2.5,
    iqr > 0 ? q75 + 1.5 * iqr : medianBucketVolume * 2.5
  );

  const volumeAnomalies: TemporalVolumeAnomaly[] = [];
  const series: TemporalBucketPoint[] = rawSeries.map((pt) => {
    if (pt.rowCount === 0) {
      return { ...pt, status: 'gap' };
    }
    if (canFlagVolume && pt.rowCount <= dropThreshold) {
      volumeAnomalies.push({
        bucketLabel: pt.bucketLabel,
        rowCount: pt.rowCount,
        expectedMedian: medianBucketVolume,
        ratioToMedian: Math.round((pt.rowCount / medianBucketVolume) * 100) / 100,
        kind: 'volume_drop',
        investigationSql: `-- Investigar queda de volume no período ${pt.bucketLabel}\nSELECT *\nFROM ${safeTable}\nWHERE strftime(date_trunc('${spec.truncUnit}', ${tsExpr}), '${spec.strftimeFmt}') = '${pt.bucketLabel}'\nLIMIT 200;`,
      });
      return { ...pt, status: 'volume_drop' };
    }
    if (canFlagVolume && pt.rowCount >= spikeThreshold) {
      volumeAnomalies.push({
        bucketLabel: pt.bucketLabel,
        rowCount: pt.rowCount,
        expectedMedian: medianBucketVolume,
        ratioToMedian: Math.round((pt.rowCount / medianBucketVolume) * 100) / 100,
        kind: 'volume_spike',
        investigationSql: `-- Investigar pico de volume no período ${pt.bucketLabel}\nSELECT *\nFROM ${safeTable}\nWHERE strftime(date_trunc('${spec.truncUnit}', ${tsExpr}), '${spec.strftimeFmt}') = '${pt.bucketLabel}'\nLIMIT 200;`,
      });
      return { ...pt, status: 'volume_spike' };
    }
    return { ...pt, status: 'ok' };
  });

  // 5) Consolida buracos consecutivos (gap runs)
  const gaps: TemporalGapRange[] = [];
  let runStart: string | null = null;
  let runEnd: string | null = null;
  let runLen = 0;

  const flushGap = () => {
    if (runStart && runEnd && runLen > 0) {
      gaps.push({
        startBucket: runStart,
        endBucket: runEnd,
        missingBucketCount: runLen,
        investigationSql: `-- Registros imediatamente antes e depois do buraco [${runStart} .. ${runEnd}]\nSELECT strftime(date_trunc('${spec.truncUnit}', ${tsExpr}), '${spec.strftimeFmt}') AS periodo, COUNT(*) AS linhas\nFROM ${safeTable}\nWHERE ${tsExpr} IS NOT NULL\nGROUP BY 1\nORDER BY 1 ASC;`,
      });
    }
    runStart = null;
    runEnd = null;
    runLen = 0;
  };

  for (const pt of series) {
    if (pt.status === 'gap') {
      if (!runStart) runStart = pt.bucketLabel;
      runEnd = pt.bucketLabel;
      runLen += 1;
    } else {
      flushGap();
    }
  }
  flushGap();

  // 6) Cobertura por grupo (quando groupByColumn informada)
  const groupCoverages: TemporalGroupCoverage[] = [];
  if (groupByColumn && expectedBucketCount > 0) {
    const qGroup = quoteSqlIdentifier(groupByColumn);
    const grpRes = await engine.executeQuery(`
      WITH _valid AS (
        SELECT
          COALESCE(CAST(${qGroup} AS VARCHAR), '(NULL)') AS grp,
          date_trunc('${spec.truncUnit}', ${tsExpr}) AS _bucket
        FROM ${safeTable}
        WHERE ${tsExpr} IS NOT NULL
          AND NOT (
            CAST(${tsExpr} AS DATE) IN (DATE '0001-01-01', DATE '1900-01-01', DATE '1970-01-01', DATE '2099-12-31', DATE '9999-12-31')
            OR EXTRACT(YEAR FROM ${tsExpr}) < 1920
            OR EXTRACT(YEAR FROM ${tsExpr}) >= 2090
          )
          AND ${tsExpr} <= CURRENT_TIMESTAMP
      )
      SELECT
        grp,
        COUNT(*) AS row_cnt,
        COUNT(DISTINCT _bucket) AS present_buckets
      FROM _valid
      GROUP BY 1
      ORDER BY present_buckets ASC, row_cnt DESC
      LIMIT 25;
    `);
    for (const r of grpRes.rows) {
      const present = Math.min(expectedBucketCount, toSafeNumber(r.present_buckets));
      const missing = Math.max(0, expectedBucketCount - present);
      groupCoverages.push({
        groupValue: String(r.grp ?? ''),
        rowCount: toSafeNumber(r.row_cnt),
        presentBuckets: present,
        expectedBuckets: expectedBucketCount,
        missingBuckets: missing,
        coveragePct: Math.round((present / expectedBucketCount) * 1000) / 10,
      });
    }
  }

  const hasFail =
    missingBucketCount > 0 ||
    futureDateCount > 0 ||
    sentinelTotalCount > 0 ||
    unparseableDateCount > 0;
  const hasWarn = volumeAnomalies.length > 0 || nullDateCount > 0;

  return {
    tableName,
    dateColumn,
    granularity,
    granularityAutoInferred,
    groupByColumn,
    totalRows,
    nullDateCount,
    unparseableDateCount,
    validRowCount,
    minValidDate,
    maxValidDate,
    expectedBucketCount,
    presentBucketCount,
    missingBucketCount,
    coveragePct,
    windowTruncated,
    freshnessLagHours,
    freshnessLagDays,
    futureDateCount,
    futureDateSql,
    sentinelDates,
    sentinelTotalCount,
    sentinelSql,
    medianBucketVolume,
    gaps,
    volumeAnomalies,
    series,
    groupCoverages,
    overallStatus: hasFail ? 'fail' : hasWarn ? 'warn' : 'pass',
    executionTimeMs: performance.now() - startedAt,
  };
}
