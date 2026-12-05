// @vitest-environment node
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  auditDbtProject,
  computeDbtLineage,
  createDemoDbtProjectFiles,
  parseDbtProjectFiles,
} from '@/core/audit';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
} from '@/core/exporters';
import type { DbtProjectFileEntry } from '@/core/types';

describe('Fase 3A — Leitor Local de Projetos dbt (DAG, Lineage & Auditoria 8 Regras)', () => {
  it('parseia o Projeto Demo (incluindo prefixo webkitdirectory), constrói DAG e calcula lineage Upstream/Downstream', async () => {
    const prefixed = createDemoDbtProjectFiles().map((f) => ({
      relativePath: `meu_repo_dbt/${f.relativePath}`,
      content: f.content,
    }));

    const graph = parseDbtProjectFiles(prefixed, 'meu_repo_dbt');
    expect(graph.projectName).toBe('dataaudit_ecommerce');
    expect(graph.projectVersion).toBe('1.2.0');
    expect(graph.parseWarnings).toHaveLength(0);
    expect(graph.stats.totalSources).toBe(3);
    expect(graph.stats.totalModels).toBe(7);
    expect(graph.stats.totalSnapshots).toBe(1);
    expect(graph.stats.totalExposures).toBe(1);

    // Lineage de int_order_metrics deve incluir stg_orders, stg_customers + raw_erp.orders/customers no Upstream
    // e fct_orders + exec_revenue_dashboard no Downstream
    const lineage = computeDbtLineage(graph, 'model.int_order_metrics');
    expect(lineage.upstream.has('model.stg_orders')).toBe(true);
    expect(lineage.upstream.has('model.stg_customers')).toBe(true);
    expect(lineage.upstream.has('source.raw_erp.orders')).toBe(true);
    expect(lineage.upstream.has('source.raw_erp.customers')).toBe(true);
    expect(lineage.downstream.has('model.fct_orders')).toBe(true);
    expect(lineage.downstream.has('exposure.exec_revenue_dashboard')).toBe(true);

    // Audita todas as 8 regras no Projeto Demo
    const report = await auditDbtProject(graph);
    const ruleIds = new Set(report.findings.map((f) => f.ruleId));

    expect(ruleIds.has('MODEL_MISSING_SCHEMA_DOC')).toBe(true); // stg_orders_enriched, int_order_metrics, fct_orders, fct_raw_audit
    expect(ruleIds.has('MODEL_MISSING_PRIMARY_KEY_TEST')).toBe(true); // fct_orders, fct_raw_audit
    expect(ruleIds.has('DIRECT_SOURCE_IN_MART')).toBe(true); // fct_raw_audit -> source raw_erp.orders
    expect(ruleIds.has('STAGING_REFERENCES_STAGING')).toBe(true); // stg_orders_enriched -> stg_orders/stg_customers
    expect(ruleIds.has('HARDCODED_TABLE_REF')).toBe(true); // fct_orders -> raw_erp.manual_adjustments
    expect(ruleIds.has('INCREMENTAL_WITHOUT_UNIQUE_KEY')).toBe(true); // fct_orders incremental sem unique_key
    expect(ruleIds.has('SQL_ANTIPATTERN_IN_MODEL')).toBe(true); // LEFT JOIN no WHERE + divisão sem NULLIF + SELECT *
    expect(ruleIds.has('ORPHAN_MODEL_OR_SOURCE')).toBe(true); // raw_erp.legacy_unused_log + stg_orders_enriched

    // Verifica que o YAML gerado para modelos sem documentação é YAML v2 válido
    const parsedMissingYaml = yaml.load(report.missingSchemaYaml) as {
      version: number;
      models: Array<{ name: string }>;
    };
    expect(parsedMissingYaml.version).toBe(2);
    expect(parsedMissingYaml.models.some((m) => m.name === 'fct_orders')).toBe(true);

    // Exportadores Markdown e JSON incluem seção 11
    const md = exportAuditReportToMarkdown({
      dbtProject: graph,
      dbtAudit: report,
      options: { redactRowSamples: true },
    });
    expect(md).toContain('## 11. Auditoria de Projeto dbt');
    expect(md).toContain('dataaudit_ecommerce');
    expect(md).toContain('INCREMENTAL_WITHOUT_UNIQUE_KEY');

    const json = JSON.parse(
      exportAuditReportToJson({
        dbtProject: graph,
        dbtAudit: report,
        options: { redactRowSamples: true },
      })
    );
    expect(json.dbtAudit.counts.fail).toBeGreaterThan(0);
  });

  it('produz 0 falsos positivos (score 100) em projeto dbt limpo com CTEs, EXTRACT(... FROM ...) e IS DISTINCT FROM', async () => {
    const cleanFiles: DbtProjectFileEntry[] = [
      {
        relativePath: 'dbt_project.yml',
        content: `name: 'clean_analytics'\nversion: '1.0.0'\nmodels:\n  clean_analytics:\n    staging:\n      +materialized: view\n    marts:\n      +materialized: table\n`,
      },
      {
        relativePath: 'models/staging/sources.yml',
        content: `version: 2\nsources:\n  - name: erp\n    tables:\n      - name: orders\n        description: Pedidos ERP.\n`,
      },
      {
        relativePath: 'models/staging/schema.yml',
        content: `version: 2\nmodels:\n  - name: stg_orders\n    description: Pedidos padronizados.\n    columns:\n      - name: order_id\n        data_tests: [unique, not_null]\n`,
      },
      {
        relativePath: 'models/staging/stg_orders.sql',
        content: `WITH base AS (
  SELECT
    order_id,
    EXTRACT(YEAR FROM created_at) AS order_year,
    gross_amount,
    discount_amount
  FROM {{ source('erp', 'orders') }}
  WHERE status IS DISTINCT FROM 'TEST'
)
SELECT
  order_id,
  order_year,
  gross_amount,
  discount_amount / NULLIF(gross_amount, 0) AS discount_ratio
FROM base
`,
      },
      {
        relativePath: 'models/marts/schema.yml',
        content: `version: 2\nmodels:\n  - name: fct_orders\n    description: Tabela fato de pedidos.\n    columns:\n      - name: order_id\n        data_tests: [unique, not_null]\n`,
      },
      {
        relativePath: 'models/marts/fct_orders.sql',
        content: `{{ config(materialized='incremental', unique_key='order_id') }}

SELECT
  order_id,
  order_year,
  gross_amount,
  discount_ratio
FROM {{ ref('stg_orders') }}
`,
      },
    ];

    const graph = parseDbtProjectFiles(cleanFiles, 'clean_analytics');
    const report = await auditDbtProject(graph);

    expect(report.counts.fail).toBe(0);
    expect(report.counts.warn).toBe(0);
    expect(report.counts.info).toBe(0);
    expect(report.score).toBe(100);
    expect(report.missingSchemaYaml).toContain('Todos os modelos');
  });

  it('enriquece materialização e unique_key quando target/manifest.json está presente', async () => {
    const files: DbtProjectFileEntry[] = [
      {
        relativePath: 'dbt_project.yml',
        content: `name: 'manifest_proj'\n`,
      },
      {
        relativePath: 'models/marts/fct_events.sql',
        content: `SELECT event_id FROM {{ source('raw', 'events') }}`,
      },
      {
        relativePath: 'target/manifest.json',
        content: JSON.stringify({
          nodes: {
            'model.manifest_proj.fct_events': {
              resource_type: 'model',
              name: 'fct_events',
              description: 'Eventos via manifest',
              config: {
                materialized: 'incremental',
                unique_key: 'event_id',
              },
            },
          },
        }),
      },
    ];

    const graph = parseDbtProjectFiles(files, 'manifest_proj');
    expect(graph.loadedFromManifest).toBe(true);
    const node = graph.nodes.find((n) => n.id === 'model.fct_events')!;
    expect(node.materialization).toBe('incremental');
    expect(node.uniqueKey).toBe('event_id');

    const report = await auditDbtProject(graph);
    // Não deve disparar INCREMENTAL_WITHOUT_UNIQUE_KEY porque manifest.json forneceu unique_key
    expect(report.findings.some((f) => f.ruleId === 'INCREMENTAL_WITHOUT_UNIQUE_KEY')).toBe(false);
  });
});
