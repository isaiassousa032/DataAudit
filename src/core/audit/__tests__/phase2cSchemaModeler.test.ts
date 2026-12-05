// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import type { DataEngine } from '@/core/engine';
import {
  exportModelToDbml,
  extractModelFromDuckdbTables,
  lintSchemaModel,
  parseDbmlToModel,
  parseSqlDdlToModel,
  validateModelFksInDuckdb,
} from '@/core/audit';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
} from '@/core/exporters';
import type { SchemaModelGraph } from '@/core/types';

function createTestEngineAdapter(core: NativeDuckDBCore): DataEngine {
  return {
    capabilities: {
      runtime: 'electron-native',
      supportsDirectDiskPaths: true,
      supportsGlobPatterns: true,
      supportsDuckdbAttach: true,
      supportsDiskSpilling: true,
      supportsNativeInterrupt: true,
      recommendedMaxFileSizeMb: null,
    },
    async initialize() {
      await core.initialize();
    },
    getSnapshot() {
      return core.getSnapshot();
    },
    subscribe(listener) {
      listener(core.getSnapshot());
      return () => undefined;
    },
    registerSource: (req) => core.registerSource(req),
    listXlsxSheets: (src) => core.listXlsxSheets(src),
    removeSource: (alias) => core.removeSource(alias),
    listTables: () => core.listTables(),
    executeQuery: (sql, opts) => core.executeQuery(sql, opts),
    cancelQuery: async (reqId) => core.cancelActiveQuery(reqId),
    updateRuntimeLimits: async (limits) => {
      await core.updateLimits(limits);
    },
    resetSession: async () => {
      await core.resetSession();
    },
    dispose: async () => {
      core.dispose();
    },
  };
}

