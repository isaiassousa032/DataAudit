import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  FkRuntimeCheckResult,
  ModelTable,
  SchemaModelGraph,
  SchemaModelLintFinding,
  SchemaModelLintReport,
} from '@/core/types';
import { classifySchemaTypeChange } from './schemaDriftEngine';
import { formatTableTarget } from './sqlHelpers';

function isSnakeCase(name: string): boolean {
  const base = name.split('.').pop() ?? name;
  return /^[a-z][a-z0-9_]*$/.test(base);
}

function isCamelOrPascalCase(name: string): boolean {
  const base = name.split('.').pop() ?? name;
  return /[A-Z]/.test(base) && !base.includes('_');
}

/**
 * Executa as 10 regras determinísticas de auditoria de modelagem ER / Star Schema
 * sobre um `SchemaModelGraph` (proveniente da sessão DuckDB, SQL DDL ou DBML).
 */
export function lintSchemaModel(graph: SchemaModelGraph): SchemaModelLintReport {
  const startedAt = performance.now();
  const findings: SchemaModelLintFinding[] = [];
  const tableMap = new Map<string, ModelTable>(graph.tables.map((t) => [t.name, t]));

  const outRels = new Map<string, typeof graph.relationships>();
  const inRels = new Map<string, typeof graph.relationships>();
  for (const t of graph.tables) {
    outRels.set(t.name, []);
    inRels.set(t.name, []);
  }
  for (const r of graph.relationships) {
    outRels.get(r.fromTable)?.push(r);
    inRels.get(r.toTable)?.push(r);
  }

  // 1) MISSING_PRIMARY_KEY
  for (const tbl of graph.tables) {
    if (!tbl.columns.some((c) => c.isPrimaryKey)) {
      findings.push({
        id: `pk_${tbl.name}`,
        ruleId: 'MISSING_PRIMARY_KEY',
        severity: 'fail',
        title: `Tabela sem Primary Key: ${tbl.name}`,
        detail: `Nenhuma coluna marcada ou inferida como PK/Surrogate Key em "${tbl.name}".`,
        recommendation:
          'Defina uma chave primária explícita (ou surrogate key *_sk) para garantir integridade de grão e evitar fan-out em JOINs.',
        affectedTables: [tbl.name],
        affectedRelationshipIds: [],
      });
    }
  }

  // 2) FACT_TO_FACT_JOIN
  for (const rel of graph.relationships) {
    const fromTbl = tableMap.get(rel.fromTable);
    const toTbl = tableMap.get(rel.toTable);
    if (fromTbl?.role === 'fact' && toTbl?.role === 'fact' && fromTbl.name !== toTbl.name) {
      findings.push({
        id: `f2f_${rel.id}`,
        ruleId: 'FACT_TO_FACT_JOIN',
        severity: 'fail',
        title: `Relacionamento direto Fact → Fact (${rel.fromTable} → ${rel.toTable})`,
        detail: `A tabela fato "${rel.fromTable}" referencia diretamente outra tabela fato "${rel.toTable}" via "${rel.fromColumn}".`,
        recommendation:
          'Relacione tabelas fato através de Dimensões Conformadas compartilhadas ou pré-agregue no grão comum antes do JOIN (drill-across).',
        affectedTables: [rel.fromTable, rel.toTable],
        affectedRelationshipIds: [rel.id],
      });
    }
  }

  // 3) SNOWFLAKE_DEPTH (Fact -> Dim -> SubDim -> ... com >= 2 saltos entre dimensões)
  for (const tbl of graph.tables) {
    if (tbl.role !== 'fact') continue;
    const queue: Array<{ node: string; depth: number; path: string[]; edgeIds: string[] }> = [
      { node: tbl.name, depth: 0, path: [tbl.name], edgeIds: [] },
    ];
    const reportedChains = new Set<string>();

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.depth >= 3) {
        const sig = cur.path.join('->');
        if (!reportedChains.has(sig)) {
          reportedChains.add(sig);
          findings.push({
            id: `snowflake_${sig}`,
            ruleId: 'SNOWFLAKE_DEPTH',
            severity: 'warn',
            title: `Snowflake profundo (${cur.depth} saltos): ${cur.path.join(' → ')}`,
            detail: `A fato "${tbl.name}" atravessa uma cadeia normalizada de ${cur.depth} níveis de dimensão (${cur.path.join(' → ')}).`,
            recommendation:
              'Desnormalize hierarquias estáveis (ex.: categoria/subcategoria ou cidade/estado/região) na dimensão principal (Star Schema) para acelerar BI e simplificar SQL.',
            affectedTables: cur.path,
            affectedRelationshipIds: cur.edgeIds,
          });
        }
        continue;
      }

      for (const rel of outRels.get(cur.node) ?? []) {
        const nextTbl = tableMap.get(rel.toTable);
        if (!nextTbl || cur.path.includes(nextTbl.name)) continue;
        if (nextTbl.role === 'dimension' || nextTbl.role === 'unknown') {
          queue.push({
            node: nextTbl.name,
            depth: cur.depth + 1,
            path: [...cur.path, nextTbl.name],
            edgeIds: [...cur.edgeIds, rel.id],
          });
        }
      }
    }
  }

  // 4) STRUCTURAL_CHASM_TRAP (hub referenciado por >= 2 tabelas N:1 independentes do tipo fact/unknown)
  for (const hub of graph.tables) {
    const incoming = (inRels.get(hub.name) ?? []).filter((r) => r.cardinality === 'N:1');
    const distinctChildren = Array.from(new Set(incoming.map((r) => r.fromTable)));
    const factChildren = distinctChildren.filter((c) => {
      const role = tableMap.get(c)?.role;
      return role === 'fact';
    });
    if (factChildren.length >= 2) {
      findings.push({
        id: `chasm_${hub.name}`,
        ruleId: 'STRUCTURAL_CHASM_TRAP',
        severity: 'info',
        title: `Risco estrutural de Chasm Trap via hub "${hub.name}"`,
        detail: `${factChildren.length} tabelas fato independentes (${factChildren.join(', ')}) convergem em N:1 para "${hub.name}". Um JOIN direto entre elas pelo hub multiplicará métricas.`,
        recommendation:
          'Documente no catálogo semântico que métricas dessas fatos devem ser pré-agregadas em CTEs separadas (drill-across) antes de cruzar via dimensão compartilhada.',
        affectedTables: [hub.name, ...factChildren],
        affectedRelationshipIds: incoming
          .filter((r) => factChildren.includes(r.fromTable))
          .map((r) => r.id),
      });
    }
  }

  // 5) ORPHAN_TABLE (isolada sem relações quando há >= 2 tabelas)
  if (graph.tables.length >= 2) {
    for (const tbl of graph.tables) {
      const totalDeg = (outRels.get(tbl.name)?.length ?? 0) + (inRels.get(tbl.name)?.length ?? 0);
      if (totalDeg === 0) {
        findings.push({
          id: `orphan_${tbl.name}`,
          ruleId: 'ORPHAN_TABLE',
          severity: 'warn',
          title: `Tabela isolada / órfã: ${tbl.name}`,
          detail: `"${tbl.name}" não possui nenhum relacionamento FK de entrada ou saída com o restante do modelo.`,
          recommendation:
            'Verifique se falta declarar uma Foreign Key/Ref ou se a tabela é um artefato de staging obsoleto.',
          affectedTables: [tbl.name],
          affectedRelationshipIds: [],
        });
      }
    }
  }

  // 6) FK_TYPE_MISMATCH
  for (const rel of graph.relationships) {
    const fromTbl = tableMap.get(rel.fromTable);
    const toTbl = tableMap.get(rel.toTable);
    const fromCol = fromTbl?.columns.find(
      (c) => c.name.toLowerCase() === rel.fromColumn.toLowerCase()
    );
    const toCol = toTbl?.columns.find((c) => c.name.toLowerCase() === rel.toColumn.toLowerCase());
    if (fromCol && toCol) {
      const check = classifySchemaTypeChange(fromCol.type, toCol.type);
      if (check.kind !== 'unchanged') {
        findings.push({
          id: `fktype_${rel.id}`,
          ruleId: 'FK_TYPE_MISMATCH',
          severity: check.isBreaking ? 'fail' : 'warn',
          title: `Tipo divergente na FK: ${rel.fromTable}.${rel.fromColumn} (${fromCol.type}) → ${rel.toTable}.${rel.toColumn} (${toCol.type})`,
          detail: `A chave estrangeira possui tipo "${fromCol.type}" enquanto a chave referenciada usa "${toCol.type}" — pode causar casts implícitos lentos ou falha de match (ex.: zeros à esquerda).`,
          recommendation:
            'Alinhe o tipo de dado exato entre a coluna FK e a PK referenciada na camada Silver/Gold.',
          affectedTables: [rel.fromTable, rel.toTable],
          affectedRelationshipIds: [rel.id],
        });
      }
    }
  }

  // 7) WIDE_FACT_TABLE (> 40 colunas ou muitos atributos textuais livres numa Fact)
  for (const tbl of graph.tables) {
    if (tbl.role !== 'fact') continue;
    const textAttrs = tbl.columns.filter(
      (c) =>
        !c.isPrimaryKey &&
        !c.isForeignKey &&
        /^(VARCHAR|TEXT|STRING|CHAR)/i.test(c.type.trim())
    );
    if (tbl.columns.length > 40 || textAttrs.length >= 6) {
      findings.push({
        id: `wide_${tbl.name}`,
        ruleId: 'WIDE_FACT_TABLE',
        severity: 'warn',
        title: `Tabela Fato monolítica / excesso de atributos descritivos: ${tbl.name}`,
        detail: `"${tbl.name}" possui ${tbl.columns.length} coluna(s) (${textAttrs.length} de texto descritivo) misturadas às métricas numéricas.`,
        recommendation:
          'Extraia atributos textuais repetitivos para Dimensões (ou Junk Dimensions) mantendo a tabela Fato enxuta (chaves + métricas).',
        affectedTables: [tbl.name],
        affectedRelationshipIds: [],
      });
    }
  }

  // 8) PII_IN_FACT_TABLE
  for (const tbl of graph.tables) {
    if (tbl.role !== 'fact') continue;
    const piiCols = tbl.columns.filter((c) => c.isPiiSuspect);
    if (piiCols.length > 0) {
      findings.push({
        id: `pii_fact_${tbl.name}`,
        ruleId: 'PII_IN_FACT_TABLE',
        severity: 'fail',
        title: `Indício de PII dentro de tabela Fato: ${tbl.name}`,
        detail: `Coluna(s) com provável dado pessoal/LGPD diretamente na Fato: ${piiCols.map((c) => c.name).join(', ')}.`,
        recommendation:
          'Mova atributos sensíveis para uma Dimensão isolada com controle de acesso/mascaramento e referencie apenas por chave substituta (surrogate key).',
        affectedTables: [tbl.name],
        affectedRelationshipIds: [],
      });
    }
  }

  // 9) NAMING_CONVENTION_DRIFT
  if (graph.tables.length >= 2) {
    const snakeTables = graph.tables.filter((t) => isSnakeCase(t.name));
    const camelTables = graph.tables.filter((t) => isCamelOrPascalCase(t.name));
    if (snakeTables.length > 0 && camelTables.length > 0) {
      findings.push({
        id: 'naming_mixed_case',
        ruleId: 'NAMING_CONVENTION_DRIFT',
        severity: 'warn',
        title: 'Inconsistência de nomenclatura (snake_case vs. camelCase/PascalCase)',
        detail: `O modelo mistura ${snakeTables.length} tabela(s) em snake_case com ${camelTables.length} em camelCase/PascalCase (${camelTables.map((t) => t.name).join(', ')}).`,
        recommendation:
          'Padronize todas as tabelas e colunas em snake_case minúsculo (ex.: fct_sales, dim_customer) para evitar problemas de case-sensitivity entre engines SQL.',
        affectedTables: camelTables.map((t) => t.name),
        affectedRelationshipIds: [],
      });
    }
  }

  // 10) DUPLICATE_OR_CIRCULAR_REF
  const edgePairSeen = new Map<string, string>();
  for (const rel of graph.relationships) {
    const sig = `${rel.fromTable.toLowerCase()}.${rel.fromColumn.toLowerCase()}->${rel.toTable.toLowerCase()}.${rel.toColumn.toLowerCase()}`;
    if (edgePairSeen.has(sig)) {
      findings.push({
        id: `dup_ref_${rel.id}`,
        ruleId: 'DUPLICATE_OR_CIRCULAR_REF',
        severity: 'warn',
        title: `Relacionamento duplicado: ${rel.fromTable}.${rel.fromColumn} → ${rel.toTable}.${rel.toColumn}`,
        detail: 'A mesma Foreign Key foi declarada mais de uma vez no modelo.',
        recommendation: 'Remova a declaração redundante de constraint/Ref.',
        affectedTables: [rel.fromTable, rel.toTable],
        affectedRelationshipIds: [rel.id],
      });
    } else {
      edgePairSeen.set(sig, rel.id);
    }
  }

  // Detecção de ciclo dirigido (DFS 3 cores)
  const color = new Map<string, 0 | 1 | 2>();
  const cycleTables = new Set<string>();
  const dfs = (u: string) => {
    color.set(u, 1);
    for (const rel of outRels.get(u) ?? []) {
      const v = rel.toTable;
      if (v === u) continue; // self-ref hierárquica opcional não é ciclo multi-tabela
      if (color.get(v) === 1) {
        cycleTables.add(u);
        cycleTables.add(v);
      } else if (!color.get(v)) {
        dfs(v);
      }
    }
    color.set(u, 2);
  };
  for (const t of graph.tables) {
    if (!color.get(t.name)) dfs(t.name);
  }
  if (cycleTables.size > 0) {
    const arr = Array.from(cycleTables);
    findings.push({
      id: `cycle_${arr.join('_')}`,
      ruleId: 'DUPLICATE_OR_CIRCULAR_REF',
      severity: 'fail',
      title: `Ciclo de referências FK detectado (${arr.join(' ↔ ')})`,
      detail: `Existe dependência circular de chaves estrangeiras entre: ${arr.join(', ')}.`,
      recommendation:
        'Quebre o ciclo removendo a dependência circular ou extraindo uma tabela ponte (bridge) para permitir carga determinística.',
      affectedTables: arr,
      affectedRelationshipIds: [],
    });
  }

  const counts = {
    fail: findings.filter((f) => f.severity === 'fail').length,
    warn: findings.filter((f) => f.severity === 'warn').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  const score = Math.max(0, 100 - counts.fail * 18 - counts.warn * 7 - counts.info * 2);

  return {
    score,
    counts,
    findings,
    executionTimeMs: performance.now() - startedAt,
  };
}

