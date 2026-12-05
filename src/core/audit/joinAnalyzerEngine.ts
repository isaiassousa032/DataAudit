import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  FanoutSeverity,
  JoinDuplicateKeySample,
  JoinStep,
  JoinStepAnalysis,
  JoinType,
} from '@/core/types';

export interface ParsedJoinClause {
  joinType: Exclude<JoinType, 'BASE'>;
  rawClause: string;
  targetExpression: string;
  targetTableName: string;
  alias: string;
  joinCondition?: string;
  rightJoinKeys: string[];
}

export interface ParsedJoinChain {
  ctePrefix: string;
  baseClause: string;
  baseTableName: string;
  baseAlias: string;
  joins: ParsedJoinClause[];
  whereClause?: string;
}

/** Remove comentários SQL preservando literais string e quebras de linha. */
export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (!inSingle && !inDouble && ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        if (sql[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    }
    out += ch;
    i += 1;
  }
  return out.trim().replace(/;+\s*$/, '');
}

interface TopLevelToken {
  word: string;
  upper: string;
  start: number;
  end: number;
}

export function scanTopLevelKeywords(sql: string): TopLevelToken[] {
  const tokens: TopLevelToken[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      i += 1;
      continue;
    }
    if (inSingle || inDouble) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }

    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < sql.length && /[A-Za-z0-9_$]/.test(sql[i])) i += 1;
      const word = sql.slice(start, i);
      tokens.push({ word, upper: word.toUpperCase(), start, end: i });
      continue;
    }
    i += 1;
  }

  return tokens;
}

