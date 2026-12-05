import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  AuditDqRule,
  AuditDqRuleResult,
  DqContractExecutionSummary,
  TableAuditReport,
} from '@/core/types';
import { formatTableTarget } from './sqlHelpers';

function formatSqlLiteral(value: string | number): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Compila qualquer AuditDqRule (incl. cross_column) em uma query DuckDB
 * que retorna exclusivamente as linhas/chaves reprovadas.
 * Contrato universal estilo dbt: 0 linhas retornadas = PASS.
 */
export function dqRuleToSql(rule: AuditDqRule, tableOverride?: string): string {
  const tableName = tableOverride ?? rule.targetTable;
  const safeTable = formatTableTarget(tableName);

  switch (rule.ruleType) {
    case 'unique': {
      if (!rule.columnName?.trim()) {
        throw new Error(`Regra unique "${rule.name}" exige columnName.`);
      }
      const safeCol = quoteSqlIdentifier(rule.columnName.trim());
      return [
        `SELECT ${safeCol}, COUNT(*) AS duplicate_count`,
        `FROM ${safeTable}`,
        `WHERE ${safeCol} IS NOT NULL`,
        `GROUP BY ${safeCol}`,
        `HAVING COUNT(*) > 1`,
        `ORDER BY duplicate_count DESC, ${safeCol}`,
      ].join('\n');
    }

    case 'not_null': {
      if (!rule.columnName?.trim()) {
        throw new Error(`Regra not_null "${rule.name}" exige columnName.`);
      }
      const safeCol = quoteSqlIdentifier(rule.columnName.trim());
      return `SELECT *\nFROM ${safeTable}\nWHERE ${safeCol} IS NULL`;
    }

    case 'accepted_values': {
      if (!rule.columnName?.trim()) {
        throw new Error(`Regra accepted_values "${rule.name}" exige columnName.`);
      }
      if (!rule.acceptedValues || rule.acceptedValues.length === 0) {
        throw new Error(`Regra accepted_values "${rule.name}" exige ao menos um valor aceito.`);
      }
      const safeCol = quoteSqlIdentifier(rule.columnName.trim());
      const valuesList = rule.acceptedValues.map(formatSqlLiteral).join(', ');
      return [
        `SELECT *`,
        `FROM ${safeTable}`,
        `WHERE ${safeCol} IS NOT NULL`,
        `  AND ${safeCol} NOT IN (${valuesList})`,
      ].join('\n');
    }

    case 'relationships': {
      if (!rule.columnName?.trim() || !rule.toTable?.trim() || !rule.toColumn?.trim()) {
        throw new Error(
          `Regra relationships "${rule.name}" exige columnName, toTable e toColumn.`
        );
      }
      const safeCol = quoteSqlIdentifier(rule.columnName.trim());
      const safeParent = formatTableTarget(rule.toTable.trim());
      const safeParentCol = quoteSqlIdentifier(rule.toColumn.trim());
      return [
        `SELECT child.*`,
        `FROM ${safeTable} AS child`,
        `LEFT JOIN ${safeParent} AS parent`,
        `  ON child.${safeCol} = parent.${safeParentCol}`,
        `WHERE child.${safeCol} IS NOT NULL`,
        `  AND parent.${safeParentCol} IS NULL`,
      ].join('\n');
    }

    case 'range': {
      if (!rule.columnName?.trim()) {
        throw new Error(`Regra range "${rule.name}" exige columnName.`);
      }
      const safeCol = quoteSqlIdentifier(rule.columnName.trim());
      const conditions: string[] = [];
      if (typeof rule.minValue === 'number' && Number.isFinite(rule.minValue)) {
        conditions.push(`CAST(${safeCol} AS DOUBLE) < ${rule.minValue}`);
      }
      if (typeof rule.maxValue === 'number' && Number.isFinite(rule.maxValue)) {
        conditions.push(`CAST(${safeCol} AS DOUBLE) > ${rule.maxValue}`);
      }
      if (conditions.length === 0) {
        throw new Error(`Regra range "${rule.name}" exige minValue e/ou maxValue.`);
      }
      return [
        `SELECT *`,
        `FROM ${safeTable}`,
        `WHERE ${safeCol} IS NOT NULL`,
        `  AND (${conditions.join(' OR ')})`,
      ].join('\n');
    }

    case 'cross_column': {
      const expr = rule.assertionExpression?.trim().replace(/;+\s*$/, '') ?? '';
      if (!expr) {
        throw new Error(
          `Regra cross_column "${rule.name}" exige uma expressão booleana (assertionExpression).`
        );
      }
      // Lógica 3-estados exata:
      // ignore_nulls (padrão): falha somente quando o predicado avalia explicitamente para FALSE
      // fail_on_null: falha quando avalia para FALSE ou NULL (UNKNOWN)
      const failCondition =
        rule.nullBehavior === 'fail_on_null'
          ? `COALESCE((${expr}), FALSE) = FALSE`
          : `(${expr}) IS FALSE`;

      return [`SELECT *`, `FROM ${safeTable}`, `WHERE ${failCondition}`].join('\n');
    }

    case 'singular_sql': {
      const rawSql = rule.customSql?.trim().replace(/;+\s*$/, '') ?? '';
      if (!rawSql) {
        throw new Error(`Regra singular_sql "${rule.name}" exige uma query SQL.`);
      }
      return rawSql;
    }
  }
}