/**
 * Executa validação real de integridade referencial (LEFT ANTI JOIN) no DuckDB
 * para cada aresta do diagrama cujas tabelas existam na sessão ativa.
 */
export async function validateModelFksInDuckdb(
  engine: DataEngine,
  graph: SchemaModelGraph
): Promise<FkRuntimeCheckResult[]> {
  const liveTables = await engine.listTables();
  const liveSet = new Set(liveTables.map((t) => t.tableName));
  const results: FkRuntimeCheckResult[] = [];

  for (const rel of graph.relationships) {
    const fromSafe = formatTableTarget(rel.fromTable);
    const toSafe = formatTableTarget(rel.toTable);
    const qFromCol = quoteSqlIdentifier(rel.fromColumn);
    const qToCol = quoteSqlIdentifier(rel.toColumn);

    const investigationSql = `-- Chaves órfãs em ${rel.fromTable}.${rel.fromColumn} sem correspondência em ${rel.toTable}.${rel.toColumn}
SELECT f.*
FROM ${fromSafe} f
LEFT JOIN ${toSafe} p
  ON CAST(f.${qFromCol} AS VARCHAR) = CAST(p.${qToCol} AS VARCHAR)
WHERE f.${qFromCol} IS NOT NULL
  AND p.${qToCol} IS NULL
LIMIT 200;`;

    if (!liveSet.has(rel.fromTable) || !liveSet.has(rel.toTable)) {
      results.push({
        relationshipId: rel.id,
        fromTable: rel.fromTable,
        fromColumn: rel.fromColumn,
        toTable: rel.toTable,
        toColumn: rel.toColumn,
        orphanRowCount: 0,
        totalNonNullFkRows: 0,
        orphanRatio: 0,
        status: 'skipped',
        errorMessage: 'Tabela não carregada na sessão DuckDB ativa.',
        investigationSql,
      });
      continue;
    }

    try {
      const res = await engine.executeQuery(`
        SELECT
          COUNT(*) FILTER (WHERE f.${qFromCol} IS NOT NULL) AS total_non_null,
          COUNT(*) FILTER (WHERE f.${qFromCol} IS NOT NULL AND p._present IS NULL) AS orphan_cnt
        FROM ${fromSafe} f
        LEFT JOIN (
          SELECT DISTINCT CAST(${qToCol} AS VARCHAR) AS _pk_str, 1 AS _present
          FROM ${toSafe}
          WHERE ${qToCol} IS NOT NULL
        ) p ON CAST(f.${qFromCol} AS VARCHAR) = p._pk_str;
      `);

      const totalNonNullFkRows = Number(res.rows[0]?.total_non_null ?? 0);
      const orphanRowCount = Number(res.rows[0]?.orphan_cnt ?? 0);
      const orphanRatio = totalNonNullFkRows > 0 ? orphanRowCount / totalNonNullFkRows : 0;

      results.push({
        relationshipId: rel.id,
        fromTable: rel.fromTable,
        fromColumn: rel.fromColumn,
        toTable: rel.toTable,
        toColumn: rel.toColumn,
        orphanRowCount,
        totalNonNullFkRows,
        orphanRatio,
        status: orphanRowCount > 0 ? 'fail' : 'pass',
        investigationSql,
      });
    } catch (err) {
      results.push({
        relationshipId: rel.id,
        fromTable: rel.fromTable,
        fromColumn: rel.fromColumn,
        toTable: rel.toTable,
        toColumn: rel.toColumn,
        orphanRowCount: 0,
        totalNonNullFkRows: 0,
        orphanRatio: 0,
        status: 'skipped',
        errorMessage: err instanceof Error ? err.message : 'Erro ao validar FK no DuckDB.',
        investigationSql,
      });
    }
  }

  return results;
}
