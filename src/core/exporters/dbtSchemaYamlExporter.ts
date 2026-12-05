import { dump as dumpYaml } from 'js-yaml';
import { dqRuleToSql } from '@/core/audit';
import { sanitizeTableAlias } from '@/core/engine/valueSerializer';
import type { AuditDqRule, TableAuditReport } from '@/core/types';

export interface DbtSingularTestFile {
  fileName: string; // ex.: tests/assert_dirty_orders_delivered_at_ge_created_at.sql
  ruleName: string;
  sql: string;
}

export interface DbtExportBundle {
  modelName: string;
  schemaYaml: string;
  singularTests: DbtSingularTestFile[];
}

function buildDbtTestConfig(rule: AuditDqRule): Record<string, unknown> | undefined {
  if (rule.severity === 'warn') {
    return { severity: 'warn' };
  }
  return undefined;
}

/**
 * Converte AuditDqRule[] (+ metadados opcionais do Raio-X como PII/LGPD)
 * em um `schema.yml` dbt Core 100% válido (version: 2, data_tests) +
 * testes singulares `.sql` para regras `cross_column`, `range` e `singular_sql`.
 */
export function exportDqContractToDbt(params: {
  targetTable: string;
  rules: AuditDqRule[];
  tableReport?: TableAuditReport;
  modelName?: string;
}): DbtExportBundle {
  const { targetTable, rules, tableReport } = params;
  const modelName = sanitizeTableAlias(
    params.modelName ?? targetTable.split('.').pop() ?? targetTable
  );

  const columnTestsMap = new Map<string, Array<string | Record<string, unknown>>>();
  const singularTests: DbtSingularTestFile[] = [];

  const addColumnTest = (colName: string, entry: string | Record<string, unknown>) => {
    const list = columnTestsMap.get(colName) ?? [];
    list.push(entry);
    columnTestsMap.set(colName, list);
  };

  for (const rule of rules) {
    const config = buildDbtTestConfig(rule);

    if (rule.ruleType === 'unique' && rule.columnName) {
      addColumnTest(rule.columnName, config ? { unique: { config } } : 'unique');
      continue;
    }

    if (rule.ruleType === 'not_null' && rule.columnName) {
      addColumnTest(rule.columnName, config ? { not_null: { config } } : 'not_null');
      continue;
    }

    if (rule.ruleType === 'accepted_values' && rule.columnName && rule.acceptedValues?.length) {
      const spec: Record<string, unknown> = {
        values: rule.acceptedValues,
      };
      if (config) spec.config = config;
      addColumnTest(rule.columnName, { accepted_values: spec });
      continue;
    }

    if (rule.ruleType === 'relationships' && rule.columnName && rule.toTable && rule.toColumn) {
      const parentModel = sanitizeTableAlias(rule.toTable.split('.').pop() ?? rule.toTable);
      const spec: Record<string, unknown> = {
        to: `ref('${parentModel}')`,
        field: rule.toColumn,
      };
      if (config) spec.config = config;
      addColumnTest(rule.columnName, { relationships: spec });
      continue;
    }

    // Regras cross_column, range e singular_sql viram testes singulares dbt Core puros (zero dependência externa!)
    const compiled = dqRuleToSql(rule);
    const dbtRefSql = compiled.replace(
      new RegExp(`"${targetTable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g'),
      `{{ ref('${modelName}') }}`
    );
    const slug = sanitizeTableAlias(rule.name, rule.ruleType);
    const severityHeader =
      rule.severity === 'warn' ? `{{ config(severity = 'warn') }}\n\n` : '';
    singularTests.push({
      fileName: `tests/assert_${modelName}_${slug}.sql`,
      ruleName: rule.name,
      sql: `${severityHeader}-- Regra DataAudit (${rule.ruleType}): ${rule.name}\n${dbtRefSql}\n`,
    });
  }

  // Monta lista ordenada de colunas (priorizando colunas com testes ou PII do Raio-X)
  const piiByCol = new Map(
    (tableReport?.piiScan.findings ?? []).map((f) => [f.columnName, f])
  );
  const allOrderedCols: string[] = [];
  const seen = new Set<string>();

  for (const colName of columnTestsMap.keys()) {
    if (!seen.has(colName)) {
      seen.add(colName);
      allOrderedCols.push(colName);
    }
  }
  for (const piiCol of piiByCol.keys()) {
    if (!seen.has(piiCol)) {
      seen.add(piiCol);
      allOrderedCols.push(piiCol);
    }
  }

  const columnsYaml = allOrderedCols.map((colName) => {
    const colEntry: Record<string, unknown> = { name: colName };
    const pii = piiByCol.get(colName);
    if (pii) {
      colEntry.meta = {
        pii: true,
        pii_type: pii.piiType,
        lgpd_category: pii.lgpdCategory,
        recommended_masking: pii.recommendedMasking,
      };
    }
    const tests = columnTestsMap.get(colName);
    if (tests && tests.length > 0) {
      colEntry.data_tests = tests;
    }
    return colEntry;
  });

  const modelObj: Record<string, unknown> = {
    name: modelName,
    description: `Contrato de auditoria gerado pelo DataAudit para a tabela "${targetTable}".`,
  };

  if (tableReport) {
    const confirmedPk = tableReport.grainDiscovery.confirmedKeys[0]?.columns;
    modelObj.meta = {
      dataaudit_health_score: tableReport.healthScore,
      row_count_audited: tableReport.profiling.rowCount,
      has_pii: tableReport.piiScan.hasPiiDetected,
      ...(confirmedPk ? { confirmed_grain: confirmedPk } : {}),
    };
  }

  if (columnsYaml.length > 0) {
    modelObj.columns = columnsYaml;
  }

  const schemaObject = {
    version: 2,
    models: [modelObj],
  };

  const yamlHeader = `# Gerado automaticamente pelo DataAudit (v0.4.0)\n# Modelo alvo: ${modelName}\n`;
  const schemaYaml =
    yamlHeader +
    dumpYaml(schemaObject, {
      indent: 2,
      lineWidth: 110,
      noRefs: true,
    });

  return {
    modelName,
    schemaYaml,
    singularTests,
  };
}
