import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { AuditDqRuleSchema, type AuditDqRule } from '@/core/types/dq';
import { CliUsageError } from '../exitCodes';

function parseDbtRelationshipTarget(toExpr: string): string {
  const refMatch = toExpr.match(/ref\s*\(\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?\s*\)/i);
  if (refMatch) return (refMatch[2] ?? refMatch[1]).trim();
  const srcMatch = toExpr.match(/source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i);
  if (srcMatch) return srcMatch[2].trim();
  return toExpr.trim();
}

function extractSeverityFromDbtSpec(spec: Record<string, unknown>): 'error' | 'warn' {
  const cfg = spec.config as Record<string, unknown> | undefined;
  const raw = cfg?.severity ?? spec.severity;
  return typeof raw === 'string' && raw.toLowerCase() === 'warn' ? 'warn' : 'error';
}

function translateDbtSchemaModelToRules(
  modelObj: Record<string, unknown>,
  targetTable: string
): AuditDqRule[] {
  const rules: AuditDqRule[] = [];
  const columns = Array.isArray(modelObj.columns) ? modelObj.columns : [];
  let seq = 1;

  for (const colRaw of columns) {
    if (!colRaw || typeof colRaw !== 'object') continue;
    const col = colRaw as Record<string, unknown>;
    const colName = typeof col.name === 'string' ? col.name.trim() : '';
    if (!colName) continue;

    const rawTests = Array.isArray(col.data_tests)
      ? col.data_tests
      : Array.isArray(col.tests)
        ? col.tests
        : [];

    for (const testItem of rawTests) {
      if (typeof testItem === 'string') {
        const name = testItem.trim().toLowerCase();
        if (name === 'unique' || name === 'not_null') {
          rules.push({
            id: `dbt_${seq++}_${name}_${colName}`,
            name: `${name}(${colName})`,
            ruleType: name,
            targetTable,
            columnName: colName,
            severity: 'error',
          });
        }
        continue;
      }

      if (!testItem || typeof testItem !== 'object') continue;
      const rec = testItem as Record<string, unknown>;

      if ('unique' in rec) {
        const spec = (rec.unique ?? {}) as Record<string, unknown>;
        rules.push({
          id: `dbt_${seq++}_unique_${colName}`,
          name: `unique(${colName})`,
          ruleType: 'unique',
          targetTable,
          columnName: colName,
          severity: extractSeverityFromDbtSpec(spec),
        });
      } else if ('not_null' in rec) {
        const spec = (rec.not_null ?? {}) as Record<string, unknown>;
        rules.push({
          id: `dbt_${seq++}_not_null_${colName}`,
          name: `not_null(${colName})`,
          ruleType: 'not_null',
          targetTable,
          columnName: colName,
          severity: extractSeverityFromDbtSpec(spec),
        });
      } else if ('accepted_values' in rec) {
        const spec = (rec.accepted_values ?? {}) as Record<string, unknown>;
        const vals = Array.isArray(spec.values)
          ? spec.values.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
          : [];
        if (vals.length > 0) {
          rules.push({
            id: `dbt_${seq++}_accepted_${colName}`,
            name: `accepted_values(${colName})`,
            ruleType: 'accepted_values',
            targetTable,
            columnName: colName,
            acceptedValues: vals,
            severity: extractSeverityFromDbtSpec(spec),
          });
        }
      } else if ('relationships' in rec) {
        const spec = (rec.relationships ?? {}) as Record<string, unknown>;
        const toRaw = typeof spec.to === 'string' ? spec.to : '';
        const field = typeof spec.field === 'string' ? spec.field.trim() : '';
        if (toRaw && field) {
          rules.push({
            id: `dbt_${seq++}_rel_${colName}`,
            name: `relationships(${colName} → ${parseDbtRelationshipTarget(toRaw)}.${field})`,
            ruleType: 'relationships',
            targetTable,
            columnName: colName,
            toTable: parseDbtRelationshipTarget(toRaw),
            toColumn: field,
            severity: extractSeverityFromDbtSpec(spec),
          });
        }
      }
    }
  }

  return rules;
}

