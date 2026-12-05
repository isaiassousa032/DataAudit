import type { DataEngine } from '@/core/engine/types';
import { escapeSqlString, quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  ColumnProfile,
  DuplicateGroupSample,
  GrainCandidate,
  GrainDiscoveryReport,
  ManualGrainTestResult,
  ProfilingStats,
} from '@/core/types';
import { looksLikeIdentifierColumn } from './profilingEngine';
import { formatTableTarget } from './sqlHelpers';

async function countDuplicateGroups(
  engine: DataEngine,
  tableName: string,
  columns: string[]
): Promise<number> {
  const safeTable = formatTableTarget(tableName);
  const safeCols = columns.map(quoteSqlIdentifier).join(', ');
  const res = await engine.executeQuery(
    `SELECT COUNT(*) AS dup_groups FROM (
       SELECT ${safeCols}
       FROM ${safeTable}
       GROUP BY ${safeCols}
       HAVING COUNT(*) > 1
     ) AS __dup_sub;`,
    { maxRows: 1, timeoutMs: 12000 }
  );
  return Number(res.rows[0]?.dup_groups ?? 0);
}

function scoreColumnForCompositeGrain(col: ColumnProfile): number {
  let score = col.distinctRatio * 50;
  if (looksLikeIdentifierColumn(col.columnName)) score += 40;
  if (col.logicalType === 'timestamp' || col.logicalType === 'date') score += 18;
  if (col.logicalType === 'string' && col.distinctRatio > 0.05) score += 10;
  return score;
}

/**
 * Auto-descoberta determinística de chaves candidatas (simples e compostas 2–3 colunas)
 * com poda inteligente de cardinalidade e garantia de minimalidade.
 */
