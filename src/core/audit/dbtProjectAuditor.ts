import yaml from 'js-yaml';
import type {
  DbtProjectAuditFinding,
  DbtProjectAuditReport,
  DbtProjectFileEntry,
  DbtProjectGraph,
  DbtProjectNode,
} from '@/core/types';
import { sanitizeDbtSqlForLinter } from './dbtProjectParser';
import { lintSqlQuery } from './sqlLinterEngine';

function isModelNode(node: DbtProjectNode): boolean {
  return (
    node.layer === 'staging' ||
    node.layer === 'intermediate' ||
    node.layer === 'mart' ||
    node.layer === 'other'
  );
}

function hasPrimaryKeyTests(node: DbtProjectNode): boolean {
  // Verifica se alguma coluna possui unique + not_null, ou testes de unicidade no nível do modelo
  const hasColPk = node.columns.some((col) => {
    const set = new Set(col.tests.map((t) => t.toLowerCase()));
    return set.has('unique') && set.has('not_null');
  });
  if (hasColPk) return true;

  const modelSet = new Set(node.modelTests.map((t) => t.toLowerCase()));
  if (
    modelSet.has('dbt_utils.unique_combination_of_columns') ||
    modelSet.has('unique_combination_of_columns')
  ) {
    return true;
  }
  return modelSet.has('unique') && modelSet.has('not_null');
}

function generateMissingSchemaYaml(undocumentedModels: DbtProjectNode[]): string {
  if (undocumentedModels.length === 0) {
    return '# Todos os modelos do projeto dbt já possuem documentação em schema.yml.';
  }

  const models = undocumentedModels.map((m) => {
    const guessedPk = m.uniqueKey
      ? m.uniqueKey.split(',')[0].trim()
      : `${m.name.replace(/^(stg_|int_|fct_|dim_|mart_)/, '').replace(/s$/, '')}_id`;

    return {
      name: m.name,
      description: `TODO: Documentar regra de negócio e grão do modelo ${m.name}.`,
      columns: [
        {
          name: guessedPk,
          description: 'Chave primária do modelo.',
          data_tests: ['unique', 'not_null'],
        },
      ],
    };
  });

  return yaml.dump({ version: 2, models }, { lineWidth: 100, noRefs: true });
}

/**
 * Executa as 8 regras determinísticas de auditoria de projeto dbt:
 * 1) MODEL_MISSING_SCHEMA_DOC
 * 2) MODEL_MISSING_PRIMARY_KEY_TEST
 * 3) DIRECT_SOURCE_IN_MART
 * 4) STAGING_REFERENCES_STAGING
 * 5) HARDCODED_TABLE_REF
 * 6) INCREMENTAL_WITHOUT_UNIQUE_KEY
 * 7) SQL_ANTIPATTERN_IN_MODEL (reutilizando sqlLinterEngine!)
 * 8) ORPHAN_MODEL_OR_SOURCE
 */
