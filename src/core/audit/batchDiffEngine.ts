import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  BatchDiffReport,
  ColumnChangeStat,
  KeyBasedDiffResult,
  ModifiedRecordSample,
  SchemaDriftReport,
} from '@/core/types';
import { analyzeSchemaDrift, isNumericDuckType } from './schemaDriftEngine';
import { formatTableTarget } from './sqlHelpers';

export interface BatchDiffOptions {
  /** Colunas de chave primária (opcional). Quando informadas, executa também Diff orientado por chave. */
  keyColumns?: string[];
  /** Quando true (padrão), normaliza colunas com drift de tipo via CAST seguro para permitir EXCEPT ALL sem erro. */
  normalizeDriftedTypes?: boolean;
  /** Limite máximo de linhas amostradas por categoria (contagens permanecem 100% exatas). */
  sampleLimit?: number;
  /** Reaproveita SchemaDriftReport já calculado se disponível. */
  existingDriftReport?: SchemaDriftReport;
}

function buildNormalizedColExpr(
  colRef: string,
  sourceType: string,
  targetType: string,
  requiresCast: boolean,
  normalizeDriftedTypes: boolean
): string {
  if (!requiresCast || !normalizeDriftedTypes) {
    return colRef;
  }
  if (isNumericDuckType(sourceType) && isNumericDuckType(targetType)) {
    return `CAST(${colRef} AS DOUBLE)`;
  }
  return `CAST(${colRef} AS VARCHAR)`;
}

function toSafeNumber(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Executa Diff determinístico entre duas tabelas/lotes no DuckDB:
 * 1) Multiset Exact Diff (`A EXCEPT ALL B` e `B EXCEPT ALL A`) sobre colunas compartilhadas.
 * 2) Opcionalmente, Key-Based Record Diff (`FULL OUTER JOIN` pela PK) classificando
 *    Inseridos, Removidos e Modificados com frequência de alteração por coluna e Antes → Depois.
 */