function parseTableAndAlias(expr: string): { tableName: string; alias: string } {
  const cleaned = expr.trim();
  if (cleaned.startsWith('(')) {
    const closeIdx = cleaned.lastIndexOf(')');
    const trailing = cleaned
      .slice(closeIdx + 1)
      .trim()
      .replace(/^AS\s+/i, '')
      .trim();
    const alias = trailing.split(/\s+/)[0] || 'subquery';
    return { tableName: alias, alias };
  }

  const parts = cleaned.split(/\s+/);
  const rawTable = parts[0]?.replace(/"/g, '') || 'unknown';
  const shortTable = rawTable.split('.').pop() || rawTable;
  let alias = shortTable;

  if (parts.length >= 2) {
    if (parts[1].toUpperCase() === 'AS' && parts[2]) {
      alias = parts[2].replace(/"/g, '');
    } else if (
      !['ON', 'USING', 'WHERE', 'GROUP', 'ORDER', 'LIMIT'].includes(parts[1].toUpperCase())
    ) {
      alias = parts[1].replace(/"/g, '');
    }
  }

  return { tableName: rawTable, alias };
}

function extractRightSideKeys(
  condition: string | undefined,
  rightAlias: string,
  rightTableName: string
): string[] {
  if (!condition) return [];

  const usingMatch = condition.match(/^\s*USING\s*\(([^)]+)\)/i);
  if (usingMatch) {
    return usingMatch[1]
      .split(',')
      .map((s) => s.trim().replace(/"/g, ''))
      .filter(Boolean);
  }

  const keys = new Set<string>();
  const shortName = rightTableName.split('.').pop() ?? rightTableName;
  const aliasCandidates = new Set([
    rightAlias.toLowerCase(),
    rightTableName.toLowerCase(),
    shortName.toLowerCase(),
  ]);
  const qualifiedPattern = /([A-Za-z_][A-Za-z0-9_]*)\.(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/g;
  let m: RegExpExecArray | null;

  while ((m = qualifiedPattern.exec(condition)) !== null) {
    const tbl = m[1].toLowerCase();
    const col = m[2] ?? m[3];
    if (aliasCandidates.has(tbl) && col) {
      keys.add(col);
    }
  }
  return Array.from(keys);
}

/**
 * Decompõe uma query SQL (suportando CTEs WITH ...) em tabela base, sequência de JOINs
 * e cláusula WHERE principal.
 */
export function extractJoinChain(rawSql: string): ParsedJoinChain | null {
  const sql = stripSqlComments(rawSql);
  if (!sql) return null;

  const tokens = scanTopLevelKeywords(sql);
  const selectIdx = tokens.findIndex((t) => t.upper === 'SELECT');
  if (selectIdx === -1) return null;

  const selectToken = tokens[selectIdx];
  const ctePrefix = selectToken.start > 0 ? sql.slice(0, selectToken.start).trim() : '';

  const fromIdx = tokens.findIndex((t, idx) => idx > selectIdx && t.upper === 'FROM');
  if (fromIdx === -1) return null;

  const stopKeywords = new Set([
    'WHERE',
    'GROUP',
    'HAVING',
    'ORDER',
    'LIMIT',
    'OFFSET',
    'QUALIFY',
    'UNION',
    'EXCEPT',
    'INTERSECT',
    'WINDOW',
  ]);

  let endOfFromSection = sql.length;
  let whereTokenIdx = -1;
  for (let idx = fromIdx + 1; idx < tokens.length; idx += 1) {
    if (stopKeywords.has(tokens[idx].upper)) {
      endOfFromSection = tokens[idx].start;
      if (tokens[idx].upper === 'WHERE') {
        whereTokenIdx = idx;
      }
      break;
    }
  }

  let whereClause: string | undefined;
  if (whereTokenIdx !== -1) {
    const afterWhereStop = new Set([
      'GROUP',
      'HAVING',
      'ORDER',
      'LIMIT',
      'OFFSET',
      'QUALIFY',
      'UNION',
      'EXCEPT',
      'INTERSECT',
      'WINDOW',
    ]);
    let whereEnd = sql.length;
    for (let idx = whereTokenIdx + 1; idx < tokens.length; idx += 1) {
      if (afterWhereStop.has(tokens[idx].upper)) {
        whereEnd = tokens[idx].start;
        break;
      }
    }
    whereClause = sql.slice(tokens[whereTokenIdx].end, whereEnd).trim();
  }

  const joinModifiers = new Set([
    'LEFT',
    'RIGHT',
    'FULL',
    'INNER',
    'CROSS',
    'SEMI',
    'ANTI',
    'NATURAL',
    'OUTER',
  ]);
  interface JoinAnchor {
    startPos: number;
    afterJoinPos: number;
    joinType: Exclude<JoinType, 'BASE'>;
  }

  const anchors: JoinAnchor[] = [];
  for (let idx = fromIdx + 1; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    if (tok.start >= endOfFromSection) break;
    if (tok.upper === 'JOIN') {
      let startIdx = idx;
      let joinType: Exclude<JoinType, 'BASE'> = 'INNER';

      while (startIdx > fromIdx + 1 && joinModifiers.has(tokens[startIdx - 1].upper)) {
        startIdx -= 1;
        const mod = tokens[startIdx].upper;
        if (mod === 'LEFT') joinType = 'LEFT';
        else if (mod === 'RIGHT') joinType = 'RIGHT';
        else if (mod === 'FULL') joinType = 'FULL';
        else if (mod === 'CROSS') joinType = 'CROSS';
        else if (mod === 'SEMI') joinType = 'SEMI';
        else if (mod === 'ANTI') joinType = 'ANTI';
        else if (mod === 'INNER') joinType = 'INNER';
      }

      anchors.push({
        startPos: tokens[startIdx].start,
        afterJoinPos: tok.end,
        joinType,
      });
    }
  }

  const fromStart = tokens[fromIdx].end;
  const baseClauseEnd = anchors.length > 0 ? anchors[0].startPos : endOfFromSection;
  const baseClause = sql.slice(fromStart, baseClauseEnd).trim();
  if (!baseClause) return null;

  const { tableName: baseTableName, alias: baseAlias } = parseTableAndAlias(baseClause);

  const joins: ParsedJoinClause[] = anchors.map((anchor, i) => {
    const nextStart = i + 1 < anchors.length ? anchors[i + 1].startPos : endOfFromSection;
    const rawClause = sql.slice(anchor.startPos, nextStart).trim();
    const afterJoinText = sql.slice(anchor.afterJoinPos, nextStart).trim();

    const subTokens = scanTopLevelKeywords(afterJoinText);
    const condToken = subTokens.find((t) => t.upper === 'ON' || t.upper === 'USING');

    const targetExpression = condToken
      ? afterJoinText.slice(0, condToken.start).trim()
      : afterJoinText.trim();
    const joinCondition = condToken ? afterJoinText.slice(condToken.start).trim() : undefined;

    const { tableName: targetTableName, alias } = parseTableAndAlias(targetExpression);
    const rightJoinKeys = extractRightSideKeys(joinCondition, alias, targetTableName);

    return {
      joinType: anchor.joinType,
      rawClause,
      targetExpression,
      targetTableName,
      alias,
      joinCondition,
      rightJoinKeys,
    };
  });

  return {
    ctePrefix,
    baseClause,
    baseTableName,
    baseAlias,
    joins,
    whereClause,
  };
}

function classifyStepSeverity(
  rowCountBefore: number,
  rowCountAfter: number,
  joinType: JoinType
): { severity: FanoutSeverity; diagnosisHint?: string } {
  if (joinType === 'BASE') {
    return { severity: 'ok', diagnosisHint: 'Tabela/CTE base da consulta.' };
  }
  if (rowCountBefore === 0) {
    return { severity: 'info', diagnosisHint: 'Conjunto base retornou 0 linhas.' };
  }

  const deltaPercent = ((rowCountAfter - rowCountBefore) / rowCountBefore) * 100;

  if (joinType === 'CROSS' && rowCountAfter > rowCountBefore) {
    return {
      severity: 'critical',
      diagnosisHint: 'CROSS JOIN gerou produto cartesiano multiplicando as linhas.',
    };
  }
  if (deltaPercent > 15) {
    return {
      severity: 'critical',
      diagnosisHint: `Alerta de Fan-out (+${deltaPercent.toFixed(1)}%): múltiplas correspondências por chave na tabela da direita.`,
    };
  }
  if (deltaPercent > 0) {
    return {
      severity: 'warning',
      diagnosisHint: `Expansão de linhas (+${deltaPercent.toFixed(1)}%): relação 1:N detectada — valide se agregações da esquerda estão sendo infladas.`,
    };
  }
  if (deltaPercent < -20 && joinType === 'INNER') {
    return {
      severity: 'info',
      diagnosisHint: `INNER JOIN filtrou ${Math.abs(deltaPercent).toFixed(1)}% das linhas sem correspondência.`,
    };
  }
  return {
    severity: 'ok',
    diagnosisHint: 'Cardinalidade preservada (relação 1:1 ou N:1 sem explosão de linhas).',
  };
}

function quickHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * Executa a análise passo a passo da evolução de contagem de linhas a cada JOIN via DataEngine,
 * amostrando chaves duplicadas nas etapas com Fan-out e detectando Chasm Traps.
 */
export async function analyzeJoinSteps(
  engine: DataEngine,
  rawSql: string
): Promise<JoinStepAnalysis> {
  const startedAt = performance.now();
  const cleanedSql = stripSqlComments(rawSql);
  const queryHash = quickHash(cleanedSql);
  const chain = extractJoinChain(cleanedSql);

  if (!chain) {
    return analyzeViaExplainFallback(engine, cleanedSql, queryHash, startedAt);
  }

  const steps: JoinStep[] = [];
  const warnings: string[] = [];
  const prefixWithSpace = chain.ctePrefix ? `${chain.ctePrefix}\n` : '';

  const baseCountSql = `${prefixWithSpace}SELECT COUNT(*) AS cnt FROM ${chain.baseClause};`;
  const baseRes = await engine.executeQuery(baseCountSql, { maxRows: 1, timeoutMs: 15000 });
  const baseRowCount = Number(baseRes.rows[0]?.['cnt'] ?? 0);

  steps.push({
    stepIndex: 0,
    label: `FROM ${chain.baseClause}`,
    joinType: 'BASE',
    sourceAliasOrTable: chain.baseTableName,
    rowCountBefore: baseRowCount,
    rowCountAfter: baseRowCount,
    rowDelta: 0,
    deltaPercent: 0,
    severity: 'ok',
    diagnosisHint: 'Grão inicial da tabela/CTE base antes dos JOINs.',
  });

  let prevRowCount = baseRowCount;
  let expandingJoinCount = 0;
  let accumulatedJoins = '';

  for (let i = 0; i < chain.joins.length; i += 1) {
    const j = chain.joins[i];
    accumulatedJoins += `\n${j.rawClause}`;
    const stepSql = `${prefixWithSpace}SELECT COUNT(*) AS cnt FROM ${chain.baseClause}${accumulatedJoins};`;
    const stepRes = await engine.executeQuery(stepSql, { maxRows: 1, timeoutMs: 15000 });
    const rowCountAfter = Number(stepRes.rows[0]?.['cnt'] ?? 0);

    const rowDelta = rowCountAfter - prevRowCount;
    const deltaPercent =
      prevRowCount > 0 ? Math.round((rowDelta / prevRowCount) * 1000) / 10 : 0;

    const { severity, diagnosisHint } = classifyStepSeverity(
      prevRowCount,
      rowCountAfter,
      j.joinType
    );

    let duplicateSamples: JoinDuplicateKeySample[] | undefined;

    if (rowDelta > 0) {
      expandingJoinCount += 1;
      warnings.push(
        `Etapa ${i + 1} (${j.joinType} JOIN ${j.targetTableName}): +${rowDelta.toLocaleString('pt-BR')} linhas (+${deltaPercent}%).`
      );

      if (j.rightJoinKeys.length > 0 && !j.targetExpression.trim().startsWith('(')) {
        try {
          const safeAlias = quoteSqlIdentifier(j.alias);
          const keyColsSql = j.rightJoinKeys
            .map((k) => `${safeAlias}.${quoteSqlIdentifier(k)} AS ${quoteSqlIdentifier(k)}`)
            .join(', ');
          const groupBySql = j.rightJoinKeys
            .map((k) => `${safeAlias}.${quoteSqlIdentifier(k)}`)
            .join(', ');

          const dupSql = `${prefixWithSpace}SELECT ${keyColsSql}, COUNT(*) AS "__cnt"
FROM ${j.targetExpression}
GROUP BY ${groupBySql}
HAVING COUNT(*) > 1
ORDER BY "__cnt" DESC
LIMIT 5;`;
          const dupRes = await engine.executeQuery(dupSql, { maxRows: 5, timeoutMs: 8000 });
          duplicateSamples = dupRes.rows.map((r) => {
            const keyValues: Record<string, unknown> = {};
            for (const k of j.rightJoinKeys) {
              keyValues[k] = r[k];
            }
            return {
              keyColumns: j.rightJoinKeys,
              keyValues,
              occurrenceCount: Number(r['__cnt'] ?? 0),
            };
          });
        } catch {
          // Amostragem de chaves é enriquecimento diagnóstico
        }
      }
    }

    steps.push({
      stepIndex: i + 1,
      label: `${j.joinType} JOIN ${j.targetTableName}${j.joinCondition ? ` ${j.joinCondition}` : ''}`,
      joinType: j.joinType,
      sourceAliasOrTable: j.targetTableName,
      joinCondition: j.joinCondition,
      rowCountBefore: prevRowCount,
      rowCountAfter,
      rowDelta,
      deltaPercent,
      severity,
      diagnosisHint,
      duplicateSamples,
    });

    prevRowCount = rowCountAfter;
  }

  const finalRowCount = prevRowCount;
  const overallExpansionFactor =
    baseRowCount > 0 ? Math.round((finalRowCount / baseRowCount) * 1000) / 1000 : 1;
  const hasFanout = expandingJoinCount > 0;
  const hasPotentialChasmTrap = expandingJoinCount >= 2;

  if (hasPotentialChasmTrap) {
    warnings.unshift(
      'Chasm Trap detectado: dois ou mais JOINs 1:N independentes expandiram a mesma consulta em cascata, multiplicando métricas de ambos os lados.'
    );
  }

  return {
    queryHash,
    analysisMethod: 'ast_incremental',
    baseTable: chain.baseTableName,
    baseRowCount,
    finalRowCount,
    overallExpansionFactor,
    hasFanout,
    hasPotentialChasmTrap,
    steps,
    warnings,
    executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

interface ExplainOperatorNode {
  name?: string;
  operator_type?: string;
  operator_cardinality?: number;
  children?: ExplainOperatorNode[];
}

async function analyzeViaExplainFallback(
  engine: DataEngine,
  cleanedSql: string,
  queryHash: string,
  startedAt: number
): Promise<JoinStepAnalysis> {
  const explainRes = await engine.executeQuery(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${cleanedSql};`,
    { maxRows: 5, timeoutMs: 15000 }
  );

  const jsonPayload = String(
    explainRes.rows[0]?.['explain_value'] ?? Object.values(explainRes.rows[0] ?? {})[1] ?? '{}'
  );

  const steps: JoinStep[] = [];
  let prev = 0;

  try {
    const parsed = JSON.parse(jsonPayload) as ExplainOperatorNode;
    const operators: Array<{ name: string; rows: number }> = [];

    const walk = (node: ExplainOperatorNode) => {
      if (node.children) {
        for (const child of node.children) walk(child);
      }
      const opName = String(node.operator_type ?? node.name ?? '');
      if (opName.includes('JOIN') || opName.includes('SCAN')) {
        operators.push({ name: opName, rows: Number(node.operator_cardinality ?? 0) });
      }
    };
    walk(parsed);

    operators.forEach((op, idx) => {
      const before = idx === 0 ? op.rows : prev;
      const delta = op.rows - before;
      const pct = before > 0 ? Math.round((delta / before) * 1000) / 10 : 0;
      steps.push({
        stepIndex: idx,
        label: op.name,
        joinType: idx === 0 ? 'BASE' : 'INNER',
        sourceAliasOrTable: op.name,
        rowCountBefore: before,
        rowCountAfter: op.rows,
        rowDelta: delta,
        deltaPercent: pct,
        severity: delta > 0 ? 'warning' : 'ok',
      });
      prev = op.rows;
    });
  } catch {
    // Fallback vazio seguro
  }

  const baseRowCount = steps[0]?.rowCountAfter ?? 0;
  const finalRowCount = steps[steps.length - 1]?.rowCountAfter ?? 0;

  return {
    queryHash,
    analysisMethod: 'explain_analyze',
    baseTable: steps[0]?.sourceAliasOrTable ?? 'query',
    baseRowCount,
    finalRowCount,
    overallExpansionFactor:
      baseRowCount > 0 ? Math.round((finalRowCount / baseRowCount) * 1000) / 1000 : 1,
    hasFanout: steps.some((s) => s.rowDelta > 0),
    hasPotentialChasmTrap: steps.filter((s) => s.rowDelta > 0).length >= 2,
    steps,
    warnings: ['Análise obtida via plano físico EXPLAIN ANALYZE do DuckDB.'],
    executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}