/**
 * Carrega um arquivo de contrato DQ em YAML/JSON validado pelo `AuditDqRuleSchema` (Zod)
 * OU detecta automaticamente um `schema.yml` do dbt (`version: 2`, `models: [...]`).
 */
export async function loadDqContractFile(
  contractPath: string,
  targetTable: string,
  options?: { modelName?: string; companionTableNames?: Set<string> }
): Promise<{ rules: AuditDqRule[]; sourceKind: 'dataaudit_contract' | 'dbt_schema_yml' }> {
  const resolved = path.resolve(contractPath);
  let rawText: string;
  try {
    rawText = await fs.readFile(resolved, 'utf8');
  } catch {
    throw new CliUsageError(`Arquivo de contrato não encontrado ou inacessível: ${resolved}`);
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(rawText);
  } catch (err) {
    throw new CliUsageError(
      `YAML/JSON inválido em "${contractPath}": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new CliUsageError(`Contrato vazio ou inválido em "${contractPath}".`);
  }

  // Modo 1: dbt schema.yml (version: 2, models: [...])
  if (!Array.isArray(parsed) && Array.isArray((parsed as Record<string, unknown>).models)) {
    const models = (parsed as { models: Array<Record<string, unknown>> }).models.filter(
      (m) => m && typeof m === 'object' && typeof m.name === 'string'
    );
    if (models.length === 0) {
      throw new CliUsageError(`Nenhum modelo encontrado em "${contractPath}".`);
    }

    const shortTarget = (targetTable.split('.').pop() ?? targetTable).toLowerCase();
    let chosen: Record<string, unknown> | undefined;

    if (options?.modelName) {
      chosen = models.find(
        (m) => String(m.name).toLowerCase() === options.modelName!.trim().toLowerCase()
      );
      if (!chosen) {
        throw new CliUsageError(
          `Modelo "${options.modelName}" não encontrado em "${contractPath}". Modelos disponíveis: ${models.map((m) => String(m.name)).join(', ')}.`
        );
      }
    } else if (models.length === 1) {
      chosen = models[0];
    } else {
      chosen = models.find((m) => String(m.name).toLowerCase() === shortTarget);
      if (!chosen) {
        throw new CliUsageError(
          `O arquivo dbt "${contractPath}" possui múltiplos modelos (${models.map((m) => String(m.name)).join(', ')}). Informe --model <nome>.`
        );
      }
    }

    const rules = translateDbtSchemaModelToRules(chosen, targetTable);
    if (rules.length === 0) {
      throw new CliUsageError(
        `Nenhuma regra suportada (unique, not_null, accepted_values, relationships) encontrada para o modelo "${String(chosen.name)}" em "${contractPath}".`
      );
    }
    return { rules, sourceKind: 'dbt_schema_yml' };
  }

  // Modo 2: Contrato nativo DataAudit (`rules: [...]` ou array direto `[...]`)
  const rawRules = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).rules)
      ? ((parsed as Record<string, unknown>).rules as unknown[])
      : null;

  if (!rawRules) {
    throw new CliUsageError(
      `Contrato "${contractPath}" deve conter uma lista "rules" (DataAudit) ou "models" (dbt schema.yml).`
    );
  }
  if (rawRules.length === 0) {
    throw new CliUsageError(`Contrato "${contractPath}" não contém nenhuma regra.`);
  }

  const companionLower = new Set(
    Array.from(options?.companionTableNames ?? []).map((n) => n.toLowerCase())
  );

  const validated: AuditDqRule[] = [];
  for (let i = 0; i < rawRules.length; i += 1) {
    const item = rawRules[i];
    if (!item || typeof item !== 'object') {
      throw new CliUsageError(`Regra #${i + 1} em "${contractPath}" deve ser um objeto.`);
    }
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
    const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
    const rawTarget = typeof rec.targetTable === 'string' ? rec.targetTable.trim() : '';

    // Contratos reutilizáveis vinculam-se ao dataset alvo do CLI, salvo quando a regra
    // referencia explicitamente uma tabela auxiliar montada via --source.
    const effectiveTarget =
      rawTarget && companionLower.has(rawTarget.toLowerCase()) ? rawTarget : targetTable;

    const normalized = {
      ...rec,
      id: rawId || `rule_${i + 1}`,
      name: rawName || `${String(rec.ruleType ?? 'rule')}(${String(rec.columnName ?? i + 1)})`,
      targetTable: effectiveTarget,
    };

    const result = AuditDqRuleSchema.safeParse(normalized);
    if (!result.success) {
      const issues = result.error.issues
        .map((iss) => `${iss.path.join('.') || 'root'}: ${iss.message}`)
        .join('; ');
      throw new CliUsageError(
        `Regra #${i + 1} inválida em "${contractPath}": ${issues}`
      );
    }
    validated.push(result.data);
  }

  return { rules: validated, sourceKind: 'dataaudit_contract' };
}