export async function auditDbtProject(graph: DbtProjectGraph): Promise<DbtProjectAuditReport> {
  const startedAt = performance.now();
  const findings: DbtProjectAuditFinding[] = [];
  const nodeMap = new Map<string, DbtProjectNode>(graph.nodes.map((n) => [n.id, n]));

  const outCount = new Map<string, number>();
  for (const n of graph.nodes) outCount.set(n.id, 0);
  for (const e of graph.edges) {
    outCount.set(e.source, (outCount.get(e.source) ?? 0) + 1);
  }

  const undocumentedModels: DbtProjectNode[] = [];

  for (const node of graph.nodes) {
    // 1) MODEL_MISSING_SCHEMA_DOC
    if (isModelNode(node) && (!node.hasSchemaDoc || !node.description)) {
      undocumentedModels.push(node);
      findings.push({
        id: `doc_${node.id}`,
        ruleId: 'MODEL_MISSING_SCHEMA_DOC',
        severity: 'warn',
        title: `Modelo sem documentação em schema.yml: ${node.name}`,
        detail: node.hasSchemaDoc
          ? `O modelo "${node.name}" existe no YAML, mas não possui campo "description" preenchido.`
          : `O arquivo "${node.relativePath ?? node.name}" não possui entrada em nenhum arquivo *.yml do projeto.`,
        recommendation:
          'Documente o propósito, grão e colunas principais na aba "Gerar schema.yml" para manter governança e catálogo vivo.',
        affectedNodeIds: [node.id],
      });
    }

    // 2) MODEL_MISSING_PRIMARY_KEY_TEST (modelos mart/dim/fct)
    if (node.layer === 'mart' && !hasPrimaryKeyTests(node)) {
      findings.push({
        id: `pktest_${node.id}`,
        ruleId: 'MODEL_MISSING_PRIMARY_KEY_TEST',
        severity: 'fail',
        title: `Mart sem testes de PK (unique + not_null): ${node.name}`,
        detail: `O modelo analítico "${node.name}" não declara testes combinados de unicidade (unique) e nulidade (not_null) em schema.yml.`,
        recommendation:
          'Adicione data_tests: [unique, not_null] na chave primária (ou unique_combination_of_columns) para evitar fan-out silencioso em BI.',
        affectedNodeIds: [node.id],
      });
    }

    // 3) DIRECT_SOURCE_IN_MART
    if (node.layer === 'mart' && node.sources.length > 0) {
      const srcIds = node.sources
        .map((s) => `source.${s.sourceName}.${s.tableName}`)
        .filter((id) => nodeMap.has(id));
      findings.push({
        id: `direct_src_${node.id}`,
        ruleId: 'DIRECT_SOURCE_IN_MART',
        severity: 'fail',
        title: `Mart consome source direto sem Staging: ${node.name}`,
        detail: `"${node.name}" referencia diretamente ${node.sources.map((s) => `${s.sourceName}.${s.tableName}`).join(', ')} pulando a camada de staging.`,
        recommendation:
          'Crie um modelo stg_* para padronizar tipos, renomeações e limpeza antes de consumir na camada mart.',
        affectedNodeIds: [node.id, ...srcIds],
      });
    }

    // 4) STAGING_REFERENCES_STAGING
    if (node.layer === 'staging') {
      const stgParents = graph.edges
        .filter((e) => e.target === node.id)
        .map((e) => nodeMap.get(e.source))
        .filter((p): p is DbtProjectNode => Boolean(p && p.layer === 'staging'));

      if (stgParents.length > 0) {
        findings.push({
          id: `stg_stg_${node.id}`,
          ruleId: 'STAGING_REFERENCES_STAGING',
          severity: 'warn',
          title: `Staging depende de outro Staging: ${node.name}`,
          detail: `"${node.name}" faz ref() para ${stgParents.map((p) => p.name).join(', ')}. Modelos staging devem ler apenas sources (1:1).`,
          recommendation:
            'Mova joins ou transformações entre múltiplos stagings para a camada intermediate (int_*).',
          affectedNodeIds: [node.id, ...stgParents.map((p) => p.id)],
        });
      }
    }

    // 5) HARDCODED_TABLE_REF
    if ((isModelNode(node) || node.layer === 'snapshot') && node.hardcodedTables.length > 0) {
      findings.push({
        id: `hardcoded_${node.id}`,
        ruleId: 'HARDCODED_TABLE_REF',
        severity: 'fail',
        title: `Tabela hardcoded no SQL (quebra o DAG): ${node.name}`,
        detail: `Referência literal detectada fora de ref()/source(): ${node.hardcodedTables.join(', ')}.`,
        recommendation:
          'Substitua referências literais por {{ ref(\'modelo\') }} ou {{ source(\'origem\', \'tabela\') }} para garantir ordem de execução e lineage corretos.',
        affectedNodeIds: [node.id],
      });
    }

    // 6) INCREMENTAL_WITHOUT_UNIQUE_KEY
    if (isModelNode(node) && node.materialization === 'incremental' && !node.uniqueKey) {
      findings.push({
        id: `inc_uk_${node.id}`,
        ruleId: 'INCREMENTAL_WITHOUT_UNIQUE_KEY',
        severity: 'fail',
        title: `Modelo incremental sem unique_key: ${node.name}`,
        detail: `"${node.name}" usa materialized='incremental' sem configurar unique_key — reprocessamentos ou backfills duplicarão linhas.`,
        recommendation:
          'Configure unique_key=\'sua_pk\' no bloco {{ config(...) }} para habilitar merge/delete+insert idempotente.',
        affectedNodeIds: [node.id],
      });
    }

    // 7) SQL_ANTIPATTERN_IN_MODEL (reusa sqlLinterEngine estático)
    if (isModelNode(node) && node.rawSql) {
      const sanitizedSql = sanitizeDbtSqlForLinter(node.rawSql);
      const lint = await lintSqlQuery(sanitizedSql);
      for (const sf of lint.findings) {
        findings.push({
          id: `sql_${node.id}_${sf.ruleId}_${sf.id}`,
          ruleId: 'SQL_ANTIPATTERN_IN_MODEL',
          severity: sf.severity === 'fail' ? 'fail' : 'warn',
          title: `SQL Linter em ${node.name}: ${sf.title}`,
          detail: sf.explanation,
          recommendation: sf.suggestedFix,
          affectedNodeIds: [node.id],
          sqlRuleId: sf.ruleId,
        });
      }
    }

    // 8) ORPHAN_MODEL_OR_SOURCE
    const downstreamCount = outCount.get(node.id) ?? 0;
    if (
      downstreamCount === 0 &&
      (node.layer === 'source' || node.layer === 'staging' || node.layer === 'intermediate')
    ) {
      findings.push({
        id: `orphan_${node.id}`,
        ruleId: 'ORPHAN_MODEL_OR_SOURCE',
        severity: node.layer === 'source' ? 'info' : 'warn',
        title: `${node.layer === 'source' ? 'Source não utilizado' : 'Modelo sem consumidor downstream'}: ${node.name}`,
        detail: `"${node.name}" (${node.layer}) não é referenciado por nenhum modelo ou exposure no DAG.`,
        recommendation:
          'Verifique se o artefato está obsoleto ou se falta conectá-lo a um modelo downstream.',
        affectedNodeIds: [node.id],
      });
    }
  }

  const counts = {
    fail: findings.filter((f) => f.severity === 'fail').length,
    warn: findings.filter((f) => f.severity === 'warn').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  const score = Math.max(0, 100 - counts.fail * 15 - counts.warn * 6 - counts.info * 2);

  return {
    score,
    counts,
    findings,
    missingSchemaYaml: generateMissingSchemaYaml(undocumentedModels),
    executionTimeMs: performance.now() - startedAt,
  };
}

/**
 * Projeto dbt sintético embutido (1-clique Demo) contendo sources, staging, intermediate,
 * marts, snapshot, exposure e anti-patterns clássicos de produção.
 */
export function createDemoDbtProjectFiles(): DbtProjectFileEntry[] {
  return [
    {
      relativePath: 'dbt_project.yml',
      content: `name: 'dataaudit_ecommerce'
version: '1.2.0'
config-version: 2

models:
  dataaudit_ecommerce:
    staging:
      +materialized: view
    intermediate:
      +materialized: ephemeral
    marts:
      +materialized: table
`,
    },
    {
      relativePath: 'models/staging/sources.yml',
      content: `version: 2

sources:
  - name: raw_erp
    description: Dados brutos ingeridos do ERP de pedidos.
    tables:
      - name: orders
        description: Pedidos transacionais brutos.
      - name: customers
        description: Cadastro de clientes CRM.
      - name: legacy_unused_log
        description: Tabela legada sem uso atual.
`,
    },
    {
      relativePath: 'models/staging/schema.yml',
      content: `version: 2

models:
  - name: stg_orders
    description: Pedidos padronizados com tipos explícitos.
    columns:
      - name: order_id
        data_tests:
          - unique
          - not_null
  - name: stg_customers
    description: Clientes deduplicados do CRM.
    columns:
      - name: customer_id
        data_tests:
          - unique
          - not_null
`,
    },
    {
      relativePath: 'models/staging/stg_orders.sql',
      content: `SELECT
  order_id,
  customer_id,
  status,
  CAST(gross_amount AS DECIMAL(12, 2)) AS gross_amount,
  CAST(discount_amount AS DECIMAL(12, 2)) AS discount_amount,
  created_at
FROM {{ source('raw_erp', 'orders') }}
`,
    },
    {
      relativePath: 'models/staging/stg_customers.sql',
      content: `SELECT
  customer_id,
  segment,
  region,
  updated_at
FROM {{ source('raw_erp', 'customers') }}
`,
    },
    {
      relativePath: 'models/staging/stg_orders_enriched.sql',
      content: `-- Anti-pattern: staging referenciando outro staging + sem schema.yml
SELECT
  o.order_id,
  o.customer_id,
  c.segment,
  o.gross_amount
FROM {{ ref('stg_orders') }} o
LEFT JOIN {{ ref('stg_customers') }} c
  ON o.customer_id = c.customer_id
`,
    },
    {
      relativePath: 'models/intermediate/int_order_metrics.sql',
      content: `SELECT
  o.order_id,
  o.customer_id,
  o.gross_amount,
  o.discount_amount / o.gross_amount AS discount_rate,
  o.created_at
FROM {{ ref('stg_orders') }} o
LEFT JOIN {{ ref('stg_customers') }} c
  ON o.customer_id = c.customer_id
WHERE c.region = 'Sudeste'
`,
    },
    {
      relativePath: 'models/marts/schema.yml',
      content: `version: 2

models:
  - name: dim_customers
    description: Dimensão conformada de clientes ativos.
    columns:
      - name: customer_id
        data_tests:
          - unique
          - not_null

exposures:
  - name: exec_revenue_dashboard
    type: dashboard
    depends_on:
      - ref('fct_orders')
      - ref('dim_customers')
`,
    },
    {
      relativePath: 'models/marts/dim_customers.sql',
      content: `SELECT
  customer_id,
  segment,
  region,
  updated_at
FROM {{ ref('stg_customers') }}
`,
    },
    {
      relativePath: 'models/marts/fct_orders.sql',
      content: `{{ config(materialized='incremental') }}

SELECT *
FROM {{ ref('int_order_metrics') }} m
LEFT JOIN raw_erp.manual_adjustments adj
  ON m.order_id = adj.order_id
`,
    },
    {
      relativePath: 'models/marts/fct_raw_audit.sql',
      content: `-- Anti-pattern: Mart consumindo source direto sem passar por staging
SELECT
  order_id,
  gross_amount
FROM {{ source('raw_erp', 'orders') }}
`,
    },
    {
      relativePath: 'snapshots/snap_customers.sql',
      content: `{% snapshot snap_customers %}
{{ config(unique_key='customer_id', strategy='timestamp', updated_at='updated_at') }}
SELECT * FROM {{ source('raw_erp', 'customers') }}
{% endsnapshot %}
`,
    },
  ];
}
