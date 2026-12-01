// @vitest-environment node
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import type { DataEngine } from '@/core/engine';
import {
  executeAndAuditMaskedView,
  fetchColumnDistribution,
  runTableAudit,
  testGrainHypothesis,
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

describe('Fase 1A — Motores Determinísticos de Auditoria (DuckDB Nativo Real)', () => {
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
    // Tabela simulando exportação corrompida onde CPF virou BIGINT e CEP perdeu zero à esquerda em texto
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE customers_leading_zero_trap AS
      SELECT * FROM (VALUES
        (1, 123456789::BIGINT, '1310100', 'São Paulo'),
        (2, 9876543210::BIGINT, '4538132', 'Rio de Janeiro'),
        (3, 12345678901::BIGINT, '30140071', 'Belo Horizonte')
      ) AS t(customer_id, cpf, cep, city);
    `);
    // Tabela com duplicata exata de linha inteira (0 PKs possíveis)
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE full_duplicate_table AS
      SELECT * FROM (VALUES
        (1, 'A', 10.0),
        (1, 'A', 10.0),
        (2, 'B', 20.0)
      ) AS t(row_id, tag, val);
    `);
    // Tabela com chave composta (order_id + status) e nenhuma chave simples única
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE order_status_log AS
      SELECT * FROM (VALUES
        (1, 'CREATED', TIMESTAMP '2026-01-01 10:00:00'),
        (1, 'PAID',    TIMESTAMP '2026-01-01 10:05:00'),
        (2, 'CREATED', TIMESTAMP '2026-01-02 09:00:00'),
        (2, 'PAID',    TIMESTAMP '2026-01-02 09:10:00'),
        (3, 'CREATED', TIMESTAMP '2026-01-03 08:00:00')
      ) AS t(order_id, status_code, event_ts);
    `);
  });

  afterAll(async () => {
    await engine.dispose();
  });

  it('detecta 100% das anomalias injetadas em dirty_orders.parquet no Raio-X em 1 clique', async () => {
    const report = await runTableAudit(engine, 'dirty_orders');

    expect(report.profiling.rowCount).toBe(6);
    expect(report.profiling.columnCount).toBe(11);
    expect(report.healthScore).toBeLessThan(60);

    // 1. Colunas degeneradas: 100% nula (legacy_null_col) e constante (country_const)
    expect(
      report.degenerateColumns.some(
        (d) => d.columnName === 'legacy_null_col' && d.kind === 'all_null'
      )
    ).toBe(true);
    expect(
      report.degenerateColumns.some(
        (d) => d.columnName === 'country_const' && d.kind === 'constant_value'
      )
    ).toBe(true);

    // 2. Outliers numéricos: amount (98500.00 e -45.00)
    const amountOutlier = report.outliers.find((o) => o.columnName === 'amount');
    expect(amountOutlier).toBeDefined();
    expect(amountOutlier!.outlierCount).toBeGreaterThanOrEqual(1);
    expect(amountOutlier!.negativeCount).toBe(1);

    // 3. Higiene de strings: nulos disfarçados, espaços e drift de caixa/acentos
    expect(
      report.stringHygiene.some(
        (h) => h.columnName === 'customer_email' && h.kind === 'disguised_nulls'
      )
    ).toBe(true);
    expect(
      report.stringHygiene.some((h) => h.columnName === 'status' && h.kind === 'disguised_nulls')
    ).toBe(true);
    expect(
      report.stringHygiene.some(
        (h) => h.columnName === 'city' && h.kind === 'leading_trailing_space'
      )
    ).toBe(true);
    expect(
      report.stringHygiene.some((h) => h.columnName === 'city' && h.kind === 'case_accent_drift')
    ).toBe(true);

    // 4. Grão: order_id está duplicado (near-miss com 1 grupo duplicado)
    expect(
      report.grainDiscovery.confirmedKeys.some((k) => k.columns.includes('order_id'))
    ).toBe(false);
    expect(
      report.grainDiscovery.nearMissKeys.some(
        (k) => k.columns.length === 1 && k.columns[0] === 'order_id' && k.duplicateGroupCount === 1
      )
    ).toBe(true);

    // 5. PII/LGPD: CPF, E-mail e Telefone BR detectados!
    const piiCols = report.piiScan.findings.map((f) => `${f.columnName}:${f.piiType}`);
    expect(piiCols).toContain('customer_cpf:cpf');
    expect(piiCols).toContain('customer_email:email');
    expect(piiCols).toContain('customer_phone:phone_br');
    expect(report.piiScan.suggestedMaskedViewSql).toContain('CREATE OR REPLACE VIEW');

    // 6. Distribuição sob demanda (Top Values + Histograma numérico)
    const dist = await fetchColumnDistribution(engine, 'dirty_orders', 'amount', 'numeric', 6);
    expect(dist.topValues.length).toBeGreaterThan(0);
    expect(dist.histogram?.length).toBeGreaterThan(0);
  });

  it('produz 0 falsos positivos no baseline limpo (clean_orders.parquet)', async () => {
    const report = await runTableAudit(engine, 'clean_orders');

    expect(report.degenerateColumns).toHaveLength(0);
    expect(report.outliers).toHaveLength(0);
    expect(report.stringHygiene).toHaveLength(0);
    expect(report.piiScan.findings).toHaveLength(0);
    expect(
      report.grainDiscovery.confirmedKeys.some(
        (k) => k.kind === 'single' && k.columns[0] === 'order_id'
      )
    ).toBe(true);
    expect(report.counts.fail).toBe(0);
    expect(report.counts.warn).toBe(0);
    expect(report.healthScore).toBe(100);
  });

  it('detecta perda de zeros à esquerda (tipo numérico e string truncada) e tabela sem PK possível', async () => {
    const report = await runTableAudit(engine, 'customers_leading_zero_trap');
    const lzFindings = report.stringHygiene.filter((h) => h.kind === 'leading_zero_risk');
    const lzCols = lzFindings.map((h) => h.columnName);

    expect(lzCols).toContain('cpf');
    expect(lzCols).toContain('cep');
    expect(lzFindings.find((h) => h.columnName === 'cpf')?.severity).toBe('fail');
    expect(lzFindings.find((h) => h.columnName === 'cep')?.severity).toBe('warn');

    const dupReport = await runTableAudit(engine, 'full_duplicate_table');
    expect(dupReport.grainDiscovery.confirmedKeys).toHaveLength(0);
    expect(dupReport.highlights.some((h) => h.id === 'grain:no_pk')).toBe(true);
  });

  it('descobre chave composta automaticamente e valida minimalidade no teste manual de grão', async () => {
    const report = await runTableAudit(engine, 'order_status_log');
    // event_ts é única simples, mas pedindo teste manual em (order_id, status_code) deve passar como mínima!
    const compositeTest = await testGrainHypothesis(engine, 'order_status_log', [
      'order_id',
      'status_code',
    ]);
    expect(compositeTest.passed).toBe(true);
    expect(compositeTest.minimalityPassed).toBe(true);
    expect(compositeTest.duplicateGroupCount).toBe(0);

    // Superchave com coluna redundante: (order_id, status_code, event_ts)
    const superkeyTest = await testGrainHypothesis(engine, 'order_status_log', [
      'order_id',
      'status_code',
      'event_ts',
    ]);
    expect(superkeyTest.uniquenessPassed).toBe(true);
    expect(superkeyTest.minimalityPassed).toBe(false);
    expect(superkeyTest.redundantColumns.length).toBeGreaterThan(0);

    // Chave duplicada em dirty_orders retorna linhas conflitantes reais
    const dupTest = await testGrainHypothesis(engine, 'dirty_orders', ['order_id']);
    expect(dupTest.passed).toBe(false);
    expect(dupTest.duplicateGroupCount).toBe(1);
    expect(dupTest.conflictingSampleRows).toHaveLength(2);
    expect(report.profiling.rowCount).toBe(5);
  });

  it('gera, executa e audita VIEW mascarada com 0 vazamentos residuais de PII no DuckDB', async () => {
    const report = await runTableAudit(engine, 'dirty_orders');
    const audit = await executeAndAuditMaskedView(engine, {
      sourceTableName: 'dirty_orders',
      targetViewName: report.piiScan.suggestedViewName,
      viewSql: report.piiScan.suggestedMaskedViewSql,
      piiFindings: report.piiScan.findings,
    });

    expect(audit.errorMessage).toBeUndefined();
    expect(audit.executed).toBe(true);
    expect(audit.rowCountMatched).toBe(true);
    expect(audit.rowCountActual).toBe(6);
    expect(audit.allNullColumns).toHaveLength(0);
    expect(audit.leaks.every((l) => l.leakedRowCount === 0)).toBe(true);
    expect(audit.passed).toBe(true);
  });
});