export async function discoverTableGrain(
  engine: DataEngine,
  tableName: string,
  profile: ProfilingStats,
  options?: { maxCompositePool?: number; alwaysSearchComposite?: boolean }
): Promise<GrainDiscoveryReport> {
  const startedAt = performance.now();
  const totalRows = profile.rowCount;
  const confirmedKeys: GrainCandidate[] = [];
  const nearMissKeys: GrainCandidate[] = [];
  let testedCombinationsCount = 0;

  if (totalRows === 0) {
    return {
      totalRows: 0,
      confirmedKeys: [],
      nearMissKeys: [],
      testedCombinationsCount: 0,
      executionTimeMs: 0,
    };
  }

  // 1. Chaves simples (já calculadas no Profiling exato!)
  const confirmedSingleCols = new Set<string>();
  for (const col of profile.columns) {
    testedCombinationsCount += 1;
    if (col.nullCount === 0 && col.distinctCount === totalRows) {
      confirmedSingleCols.add(col.columnName);
      confirmedKeys.push({
        columns: [col.columnName],
        kind: 'single',
        isUnique: true,
        isMinimal: true,
        nullKeyRows: 0,
        duplicateGroupCount: 0,
        distinctRatio: 1,
        confidence: 'confirmed_pk',
      });
    } else if (
      col.distinctCount > 1 &&
      col.nullPercentage <= 5 &&
      (looksLikeIdentifierColumn(col.columnName) || col.distinctRatio >= 0.75)
    ) {
      const dupGroups = await countDuplicateGroups(engine, tableName, [col.columnName]);
      nearMissKeys.push({
        columns: [col.columnName],
        kind: 'single',
        isUnique: false,
        isMinimal: true,
        nullKeyRows: col.nullCount,
        duplicateGroupCount: dupGroups,
        distinctRatio: col.distinctRatio,
        confidence: 'near_miss_pk',
      });
    }
  }

  // 2. Chaves compostas (2 e 3 colunas) quando não há PK simples (ou sob demanda)
  if (confirmedKeys.length === 0 || options?.alwaysSearchComposite) {
    const maxPool = options?.maxCompositePool ?? 8;
    const candidatePool = profile.columns
      .filter(
        (c) =>
          !confirmedSingleCols.has(c.columnName) &&
          c.nullCount === 0 &&
          c.distinctCount > 1 &&
          c.logicalType !== 'boolean'
      )
      .sort((a, b) => scoreColumnForCompositeGrain(b) - scoreColumnForCompositeGrain(a))
      .slice(0, maxPool);

    const confirmedPairs: Array<[string, string]> = [];

    // 2A. Combinações de 2 colunas
    for (let i = 0; i < candidatePool.length; i += 1) {
      for (let j = i + 1; j < candidatePool.length; j += 1) {
        const colA = candidatePool[i];
        const colB = candidatePool[j];
        // Poda matemática: se product(distinct) < totalRows, é impossível ser única!
        if (colA.distinctCount * colB.distinctCount < totalRows) {
          continue;
        }
        testedCombinationsCount += 1;
        const dupGroups = await countDuplicateGroups(engine, tableName, [
          colA.columnName,
          colB.columnName,
        ]);
        if (dupGroups === 0) {
          confirmedPairs.push([colA.columnName, colB.columnName]);
          confirmedKeys.push({
            columns: [colA.columnName, colB.columnName],
            kind: 'composite',
            isUnique: true,
            isMinimal: true,
            nullKeyRows: 0,
            duplicateGroupCount: 0,
            distinctRatio: 1,
            confidence: 'confirmed_pk',
          });
          if (confirmedKeys.length >= 5) break;
        }
      }
      if (confirmedKeys.length >= 5) break;
    }

    // 2B. Combinações de 3 colunas (somente se ainda não encontrou nenhuma chave única)
    if (confirmedKeys.length === 0 && candidatePool.length >= 3) {
      let tripleChecks = 0;
      const maxTripleChecks = 15;
      const topForTriples = candidatePool.slice(0, 6);

      for (let i = 0; i < topForTriples.length && tripleChecks < maxTripleChecks; i += 1) {
        for (let j = i + 1; j < topForTriples.length && tripleChecks < maxTripleChecks; j += 1) {
          for (let k = j + 1; k < topForTriples.length && tripleChecks < maxTripleChecks; k += 1) {
            const c1 = topForTriples[i];
            const c2 = topForTriples[j];
            const c3 = topForTriples[k];
            const triple = [c1.columnName, c2.columnName, c3.columnName];

            // Minimalidade: não testa superconjunto de par já confirmado
            const containsPair = confirmedPairs.some(
              ([a, b]) => triple.includes(a) && triple.includes(b)
            );
            if (containsPair) continue;
            if (c1.distinctCount * c2.distinctCount * c3.distinctCount < totalRows) continue;

            tripleChecks += 1;
            testedCombinationsCount += 1;
            const dupGroups = await countDuplicateGroups(engine, tableName, triple);
            if (dupGroups === 0) {
              confirmedKeys.push({
                columns: triple,
                kind: 'composite',
                isUnique: true,
                isMinimal: true,
                nullKeyRows: 0,
                duplicateGroupCount: 0,
                distinctRatio: 1,
                confidence: 'confirmed_pk',
              });
              break;
            }
          }
          if (confirmedKeys.length >= 3) break;
        }
        if (confirmedKeys.length >= 3) break;
      }
    }
  }

  nearMissKeys.sort((a, b) => b.distinctRatio - a.distinctRatio);

  return {
    totalRows,
    confirmedKeys,
    nearMissKeys: nearMissKeys.slice(0, 6),
    testedCombinationsCount,
    executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

/**
 * Valida manualmente qualquer hipótese de chave primária (simples ou composta),
 * retornando grupos duplicados, linhas conflitantes completas, nulos na chave
 * e verificação de minimalidade (colunas redundantes).
 */
export async function testGrainHypothesis(
  engine: DataEngine,
  tableName: string,
  selectedColumns: string[]
): Promise<ManualGrainTestResult> {
  const safeTable = formatTableTarget(tableName);

  if (selectedColumns.length === 0) {
    return {
      tableName,
      selectedColumns: [],
      passed: false,
      uniquenessPassed: false,
      nullCheckPassed: false,
      minimalityPassed: false,
      totalTableRows: 0,
      nullKeyRowCount: 0,
      duplicateGroupCount: 0,
      duplicateGroups: [],
      conflictingSampleRows: [],
      nullSampleRows: [],
      redundantColumns: [],
      summaryMessage: 'Selecione ao menos uma coluna para testar como chave primária.',
      investigationSql: '',
    };
  }

  const safeCols = selectedColumns.map(quoteSqlIdentifier).join(', ');
  const nullWhere = selectedColumns.map((c) => `${quoteSqlIdentifier(c)} IS NULL`).join(' OR ');
  const investigationSql = `SELECT ${safeCols}, COUNT(*) AS duplicate_count\nFROM ${safeTable}\nGROUP BY ${safeCols}\nHAVING COUNT(*) > 1\nORDER BY duplicate_count DESC\nLIMIT 50;`;

  const totalRes = await engine.executeQuery(`SELECT COUNT(*) AS cnt FROM ${safeTable};`, {
    maxRows: 1,
  });
  const nullRes = await engine.executeQuery(
    `SELECT COUNT(*) AS null_rows FROM ${safeTable} WHERE ${nullWhere};`,
    { maxRows: 1 }
  );

  const totalTableRows = Number(totalRes.rows[0]?.cnt ?? 0);
  const nullKeyRowCount = Number(nullRes.rows[0]?.null_rows ?? 0);
  const nullCheckPassed = nullKeyRowCount === 0;

  let nullSampleRows: Record<string, unknown>[] = [];
  if (!nullCheckPassed) {
    const sampleRes = await engine.executeQuery(
      `SELECT * FROM ${safeTable} WHERE ${nullWhere} LIMIT 8;`,
      { maxRows: 8 }
    );
    nullSampleRows = sampleRes.rows;
  }

  const duplicateGroupCount = await countDuplicateGroups(engine, tableName, selectedColumns);
  const dupSampleRes = await engine.executeQuery(
    `SELECT ${safeCols}, COUNT(*) AS "__dup_count"
     FROM ${safeTable}
     GROUP BY ${safeCols}
     HAVING COUNT(*) > 1
     ORDER BY "__dup_count" DESC, ${safeCols} ASC
     LIMIT 15;`,
    { maxRows: 15 }
  );

  const duplicateGroups: DuplicateGroupSample[] = dupSampleRes.rows.map((row) => {
    const keyValues: Record<string, unknown> = {};
    for (const col of selectedColumns) {
      keyValues[col] = row[col];
    }
    return {
      keyValues,
      occurrenceCount: Number(row['__dup_count'] ?? 0),
    };
  });

  const uniquenessPassed = duplicateGroupCount === 0;
  let conflictingSampleRows: Record<string, unknown>[] = [];

  if (!uniquenessPassed && duplicateGroups.length > 0) {
    const firstConflict = duplicateGroups[0].keyValues;
    const predicates = selectedColumns.map((col) => {
      const val = firstConflict[col];
      if (val === null || val === undefined) {
        return `${quoteSqlIdentifier(col)} IS NULL`;
      }
      return `CAST(${quoteSqlIdentifier(col)} AS VARCHAR) = ${escapeSqlString(String(val))}`;
    });

    const conflictRowsRes = await engine.executeQuery(
      `SELECT * FROM ${safeTable} WHERE ${predicates.join(' AND ')} LIMIT 10;`,
      { maxRows: 10 }
    );
    conflictingSampleRows = conflictRowsRes.rows;
  }

  // Verificação de minimalidade (Superchave vs Chave Mínima)
  const redundantColumns: string[] = [];
  if (uniquenessPassed && nullCheckPassed && selectedColumns.length > 1) {
    for (const colToDrop of selectedColumns) {
      const subset = selectedColumns.filter((c) => c !== colToDrop);
      const subsetDups = await countDuplicateGroups(engine, tableName, subset);
      if (subsetDups === 0) {
        redundantColumns.push(colToDrop);
      }
    }
  }

  const minimalityPassed = redundantColumns.length === 0;
  const passed = uniquenessPassed && nullCheckPassed && minimalityPassed;

  let summaryMessage: string;
  if (passed) {
    summaryMessage = `Grão confirmado! (${selectedColumns.join(', ')}) é chave primária mínima válida sem nulos nem duplicatas nas ${totalTableRows.toLocaleString('pt-BR')} linhas.`;
  } else if (!uniquenessPassed) {
    summaryMessage = `Unicidade reprovada: ${duplicateGroupCount.toLocaleString('pt-BR')} chave(s) duplicada(s) encontrada(s) para (${selectedColumns.join(', ')}).`;
  } else if (!nullCheckPassed) {
    summaryMessage = `Chave contém ${nullKeyRowCount.toLocaleString('pt-BR')} linha(s) com NULL — inválida como Primary Key.`;
  } else {
    summaryMessage = `Superchave válida, porém não mínima: coluna(s) redundante(s) (${redundantColumns.join(', ')}) podem ser removidas sem perder unicidade.`;
  }

  return {
    tableName,
    selectedColumns,
    passed,
    uniquenessPassed,
    nullCheckPassed,
    minimalityPassed,
    totalTableRows,
    nullKeyRowCount,
    duplicateGroupCount,
    duplicateGroups,
    conflictingSampleRows,
    nullSampleRows,
    redundantColumns,
    summaryMessage,
    investigationSql,
  };
}
