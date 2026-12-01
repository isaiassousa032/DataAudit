// @vitest-environment node
import path from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import type { DataEngine } from '@/core/engine';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
  exportDqContractToDbt,
} from '@/core/exporters';
import type { AuditDqRule } from '@/core/types';
import {
  analyzeJoinSteps,
  executeDqContractSuite,
  lintSqlQuery,
  runTableAudit,
  suggestDqRulesFromAuditReport,
} from '../index';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'generated');

function wrapNativeCoreAsDataEngine(core: NativeDuckDBCore): DataEngine {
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

describe('Fase 1B — JOIN Visualizer, SQL Linter, Contratos DQ & Exportadores (DuckDB Nativo Real)', () => {
  const core = new NativeDuckDBCore();
  const engine = wrapNativeCoreAsDataEngine(core);

  beforeAll(async () => {
    await engine.initialize();
    await engine.registerSource({
      format: 'parquet',
      alias: 'dirty_orders',
      filePaths: [path.join(FIXTURES_DIR, 'dirty_orders.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'clean_orders',
      filePaths: [path.join(FIXTURES_DIR, 'clean_orders.parquet')],
    });

    // Tabelas relacionais para testar Fan-out, Chasm Trap e NOT IN com NULL real
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE t_orders AS
      SELECT * FROM (VALUES
        (1, 100.0, 'PAID'),
        (2, 200.0, 'PAID'),
        (3, 150.0, 'PENDING')
      ) AS t(order_id, order_total, status);

      CREATE OR REPLACE TABLE t_payments AS
      SELECT * FROM (VALUES
        (10, 1, 60.0, 'PIX'),
        (11, 1, 40.0, 'CARD'),
        (12, 2, 200.0, 'CARD'),
        (13, 3, 150.0, 'BOLETO')
      ) AS t(payment_id, order_id, amount, method);

      CREATE OR REPLACE TABLE t_shipments AS
      SELECT * FROM (VALUES
        (20, 1, 'CORREIOS'),
        (21, 1, 'JADLOG'),
        (22, 2, 'LOGGI'),
        (23, 2, 'LOGGI'),
        (24, 3, 'CORREIOS')
      ) AS t(shipment_id, order_id, carrier);

      CREATE OR REPLACE TABLE t_blacklist AS
      SELECT * FROM (VALUES (99), (NULL::INTEGER)) AS t(blocked_order_id);
    `);
  });

  afterAll(async () => {
    await engine.dispose();
  });

  it('detecta Fan-out, Chasm Trap e valida CTE pré-agregada sem explosão no JOIN Visualizer', async () => {
    const fanout = await analyzeJoinSteps(
      engine,
      `SELECT o.order_id, SUM(o.order_total) AS rev
       FROM t_orders o
       LEFT JOIN t_payments p ON o.order_id = p.order_id
       GROUP BY o.order_id;`
    );
    expect(fanout.baseRowCount).toBe(3);
    expect(fanout.finalRowCount).toBe(4);
    expect(fanout.hasFanout).toBe(true);
    expect(fanout.hasPotentialChasmTrap).toBe(false);
    expect(fanout.steps[1].duplicateSamples?.[0]?.keyValues.order_id).toBe(1);

    const chasm = await analyzeJoinSteps(
      engine,
      `SELECT o.order_id, SUM(p.amount)
       FROM t_orders o
       LEFT JOIN t_payments p ON o.order_id = p.order_id
       LEFT JOIN t_shipments s ON o.order_id = s.order_id
       GROUP BY o.order_id;`
    );
    expect(chasm.baseRowCount).toBe(3);
    expect(chasm.finalRowCount).toBe(7); // order 1: 2x2=4, order 2: 1x2=2, order 3: 1x1=1 -> 7
    expect(chasm.hasFanout).toBe(true);
    expect(chasm.hasPotentialChasmTrap).toBe(true);

    const safeCte = await analyzeJoinSteps(
      engine,
      `WITH pay_agg AS (
         SELECT order_id, SUM(amount) AS paid_amount FROM t_payments GROUP BY order_id
       )
       SELECT o.order_id, o.order_total, p.paid_amount
       FROM t_orders o
       LEFT JOIN pay_agg p ON o.order_id = p.order_id;`
    );
    expect(safeCte.baseRowCount).toBe(3);
    expect(safeCte.finalRowCount).toBe(3);
    expect(safeCte.hasFanout).toBe(false);
    expect(safeCte.overallExpansionFactor).toBe(1);
  });

  it('detecta todos os 6 anti-patterns SQL (incluindo NOT IN com NULL confirmado no DuckDB) sem falsos positivos', async () => {
    const buggySql = `
      SELECT DISTINCT ON (o.status) *,
        SUM(o.order_total) / SUM(p.amount) AS ratio,
        AVG(p.avg_ticket) AS mean_of_means
      FROM t_orders o
      LEFT JOIN t_payments p ON o.order_id = p.order_id
      WHERE p.method = 'CARD'
        AND o.order_id NOT IN (SELECT blocked_order_id FROM t_blacklist)
    `;

    const lint = await lintSqlQuery(buggySql, engine);
    const ruleIds = new Set(lint.findings.map((f) => f.ruleId));

    expect(ruleIds.has('LEFT_JOIN_FILTERED_IN_WHERE')).toBe(true);
    expect(ruleIds.has('NOT_IN_NULLABLE_SUBQUERY')).toBe(true);
    expect(ruleIds.has('DIVISION_WITHOUT_NULLIF')).toBe(true);
    expect(ruleIds.has('AVG_OF_AGGREGATE_RISK')).toBe(true);
    expect(ruleIds.has('NONDETERMINISTIC_ORDER_OR_DISTINCT_ON')).toBe(true);
    expect(ruleIds.has('SELECT_STAR_IN_MODEL')).toBe(true);

    // Verifica que NOT IN foi elevado para FAIL com evidência runtime do DuckDB!
    const notInFinding = lint.findings.find((f) => f.ruleId === 'NOT_IN_NULLABLE_SUBQUERY');
    expect(notInFinding?.severity).toBe('fail');
    expect(notInFinding?.runtimeEvidence).toContain('1 valor(es) NULL');
    expect(lint.runtimeChecksExecuted).toBe(1);

    // Query limpa bem escrita: 0 falsos positivos!
    const cleanSql = `
      SELECT
        o.order_id,
        COUNT(*) AS total_rows,
        SUM(o.order_total) / NULLIF(SUM(p.amount), 0) AS ratio,
        o.order_total / 100.0 AS pct_factor
      FROM t_orders o
      LEFT JOIN t_payments p ON o.order_id = p.order_id AND p.method = 'CARD'
      WHERE p.order_id IS NULL
      GROUP BY o.order_id, o.order_total
      ORDER BY o.order_id ASC
      LIMIT 10;
    `;
    const cleanLint = await lintSqlQuery(cleanSql, engine);
    expect(cleanLint.findings).toHaveLength(0);
  });

  it('executa contratos DQ (incl. cross_column com ignore_nulls vs fail_on_null) e gera sugestões do Raio-X', async () => {
    const dirtyReport = await runTableAudit(engine, 'dirty_orders');
    const suggested = suggestDqRulesFromAuditReport(dirtyReport);

    expect(suggested.some((r) => r.ruleType === 'unique' && r.columnName === 'order_id')).toBe(true);
    expect(suggested.some((r) => r.ruleType === 'range' && r.columnName === 'amount')).toBe(true);
    expect(suggested.some((r) => r.ruleType === 'cross_column')).toBe(true);

    const dirtyExec = await executeDqContractSuite(engine, 'dirty_orders', suggested);
    expect(dirtyExec.overallStatus).toBe('fail');

    const crossRes = dirtyExec.results.find((r) => r.ruleType === 'cross_column');
    // order_id 1003 tem delivered_at < created_at; order_id 1004 tem delivered_at NULL (ignorado em ignore_nulls)
    expect(crossRes?.status).toBe('fail');
    expect(crossRes?.failingRowCount).toBe(1);

    // Mesma regra cross_column com fail_on_null captura 1003 + 1004 = 2 falhas
    const strictCrossRule: AuditDqRule = {
      id: 'strict_cross',
      name: 'Entrega >= Criação (sem nulos)',
      ruleType: 'cross_column',
      targetTable: 'dirty_orders',
      assertionExpression: '"delivered_at" >= "created_at"',
      nullBehavior: 'fail_on_null',
      severity: 'error',
    };
    const strictExec = await executeDqContractSuite(engine, 'dirty_orders', [strictCrossRule]);
    expect(strictExec.results[0]?.failingRowCount).toBe(2);

    // Contrato equivalente sobre clean_orders deve passar 100%
    const cleanReport = await runTableAudit(engine, 'clean_orders');
    const cleanSuggested = suggestDqRulesFromAuditReport(cleanReport);
    const cleanExec = await executeDqContractSuite(engine, 'clean_orders', cleanSuggested);
    expect(cleanExec.overallStatus).toBe('pass');
    expect(cleanExec.failedCount).toBe(0);
  });

  it('exporta dbt schema.yml válido e gera relatórios Markdown/JSON sem vazar PII quando redactRowSamples=true', async () => {
    const dirtyReport = await runTableAudit(engine, 'dirty_orders');
    const rules: AuditDqRule[] = [
      ...suggestDqRulesFromAuditReport(dirtyReport),
      {
        id: 'acc_status',
        name: 'Status permitidos',
        ruleType: 'accepted_values',
        targetTable: 'dirty_orders',
        columnName: 'status',
        acceptedValues: ['PAID', 'PENDING', 'CANCELLED'],
        severity: 'warn',
      },
      {
        id: 'rel_orders',
        name: 'FK para t_orders',
        ruleType: 'relationships',
        targetTable: 'dirty_orders',
        columnName: 'order_id',
        toTable: 't_orders',
        toColumn: 'order_id',
        severity: 'error',
      },
    ];

    const dbtBundle = exportDqContractToDbt({
      targetTable: 'dirty_orders',
      rules,
      tableReport: dirtyReport,
    });

    const parsedYaml = parseYaml(dbtBundle.schemaYaml) as {
      version: number;
      models: Array<{
        name: string;
        columns: Array<{ name: string; data_tests?: unknown[]; meta?: Record<string, unknown> }>;
      }>;
    };

    expect(parsedYaml.version).toBe(2);
    expect(parsedYaml.models[0].name).toBe('dirty_orders');
    const orderIdCol = parsedYaml.models[0].columns.find((c) => c.name === 'order_id');
    expect(orderIdCol?.data_tests).toContain('unique');
    expect(orderIdCol?.data_tests).toContain('not_null');
    const cpfCol = parsedYaml.models[0].columns.find((c) => c.name === 'customer_cpf');
    expect(cpfCol?.meta?.pii).toBe(true);
    // cross_column e range viram testes singulares dbt Core puros com {{ ref('dirty_orders') }}
    expect(dbtBundle.singularTests.length).toBeGreaterThanOrEqual(2);
    expect(dbtBundle.singularTests.every((t) => t.sql.includes("{{ ref('dirty_orders') }}"))).toBe(
      true
    );

    // Verificação estrita de Privacidade LGPD (0 vazamento de dados brutos!)
    const dqSummary = await executeDqContractSuite(engine, 'dirty_orders', rules);
    const mdRedacted = exportAuditReportToMarkdown({
      tableReport: dirtyReport,
      dqSummary,
      options: { redactRowSamples: true },
    });
    const jsonRedacted = exportAuditReportToJson({
      tableReport: dirtyReport,
      dqSummary,
      options: { redactRowSamples: true },
    });

    const forbiddenRawPii = [
      '01234567890',
      '98765432100',
      'ana.silva@empresa.com.br',
      'bruno@cliente.org',
      'maria.souza@mail.com',
      '98765-4321',
    ];

    for (const secret of forbiddenRawPii) {
      expect(mdRedacted).not.toContain(secret);
      expect(jsonRedacted).not.toContain(secret);
    }
    expect(mdRedacted).toContain('Metadata-Only');
    expect(JSON.parse(jsonRedacted).privacyMode).toBe('metadata_only_redacted');
  });
});