export async function runBatchDiff(
  engine: DataEngine,
  sourceTable: string,
  targetTable: string,
  options?: BatchDiffOptions
): Promise<BatchDiffReport> {
  const startedAt = performance.now();
  const sampleLimit = options?.sampleLimit ?? 50;
  const normalizeDriftedTypes = options?.normalizeDriftedTypes ?? true;

  const drift =
    options?.existingDriftReport ?? (await analyzeSchemaDrift(engine, sourceTable, targetTable));

  const srcRef = formatTableTarget(sourceTable);
  const dstRef = formatTableTarget(targetTable);

  const [srcCntRes, dstCntRes] = await Promise.all([
    engine.executeQuery(`SELECT COUNT(*) AS cnt FROM ${srcRef};`),
    engine.executeQuery(`SELECT COUNT(*) AS cnt FROM ${dstRef};`),
  ]);

  const sourceRowCount = toSafeNumber(srcCntRes.rows[0]?.cnt);
  const targetRowCount = toSafeNumber(dstCntRes.rows[0]?.cnt);

  const shared = drift.sharedColumns;
  const comparedColumns = shared.map((c) => c.columnName);
  const typesNormalized = normalizeDriftedTypes && shared.some((c) => c.requiresCast);

  if (shared.length === 0) {
    return {
      sourceTable,
      targetTable,
      sourceRowCount,
      targetRowCount,
      comparedColumns: [],
      typesNormalized: false,
      onlyInSourceCount: sourceRowCount,
      onlyInTargetCount: targetRowCount,
      onlyInSourceSamples: [],
      onlyInTargetSamples: [],
      isIdentical: sourceRowCount === 0 && targetRowCount === 0,
      exceptAllSql: '-- Nenhuma coluna compartilhada entre origem e destino para executar EXCEPT ALL.',
      executionTimeMs: performance.now() - startedAt,
    };
  }

  const projectionSql = shared
    .map((c) => {
      const q = quoteSqlIdentifier(c.columnName);
      const expr = buildNormalizedColExpr(
        q,
        c.sourceType,
        c.targetType,
        c.requiresCast,
        normalizeDriftedTypes
      );
      return expr === q ? q : `${expr} AS ${q}`;
    })
    .join(', ');

  const srcSelect = `SELECT ${projectionSql} FROM ${srcRef}`;
  const dstSelect = `SELECT ${projectionSql} FROM ${dstRef}`;

  const [onlySrcCntRes, onlyDstCntRes, onlySrcSampleRes, onlyDstSampleRes] = await Promise.all([
    engine.executeQuery(
      `SELECT COUNT(*) AS cnt FROM ((${srcSelect}) EXCEPT ALL (${dstSelect})) AS _d;`
    ),
    engine.executeQuery(
      `SELECT COUNT(*) AS cnt FROM ((${dstSelect}) EXCEPT ALL (${srcSelect})) AS _d;`
    ),
    engine.executeQuery(
      `(${srcSelect}) EXCEPT ALL (${dstSelect}) LIMIT ${sampleLimit};`,
      { maxRows: sampleLimit }
    ),
    engine.executeQuery(
      `(${dstSelect}) EXCEPT ALL (${srcSelect}) LIMIT ${sampleLimit};`,
      { maxRows: sampleLimit }
    ),
  ]);

  const onlyInSourceCount = toSafeNumber(onlySrcCntRes.rows[0]?.cnt);
  const onlyInTargetCount = toSafeNumber(onlyDstCntRes.rows[0]?.cnt);

  const exceptAllSql = `-- Linhas presentes na Origem (${sourceTable}) e ausentes/alteradas no Destino (${targetTable})
(${srcSelect})
EXCEPT ALL
(${dstSelect})
LIMIT 200;`;

  // Opcional: Key-Based Record Diff
  let keyDiff: KeyBasedDiffResult | undefined;
  const requestedKeys = (options?.keyColumns ?? []).filter((k) =>
    shared.some((c) => c.columnName === k)
  );

  if (requestedKeys.length > 0) {
    keyDiff = await runKeyBasedDiff(
      engine,
      sourceTable,
      targetTable,
      shared,
      requestedKeys,
      normalizeDriftedTypes,
      sampleLimit
    );
  }

  return {
    sourceTable,
    targetTable,
    sourceRowCount,
    targetRowCount,
    comparedColumns,
    typesNormalized,
    onlyInSourceCount,
    onlyInTargetCount,
    onlyInSourceSamples: onlySrcSampleRes.rows,
    onlyInTargetSamples: onlyDstSampleRes.rows,
    isIdentical: onlyInSourceCount === 0 && onlyInTargetCount === 0 && !drift.isBreaking,
    exceptAllSql,
    keyDiff,
    executionTimeMs: performance.now() - startedAt,
  };
}