describe('Fase 2C — Modelagem ER / Star Schema (Parsers, 10 Regras Linter & FK Runtime DuckDB)', () => {
  const core = new NativeDuckDBCore();
  const engine = createTestEngineAdapter(core);

  beforeAll(async () => {
    await engine.initialize();
  });

  afterAll(async () => {
    await engine.dispose();
  });

  it('parseia SQL DDL com DECIMAL(12, 2), PK/FK inline, table-level e ALTER TABLE', () => {
    const ddl = `
      CREATE TABLE dim_customer (
        customer_id INTEGER PRIMARY KEY,
        segment VARCHAR NOT NULL
      );

      CREATE TABLE dim_product (
        product_id INTEGER,
        sku VARCHAR NOT NULL,
        PRIMARY KEY (product_id)
      );

      CREATE TABLE fct_sales (
        sale_id BIGINT PRIMARY KEY,
        customer_id INTEGER REFERENCES dim_customer(customer_id),
        product_id INTEGER,
        net_amount DECIMAL(12, 2) NOT NULL,
        FOREIGN KEY (product_id) REFERENCES dim_product(product_id)
      );

      CREATE TABLE dim_channel (
        channel_id INTEGER PRIMARY KEY,
        channel_name VARCHAR
      );

      ALTER TABLE fct_sales ADD COLUMN channel_id INTEGER;
      ALTER TABLE fct_sales ADD CONSTRAINT fk_channel FOREIGN KEY (channel_id) REFERENCES dim_channel(channel_id);
    `;

    const model = parseSqlDdlToModel(ddl);
    expect(model.parseWarnings).toHaveLength(0);
    expect(model.tables.map((t) => t.name)).toEqual([
      'dim_customer',
      'dim_product',
      'fct_sales',
      'dim_channel',
    ]);
    expect(model.relationships).toHaveLength(3);

    const sales = model.tables.find((t) => t.name === 'fct_sales')!;
    expect(sales.role).toBe('fact');
    expect(sales.columns.find((c) => c.name === 'net_amount')?.type).toBe('DECIMAL(12, 2)');
    expect(sales.columns.find((c) => c.name === 'customer_id')?.isForeignKey).toBe(true);
    expect(sales.columns.find((c) => c.name === 'sale_id')?.isPrimaryKey).toBe(true);
  });

  it('parseia DBML com aliases, refs inline/standalone e suporta roundtrip via exportModelToDbml', () => {
    const dbml = `
      // Star Schema limpo
      Table dim_customer as dc {
        customer_id integer [pk]
        segment varchar [not null]
        indexes {
          (segment)
        }
      }

      Table dim_store {
        store_id integer [pk]
        city varchar
      }

      Table fct_orders {
        order_id bigint [pk]
        customer_id integer [ref: > dim_customer.customer_id]
        store_id integer
        gross_amount decimal(12,2) [not null]
      }

      Ref: fct_orders.store_id > dim_store.store_id
    `;

    const parsed = parseDbmlToModel(dbml);
    expect(parsed.tables).toHaveLength(3);
    expect(parsed.relationships).toHaveLength(2);
    expect(parsed.tables.find((t) => t.name === 'fct_orders')?.role).toBe('fact');
    expect(parsed.tables.find((t) => t.name === 'dim_customer')?.role).toBe('dimension');

    // Star Schema limpo deve obter score 100 sem fails/warns
    const cleanReport = lintSchemaModel(parsed);
    expect(cleanReport.counts.fail).toBe(0);
    expect(cleanReport.counts.warn).toBe(0);
    expect(cleanReport.score).toBe(100);

    // Roundtrip export DBML -> re-parse mantém tabelas e relacionamentos
    const exportedDbml = exportModelToDbml(parsed);
    expect(exportedDbml).toContain('Table "fct_orders"');
    expect(exportedDbml).toContain('Ref: "fct_orders".customer_id > "dim_customer".customer_id');

    const reparsed = parseDbmlToModel(exportedDbml);
    expect(reparsed.tables).toHaveLength(3);
    expect(reparsed.relationships).toHaveLength(2);
  });

  it('detecta todas as 10 regras determinísticas do Linter ER / Star Schema', () => {
    const dirtyDdl = `
      CREATE TABLE dim_department (
        department_id INTEGER PRIMARY KEY,
        department_name VARCHAR
      );

      CREATE TABLE dim_category (
        category_id INTEGER PRIMARY KEY,
        department_id INTEGER REFERENCES dim_department(department_id)
      );

      CREATE TABLE dim_product (
        product_id INTEGER PRIMARY KEY,
        category_id INTEGER REFERENCES dim_category(category_id)
      );

      CREATE TABLE dim_customer (
        customer_id INTEGER PRIMARY KEY,
        segment VARCHAR
      );

      CREATE TABLE fct_sales (
        sale_id BIGINT PRIMARY KEY,
        customer_id INTEGER REFERENCES dim_customer(customer_id),
        product_id VARCHAR REFERENCES dim_product(product_id),
        customer_email VARCHAR,
        attr_a VARCHAR,
        attr_b VARCHAR,
        attr_c VARCHAR,
        attr_d VARCHAR,
        attr_e VARCHAR,
        attr_f VARCHAR,
        net_amount DECIMAL(12, 2)
      );

      CREATE TABLE fct_returns (
        return_id BIGINT PRIMARY KEY,
        sale_id BIGINT REFERENCES fct_sales(sale_id),
        customer_id INTEGER REFERENCES dim_customer(customer_id),
        refund_amount DECIMAL(12, 2)
      );

      CREATE TABLE stg_orphan_log (
        event_ts TIMESTAMP,
        payload VARCHAR
      );

      CREATE TABLE LegacyCamelTable (
        legacy_id INTEGER PRIMARY KEY,
        other_id INTEGER REFERENCES dim_cycle_b(other_id)
      );

      CREATE TABLE dim_cycle_b (
        other_id INTEGER PRIMARY KEY,
        legacy_id INTEGER REFERENCES LegacyCamelTable(legacy_id)
      );

      -- Duplicata intencional de FK
      ALTER TABLE fct_returns ADD FOREIGN KEY (customer_id) REFERENCES dim_customer(customer_id);
    `;

    const model = parseSqlDdlToModel(dirtyDdl);
    const report = lintSchemaModel(model);
    const ruleIds = new Set(report.findings.map((f) => f.ruleId));

    expect(ruleIds.has('MISSING_PRIMARY_KEY')).toBe(true); // stg_orphan_log
    expect(ruleIds.has('FACT_TO_FACT_JOIN')).toBe(true); // fct_returns -> fct_sales
    expect(ruleIds.has('SNOWFLAKE_DEPTH')).toBe(true); // fct_sales -> dim_product -> dim_category -> dim_department
    expect(ruleIds.has('STRUCTURAL_CHASM_TRAP')).toBe(true); // fct_sales & fct_returns -> dim_customer
    expect(ruleIds.has('ORPHAN_TABLE')).toBe(true); // stg_orphan_log
    expect(ruleIds.has('FK_TYPE_MISMATCH')).toBe(true); // product_id VARCHAR vs INTEGER
    expect(ruleIds.has('WIDE_FACT_TABLE')).toBe(true); // >= 6 colunas textuais em fct_sales
    expect(ruleIds.has('PII_IN_FACT_TABLE')).toBe(true); // customer_email em fct_sales
    expect(ruleIds.has('NAMING_CONVENTION_DRIFT')).toBe(true); // LegacyCamelTable + snake_case
    expect(ruleIds.has('DUPLICATE_OR_CIRCULAR_REF')).toBe(true); // duplicata + ciclo LegacyCamelTable <-> dim_cycle_b
    expect(report.score).toBeLessThan(50);
  });

  it('extrai modelo do catálogo DuckDB real e valida chaves órfãs em runtime (LEFT ANTI JOIN)', async () => {
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE dim_customer AS
      SELECT * FROM (VALUES (1, 'Enterprise'), (2, 'SMB')) AS t(customer_id, segment);

      CREATE OR REPLACE TABLE dim_product AS
      SELECT * FROM (VALUES (101, 'Notebook'), (102, 'Mouse')) AS t(product_id, product_name);

      CREATE OR REPLACE TABLE fct_sales AS
      SELECT * FROM (VALUES
        (10, 1, '101', 1500.0),
        (11, 2, '102', 200.0),
        (12, 999, '101', 500.0),
        (13, 888, '0101', 750.0)
      ) AS t(sale_id, customer_id, product_id, amount);
    `);

    const liveTables = await engine.listTables();
    const graph = extractModelFromDuckdbTables(liveTables);
    expect(graph.tables.length).toBeGreaterThanOrEqual(3);

    const custRel = graph.relationships.find(
      (r) => r.fromTable === 'fct_sales' && r.toTable === 'dim_customer'
    );
    const prodRel = graph.relationships.find(
      (r) => r.fromTable === 'fct_sales' && r.toTable === 'dim_product'
    );
    expect(custRel).toBeDefined();
    expect(prodRel).toBeDefined();

    // Também testa comportamento `skipped` para tabela ausente no DuckDB
    const extendedGraph: SchemaModelGraph = {
      ...graph,
      relationships: [
        ...graph.relationships,
        {
          id: 'rel_missing_tbl',
          fromTable: 'fct_sales',
          fromColumn: 'customer_id',
          toTable: 'dim_nonexistent',
          toColumn: 'customer_id',
          cardinality: 'N:1',
        },
      ],
    };

    const checks = await validateModelFksInDuckdb(engine, extendedGraph);
    const custCheck = checks.find((c) => c.relationshipId === custRel!.id)!;
    const prodCheck = checks.find((c) => c.relationshipId === prodRel!.id)!;
    const skippedCheck = checks.find((c) => c.relationshipId === 'rel_missing_tbl')!;

    // 999 e 888 são órfãos em dim_customer
    expect(custCheck.status).toBe('fail');
    expect(custCheck.orphanRowCount).toBe(2);
    expect(custCheck.totalNonNullFkRows).toBe(4);
    expect(custCheck.orphanRatio).toBeCloseTo(0.5, 4);

    // '0101' != '101' (leading-zero mismatch capturado como FK órfã!)
    expect(prodCheck.status).toBe('fail');
    expect(prodCheck.orphanRowCount).toBe(1);

    // Tabela inexistente marcada como skipped
    expect(skippedCheck.status).toBe('skipped');

    // investigationSql deve executar sem erro no DuckDB retornando exatamente as 2 linhas órfãs
    const invRes = await engine.executeQuery(custCheck.investigationSql);
    expect(invRes.rows).toHaveLength(2);
    expect(invRes.rows.map((r) => Number(r.customer_id)).sort()).toEqual([888, 999]);

    // Exportadores Markdown & JSON incluem a seção 10 (Modelagem ER / Star Schema)
    const lintReport = { ...lintSchemaModel(graph), runtimeFkChecks: checks };
    const md = exportAuditReportToMarkdown({
      schemaModel: graph,
      schemaModelLint: lintReport,
      options: { redactRowSamples: true },
    });
    expect(md).toContain('## 10. Auditoria de Modelagem ER / Star Schema');
    expect(md).toContain('Validação Runtime de Integridade Referencial (DuckDB)');
    expect(md).toContain('fct_sales.customer_id');

    const json = JSON.parse(
      exportAuditReportToJson({
        schemaModel: graph,
        schemaModelLint: lintReport,
        options: { redactRowSamples: true },
      })
    );
    expect(json.schemaModelLint.runtimeFkChecks).toHaveLength(checks.length);
  });
});