export async function executeAuditDqRule(
  engine: DataEngine,
  rule: AuditDqRule,
  options: { tableOverride?: string; timeoutMs?: number; sampleLimit?: number } = {}
): Promise<AuditDqRuleResult> {
  const targetTable = options.tableOverride ?? rule.targetTable;
  const sampleLimit = options.sampleLimit ?? 15;
  const timeoutMs = options.timeoutMs ?? 15000;
  const startedAt = performance.now();
  let compiledSql = '';

  try {
    compiledSql = dqRuleToSql(rule, options.tableOverride);
    const res = await engine.executeQuery(compiledSql, {
      timeoutMs,
      maxRows: sampleLimit,
    });

    let failingRowCount = res.totalRowsInResult;
    if (res.truncated || !res.totalRowsExact) {
      const countRes = await engine.executeQuery(
        `SELECT COUNT(*) AS cnt FROM (${compiledSql}) AS __dq_count;`,
        { timeoutMs, maxRows: 1 }
      );
      failingRowCount = Number(countRes.rows[0]?.cnt ?? failingRowCount);
    }

    const status =
      failingRowCount === 0 ? 'pass' : rule.severity === 'warn' ? 'warn' : 'fail';

    return {
      ruleId: rule.id,
      ruleName: rule.name,
      ruleType: rule.ruleType,
      targetTable,
      columnName: rule.columnName,
      status,
      failingRowCount,
      sampleFailingRows: res.rows.slice(0, sampleLimit),
      compiledSql,
      executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  } catch (err) {
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      ruleType: rule.ruleType,
      targetTable,
      columnName: rule.columnName,
      status: 'error',
      failingRowCount: 0,
      sampleFailingRows: [],
      compiledSql,
      executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function executeDqContractSuite(
  engine: DataEngine,
  targetTable: string,
  rules: AuditDqRule[],
  options?: { sampleLimit?: number; timeoutMs?: number }
): Promise<DqContractExecutionSummary> {
  const startedAt = performance.now();
  const results: AuditDqRuleResult[] = [];

  for (const rule of rules) {
    results.push(await executeAuditDqRule(engine, rule, options));
  }

  const passedCount = results.filter((r) => r.status === 'pass').length;
  const failedCount = results.filter((r) => r.status === 'fail').length;
  const warnedCount = results.filter((r) => r.status === 'warn').length;
  const errorCount = results.filter((r) => r.status === 'error').length;

  const overallStatus =
    failedCount > 0 || errorCount > 0 ? 'fail' : warnedCount > 0 ? 'warn' : 'pass';

  return {
    targetTable,
    executedAt: new Date().toISOString(),
    totalRules: results.length,
    passedCount,
    failedCount,
    warnedCount,
    errorCount,
    overallStatus,
    results,
    totalExecutionMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

/**
 * Sugere automaticamente um contrato inicial de Data Quality a partir do Raio-X (Fase 1A):
 * - unique + not_null para PKs confirmadas ou quase-PKs;
 * - range (>= 0) para colunas monetárias/quantidades;
 * - cross_column cronológico (delivered_at >= created_at, shipped_at >= created_at, end_date >= start_date).
 */
export function suggestDqRulesFromAuditReport(report: TableAuditReport): AuditDqRule[] {
  const rules: AuditDqRule[] = [];
  const addedKeys = new Set<string>();
  const tbl = report.tableName;

  const pushRule = (dedupKey: string, rule: AuditDqRule) => {
    if (addedKeys.has(dedupKey)) return;
    addedKeys.add(dedupKey);
    rules.push(rule);
  };

  // 1. PKs confirmadas simples ou quase-PKs (ex.: order_id duplicado)
  const primaryCandidateCols = [
    ...report.grainDiscovery.confirmedKeys
      .filter((k) => k.kind === 'single')
      .map((k) => k.columns[0]),
    ...report.grainDiscovery.nearMissKeys
      .filter((k) => k.kind === 'single' && /(^id$|_id$|_key$|_code$)/i.test(k.columns[0]))
      .slice(0, 1)
      .map((k) => k.columns[0]),
  ];

  for (const col of primaryCandidateCols.slice(0, 2)) {
    pushRule(`unique:${col}`, {
      id: `auto_unique_${col}`,
      name: `Unicidade de ${col}`,
      ruleType: 'unique',
      targetTable: tbl,
      columnName: col,
      severity: 'error',
      description: 'Garante unicidade da chave primária da tabela.',
    });
    pushRule(`not_null:${col}`, {
      id: `auto_not_null_${col}`,
      name: `${col} não nulo`,
      ruleType: 'not_null',
      targetTable: tbl,
      columnName: col,
      severity: 'error',
      description: 'Chave primária não pode aceitar NULL.',
    });
  }

  // 2. Valores não-negativos em colunas financeiras/quantidades
  for (const col of report.profiling.columns) {
    if (
      col.logicalType === 'numeric' &&
      /(amount|price|valor|preco|total|qty|quantity|qtd|revenue|receita|net_)/i.test(col.columnName)
    ) {
      pushRule(`range:${col.columnName}`, {
        id: `auto_range_${col.columnName}`,
        name: `${col.columnName} >= 0`,
        ruleType: 'range',
        targetTable: tbl,
        columnName: col.columnName,
        minValue: 0,
        severity: 'error',
        description: 'Valores financeiros/quantidades não devem ser negativos.',
      });
    }
  }

  // 3. Regras cronológicas cross_column automáticas
  const colNames = new Set(report.profiling.columns.map((c) => c.columnName));
  const findCol = (patterns: RegExp[]): string | undefined =>
    Array.from(colNames).find((name) => patterns.some((p) => p.test(name)));

  const createdCol = findCol([/^created_at$/i, /^created_at_utc$/i, /^order_date$/i, /^start_date$/i, /^valid_from$/i]);
  const shippedCol = findCol([/^shipped_at$/i, /^shipped_at_utc$/i]);
  const deliveredCol = findCol([/^delivered_at$/i, /^delivered_at_utc$/i, /^end_date$/i, /^valid_to$/i]);

  if (createdCol && deliveredCol) {
    pushRule(`cross:${deliveredCol}>=${createdCol}`, {
      id: `auto_cross_${deliveredCol}_${createdCol}`,
      name: `Ordem cronológica: ${deliveredCol} >= ${createdCol}`,
      ruleType: 'cross_column',
      targetTable: tbl,
      assertionExpression: `${quoteSqlIdentifier(deliveredCol)} >= ${quoteSqlIdentifier(createdCol)}`,
      nullBehavior: 'ignore_nulls',
      severity: 'error',
      description: 'Data de entrega/término não pode ser anterior à data de criação/início.',
    });
  }
  if (createdCol && shippedCol) {
    pushRule(`cross:${shippedCol}>=${createdCol}`, {
      id: `auto_cross_${shippedCol}_${createdCol}`,
      name: `Ordem cronológica: ${shippedCol} >= ${createdCol}`,
      ruleType: 'cross_column',
      targetTable: tbl,
      assertionExpression: `${quoteSqlIdentifier(shippedCol)} >= ${quoteSqlIdentifier(createdCol)}`,
      nullBehavior: 'ignore_nulls',
      severity: 'error',
      description: 'Data de envio não pode ser anterior à data de criação.',
    });
  }

  // 4. Not-null em colunas críticas que estão 100% preenchidas (limite de 3 sugestões extras)
  let extraNotNull = 0;
  for (const col of report.profiling.columns) {
    if (extraNotNull >= 3) break;
    if (
      col.nullCount === 0 &&
      col.distinctCount > 1 &&
      !primaryCandidateCols.includes(col.columnName) &&
      /(status|date|created_at|amount|total|customer_id|order_id)/i.test(col.columnName)
    ) {
      pushRule(`not_null:${col.columnName}`, {
        id: `auto_not_null_${col.columnName}`,
        name: `${col.columnName} não nulo`,
        ruleType: 'not_null',
        targetTable: tbl,
        columnName: col.columnName,
        severity: 'warn',
      });
      extraNotNull += 1;
    }
  }

  return rules;
}