async function runKeyBasedDiff(
  engine: DataEngine,
  sourceTable: string,
  targetTable: string,
  shared: SchemaDriftReport['sharedColumns'],
  keyColumns: string[],
  normalizeDriftedTypes: boolean,
  sampleLimit: number
): Promise<KeyBasedDiffResult> {
  const srcRef = formatTableTarget(sourceTable);
  const dstRef = formatTableTarget(targetTable);
  const keySet = new Set(keyColumns);
  const valueCols = shared.filter((c) => !keySet.has(c.columnName));

  const keyListSql = keyColumns.map((k) => quoteSqlIdentifier(k)).join(', ');

  // 1) Checa unicidade da chave em origem e destino
  const [srcDupRes, dstDupRes] = await Promise.all([
    engine.executeQuery(
      `SELECT COUNT(*) AS dup_groups FROM (SELECT ${keyListSql} FROM ${srcRef} GROUP BY ${keyListSql} HAVING COUNT(*) > 1) AS _g;`
    ),
    engine.executeQuery(
      `SELECT COUNT(*) AS dup_groups FROM (SELECT ${keyListSql} FROM ${dstRef} GROUP BY ${keyListSql} HAVING COUNT(*) > 1) AS _g;`
    ),
  ]);

  const sourceDuplicateKeyGroups = toSafeNumber(srcDupRes.rows[0]?.dup_groups);
  const targetDuplicateKeyGroups = toSafeNumber(dstDupRes.rows[0]?.dup_groups);

  // 2) Normaliza projeções em CTEs dedupadas por ROW_NUMBER (se houver duplicata, preserva determinismo sem explosão cartesiana)
  const buildCteProj = (alias: string) =>
    shared
      .map((c) => {
        const q = quoteSqlIdentifier(c.columnName);
        const expr = buildNormalizedColExpr(
          `${alias}.${q}`,
          c.sourceType,
          c.targetType,
          c.requiresCast,
          normalizeDriftedTypes
        );
        return `${expr} AS ${q}`;
      })
      .join(', ');

  const srcCteSql =
    sourceDuplicateKeyGroups > 0
      ? `SELECT ${buildCteProj('_s')} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${keyListSql}) AS __da_rn FROM ${srcRef}) _s WHERE _s.__da_rn = 1`
      : `SELECT ${buildCteProj('_s')} FROM ${srcRef} _s`;

  const dstCteSql =
    targetDuplicateKeyGroups > 0
      ? `SELECT ${buildCteProj('_d')} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${keyListSql}) AS __da_rn FROM ${dstRef}) _d WHERE _d.__da_rn = 1`
      : `SELECT ${buildCteProj('_d')} FROM ${dstRef} _d`;

  const joinCond = keyColumns
    .map((k) => {
      const q = quoteSqlIdentifier(k);
      return `a.${q} IS NOT DISTINCT FROM b.${q}`;
    })
    .join(' AND ');

  const srcPresent = keyColumns.map((k) => `a.${quoteSqlIdentifier(k)} IS NOT NULL`).join(' AND ');
  const dstPresent = keyColumns.map((k) => `b.${quoteSqlIdentifier(k)} IS NOT NULL`).join(' AND ');
  const srcAbsent = keyColumns.map((k) => `a.${quoteSqlIdentifier(k)} IS NULL`).join(' AND ');
  const dstAbsent = keyColumns.map((k) => `b.${quoteSqlIdentifier(k)} IS NULL`).join(' AND ');

  const anyColChangedCond =
    valueCols.length > 0
      ? valueCols
          .map((c) => {
            const q = quoteSqlIdentifier(c.columnName);
            return `a.${q} IS DISTINCT FROM b.${q}`;
          })
          .join(' OR ')
      : 'FALSE';

  const perColCountSelects = valueCols
    .map((c, idx) => {
      const q = quoteSqlIdentifier(c.columnName);
      return `COUNT(*) FILTER (WHERE (${srcPresent}) AND (${dstPresent}) AND (a.${q} IS DISTINCT FROM b.${q})) AS col_chg_${idx}`;
    })
    .join(',\n        ');

  // 3) Passada única de contagens + frequência por coluna
  const summarySql = `
    WITH _src AS (${srcCteSql}),
         _dst AS (${dstCteSql})
    SELECT
      COUNT(*) FILTER (WHERE (${srcAbsent}) AND (${dstPresent})) AS inserted_cnt,
      COUNT(*) FILTER (WHERE (${srcPresent}) AND (${dstAbsent})) AS removed_cnt,
      COUNT(*) FILTER (WHERE (${srcPresent}) AND (${dstPresent}) AND (${anyColChangedCond})) AS modified_cnt,
      COUNT(*) FILTER (WHERE (${srcPresent}) AND (${dstPresent}) AND NOT (${anyColChangedCond})) AS unchanged_cnt
      ${perColCountSelects ? `, ${perColCountSelects}` : ''}
    FROM _src a
    FULL OUTER JOIN _dst b ON ${joinCond};
  `;

  const summaryRes = await engine.executeQuery(summarySql);
  const row0 = summaryRes.rows[0] ?? {};

  const insertedCount = toSafeNumber(row0.inserted_cnt);
  const removedCount = toSafeNumber(row0.removed_cnt);
  const modifiedCount = toSafeNumber(row0.modified_cnt);
  const unchangedCount = toSafeNumber(row0.unchanged_cnt);

  const matchedTotal = Math.max(1, modifiedCount + unchangedCount);
  const columnChangeStats: ColumnChangeStat[] = valueCols
    .map((c, idx) => {
      const changedRowCount = toSafeNumber(row0[`col_chg_${idx}`]);
      return {
        columnName: c.columnName,
        changedRowCount,
        changedRatio: changedRowCount / matchedTotal,
      };
    })
    .filter((s) => s.changedRowCount > 0)
    .sort((a, b) => b.changedRowCount - a.changedRowCount);

  // 4) Amostras de inseridos, removidos e modificados (Antes → Depois)
  const insertedSamplesPromise =
    insertedCount > 0
      ? engine.executeQuery(
          `WITH _src AS (${srcCteSql}), _dst AS (${dstCteSql})
           SELECT b.* FROM _dst b LEFT JOIN _src a ON ${joinCond}
           WHERE ${srcAbsent}
           LIMIT ${sampleLimit};`,
          { maxRows: sampleLimit }
        )
      : Promise.resolve(null);

  const removedSamplesPromise =
    removedCount > 0
      ? engine.executeQuery(
          `WITH _src AS (${srcCteSql}), _dst AS (${dstCteSql})
           SELECT a.* FROM _src a LEFT JOIN _dst b ON ${joinCond}
           WHERE ${dstAbsent}
           LIMIT ${sampleLimit};`,
          { maxRows: sampleLimit }
        )
      : Promise.resolve(null);

  const modSelectCols: string[] = [];
  for (let i = 0; i < keyColumns.length; i++) {
    const q = quoteSqlIdentifier(keyColumns[i]);
    modSelectCols.push(`a.${q} AS __k_${i}`);
  }
  for (let i = 0; i < valueCols.length; i++) {
    const q = quoteSqlIdentifier(valueCols[i].columnName);
    modSelectCols.push(`a.${q} AS __a_${i}`, `b.${q} AS __b_${i}`);
  }

  const modifiedSamplesPromise =
    modifiedCount > 0 && valueCols.length > 0
      ? engine.executeQuery(
          `WITH _src AS (${srcCteSql}), _dst AS (${dstCteSql})
           SELECT ${modSelectCols.join(', ')}
           FROM _src a
           INNER JOIN _dst b ON ${joinCond}
           WHERE ${anyColChangedCond}
           LIMIT ${sampleLimit};`,
          { maxRows: sampleLimit }
        )
      : Promise.resolve(null);

  const [insRes, remRes, modRes] = await Promise.all([
    insertedSamplesPromise,
    removedSamplesPromise,
    modifiedSamplesPromise,
  ]);

  const modifiedSamples: ModifiedRecordSample[] = (modRes?.rows ?? []).map((r) => {
    const keyValues: Record<string, unknown> = {};
    for (let i = 0; i < keyColumns.length; i++) {
      keyValues[keyColumns[i]] = r[`__k_${i}`];
    }
    const changes: ModifiedRecordSample['changes'] = [];
    for (let i = 0; i < valueCols.length; i++) {
      const before = r[`__a_${i}`];
      const after = r[`__b_${i}`];
      const same =
        before === after ||
        (before !== null &&
          after !== null &&
          before !== undefined &&
          after !== undefined &&
          String(before) === String(after));
      if (!same) {
        changes.push({
          columnName: valueCols[i].columnName,
          before,
          after,
        });
      }
    }
    return { keyValues, changes };
  });

  const investigationCols = valueCols
    .slice(0, 6)
    .map((c) => {
      const q = quoteSqlIdentifier(c.columnName);
      return `a.${q} AS ${quoteSqlIdentifier(`${c.columnName}_antes`)}, b.${q} AS ${quoteSqlIdentifier(`${c.columnName}_depois`)}`;
    })
    .join(',\n  ');

  const investigationSql = `-- Registros modificados entre ${sourceTable} (a) e ${targetTable} (b) pela chave (${keyColumns.join(', ')})
WITH _src AS (${srcCteSql}),
     _dst AS (${dstCteSql})
SELECT
  ${keyColumns.map((k) => `a.${quoteSqlIdentifier(k)}`).join(', ')}${investigationCols ? `,\n  ${investigationCols}` : ''}
FROM _src a
INNER JOIN _dst b ON ${joinCond}
WHERE ${anyColChangedCond}
LIMIT 200;`;

  return {
    keyColumns,
    sourceHasDuplicateKeys: sourceDuplicateKeyGroups > 0,
    targetHasDuplicateKeys: targetDuplicateKeyGroups > 0,
    sourceDuplicateKeyGroups,
    targetDuplicateKeyGroups,
    insertedCount,
    removedCount,
    modifiedCount,
    unchangedCount,
    columnChangeStats,
    insertedSamples: insRes?.rows ?? [],
    removedSamples: remRes?.rows ?? [],
    modifiedSamples,
    investigationSql,
  };
}