/**
 * Constrói regras rápidas informadas inline via CLI (`--unique`, `--not-null`, `--assert`, `--range`).
 */
export function buildInlineDqRules(
  targetTable: string,
  params: {
    uniqueCols: string[];
    notNullCols: string[];
    assertions: string[];
    ranges: string[];
  }
): AuditDqRule[] {
  const rules: AuditDqRule[] = [];
  let idx = 1;

  for (const raw of params.uniqueCols) {
    for (const col of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
      rules.push({
        id: `cli_unique_${idx++}`,
        name: `Unicidade de ${col}`,
        ruleType: 'unique',
        targetTable,
        columnName: col,
        severity: 'error',
      });
    }
  }

  for (const raw of params.notNullCols) {
    for (const col of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
      rules.push({
        id: `cli_not_null_${idx++}`,
        name: `${col} não nulo`,
        ruleType: 'not_null',
        targetTable,
        columnName: col,
        severity: 'error',
      });
    }
  }

  for (const expr of params.assertions) {
    const clean = expr.trim();
    if (!clean) continue;
    rules.push({
      id: `cli_assert_${idx++}`,
      name: `Cross-column: ${clean.slice(0, 42)}`,
      ruleType: 'cross_column',
      targetTable,
      assertionExpression: clean,
      nullBehavior: 'ignore_nulls',
      severity: 'error',
    });
  }

  for (const rangeSpec of params.ranges) {
    const parts = rangeSpec.split(':');
    if (parts.length < 2 || parts.length > 3) {
      throw new CliUsageError(
        `Formato inválido para --range "${rangeSpec}". Use "coluna:min:max" (ex.: "amount:0:" ou "pct:0:100").`
      );
    }
    const col = parts[0].trim();
    const minStr = (parts[1] ?? '').trim();
    const maxStr = (parts[2] ?? '').trim();
    const minValue = minStr !== '' ? Number(minStr) : undefined;
    const maxValue = maxStr !== '' ? Number(maxStr) : undefined;

    if (!col) {
      throw new CliUsageError(`Coluna vazia em --range "${rangeSpec}".`);
    }
    if ((minValue !== undefined && !Number.isFinite(minValue)) || (maxValue !== undefined && !Number.isFinite(maxValue))) {
      throw new CliUsageError(`Limites numéricos inválidos em --range "${rangeSpec}".`);
    }
    if (minValue === undefined && maxValue === undefined) {
      throw new CliUsageError(`Informe ao menos min ou max em --range "${rangeSpec}".`);
    }

    rules.push({
      id: `cli_range_${idx++}`,
      name: `Faixa de ${col} [${minValue ?? '-∞'}, ${maxValue ?? '+∞'}]`,
      ruleType: 'range',
      targetTable,
      columnName: col,
      minValue,
      maxValue,
      severity: 'error',
    });
  }

  return rules;
}
