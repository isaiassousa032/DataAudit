// @vitest-environment node
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import type { DataEngine } from '@/core/engine';
import {
  analyzeSchemaDrift,
  runBatchDiff,
  runLayerReconciliation,
} from '@/core/audit';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
} from '@/core/exporters';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'generated');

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

describe('Fase 2A — Schema Drift, Batch Diff (EXCEPT ALL & Chave) e Reconciliação (DuckDB Nativo Real)', () => {
  const core = new NativeDuckDBCore();
  const engine = createTestEngineAdapter(core);

  beforeAll(async () => {
    await engine.initialize();
    await engine.registerSource({
      format: 'parquet',
      alias: 'orders_batch_v1',
      filePaths: [path.join(FIXTURES_DIR, 'orders_batch_v1.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'orders_batch_v2',
      filePaths: [path.join(FIXTURES_DIR, 'orders_batch_v2.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'recon_bronze',
      filePaths: [path.join(FIXTURES_DIR, 'recon_bronze.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'recon_silver',
      filePaths: [path.join(FIXTURES_DIR, 'recon_silver.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'recon_gold',
      filePaths: [path.join(FIXTURES_DIR, 'recon_gold.parquet')],
    });
  });

  afterAll(async () => {
    await engine.dispose();
  });

  it('classifica com precisão drift breaking e não-breaking entre lotes v1 e v2', async () => {
    const drift = await analyzeSchemaDrift(engine, 'orders_batch_v1', 'orders_batch_v2');

    expect(drift.isBreaking).toBe(true);
    expect(drift.hasAnyDrift).toBe(true);
    expect(drift.counts.removed).toBe(1); // legacy_channel
    expect(drift.counts.added).toBe(1); // discount_pct
    expect(drift.counts.typeWidened).toBe(2); // order_id INT->BIGINT, customer_id INT->VARCHAR
    expect(drift.counts.typeNarrowed).toBe(2); // amount DECIMAL(10,2)->DECIMAL(8,1), updated_at TIMESTAMP->DATE

    const byName = new Map(drift.columns.map((c) => [c.columnName, c]));
    expect(byName.get('legacy_channel')?.kind).toBe('removed');
    expect(byName.get('legacy_channel')?.isBreaking).toBe(true);
    expect(byName.get('discount_pct')?.kind).toBe('added');
    expect(byName.get('discount_pct')?.isBreaking).toBe(false);
    expect(byName.get('order_id')?.kind).toBe('type_widened');
    expect(byName.get('amount')?.kind).toBe('type_narrowed');
    expect(byName.get('updated_at')?.kind).toBe('type_narrowed');

    // Baseline idêntico deve reportar 0 drifts
    const cleanDrift = await analyzeSchemaDrift(engine, 'orders_batch_v1', 'orders_batch_v1');
    expect(cleanDrift.hasAnyDrift).toBe(false);
    expect(cleanDrift.isBreaking).toBe(false);
  });

  it('executa EXCEPT ALL com normalização de tipos e Diff orientado por chave (Antes → Depois)', async () => {
    const diff = await runBatchDiff(engine, 'orders_batch_v1', 'orders_batch_v2', {
      keyColumns: ['order_id'],
      normalizeDriftedTypes: true,
    });

    expect(diff.sourceRowCount).toBe(5);
    expect(diff.targetRowCount).toBe(5);
    expect(diff.typesNormalized).toBe(true);
    expect(diff.isIdentical).toBe(false);

    // Diff orientado por chave (order_id)
    expect(diff.keyDiff).toBeDefined();
    const kd = diff.keyDiff!;
    expect(kd.sourceHasDuplicateKeys).toBe(false);
    expect(kd.targetHasDuplicateKeys).toBe(false);
    expect(kd.insertedCount).toBe(1); // 106
    expect(kd.removedCount).toBe(1); // 104
    // Como updated_at mudou de TIMESTAMP -> DATE (CAST para VARCHAR difere no formato), todas as 3 chaves comuns podem aparecer modificadas,
    // mas status (2: 102 e 103) e amount (1: 102) devem aparecer com contagens exatas!
    const statusStat = kd.columnChangeStats.find((s) => s.columnName === 'status');
    const amountStat = kd.columnChangeStats.find((s) => s.columnName === 'amount');
    expect(statusStat?.changedRowCount).toBe(2);
    expect(amountStat?.changedRowCount).toBe(1);

    const mod102 = kd.modifiedSamples.find((m) => String(m.keyValues.order_id) === '102');
    expect(mod102).toBeDefined();
    const statusChange102 = mod102?.changes.find((c) => c.columnName === 'status');
    expect(statusChange102?.before).toBe('PENDING');
    expect(statusChange102?.after).toBe('PAID');

    // Baseline idêntico deve ter 0 divergências
    const identical = await runBatchDiff(engine, 'orders_batch_v1', 'orders_batch_v1', {
      keyColumns: ['order_id'],
    });
    expect(identical.isIdentical).toBe(true);
    expect(identical.onlyInSourceCount).toBe(0);
    expect(identical.onlyInTargetCount).toBe(0);
    expect(identical.keyDiff?.modifiedCount).toBe(0);
    expect(identical.keyDiff?.insertedCount).toBe(0);
    expect(identical.keyDiff?.removedCount).toBe(0);
  });

  it('preserva multiplicidade exata no EXCEPT ALL quando há duplicatas', async () => {
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE multiset_a AS
      SELECT * FROM (VALUES (1, 'A'), (1, 'A'), (2, 'B')) AS t(id, label);
      CREATE OR REPLACE TABLE multiset_b AS
      SELECT * FROM (VALUES (1, 'A'), (2, 'B')) AS t(id, label);
    `);

    const diff = await runBatchDiff(engine, 'multiset_a', 'multiset_b');
    expect(diff.onlyInSourceCount).toBe(1); // 1 cópia excedente de (1, 'A')
    expect(diff.onlyInTargetCount).toBe(0);
    expect(diff.isIdentical).toBe(false);
  });

  it('reconcilia cadeia Bronze → Silver → Gold, identifica perda na Gold e gera SQL de chaves faltantes', async () => {
    const recon = await runLayerReconciliation(
      engine,
      [
        { stageName: 'Bronze', tableName: 'recon_bronze' },
        { stageName: 'Silver', tableName: 'recon_silver' },
        { stageName: 'Gold', tableName: 'recon_gold' },
      ],
      {
        keyColumn: 'order_id',
        rowCountTolerancePct: 0,
        metrics: [
          { id: 'm_net', columnName: 'net_amount', aggregation: 'sum', toleranceAbs: 0.01 },
          { id: 'm_qty', columnName: 'qty', aggregation: 'sum', toleranceAbs: 0 },
        ],
      }
    );

    expect(recon.overallStatus).toBe('fail');
    expect(recon.transitions).toHaveLength(2);

    // Bronze -> Silver: 100% preservado
    const bronzeToSilver = recon.transitions[0];
    expect(bronzeToSilver.rowDelta).toBe(0);
    expect(bronzeToSilver.rowStatus).toBe('pass');
    expect(bronzeToSilver.metricDeltas.every((m) => m.status === 'pass')).toBe(true);

    // Silver -> Gold: perdeu order_id=5 (-1 linha, -180.00, -1 qty)
    const silverToGold = recon.transitions[1];
    expect(silverToGold.rowDelta).toBe(-1);
    expect(silverToGold.rowDeltaPct).toBe(-20);
    expect(silverToGold.rowStatus).toBe('fail');
    expect(silverToGold.distinctKeyDelta).toBe(-1);

    const netDelta = silverToGold.metricDeltas.find((m) => m.metricId === 'm_net');
    expect(netDelta?.sourceValue).toBe(1000);
    expect(netDelta?.targetValue).toBe(820);
    expect(netDelta?.deltaAbs).toBe(-180);
    expect(netDelta?.status).toBe('fail');

    // Executa o SQL gerado de chaves faltantes para confirmar retorno exato da chave 5
    expect(silverToGold.missingKeysSql).toBeTruthy();
    const missingRes = await engine.executeQuery(silverToGold.missingKeysSql!);
    expect(missingRes.rows.map((r) => Number(r.order_id))).toEqual([5]);
  });

  it('respeita redação LGPD (Metadata-Only) ao exportar relatórios de Diff e Reconciliação', async () => {
    const drift = await analyzeSchemaDrift(engine, 'orders_batch_v1', 'orders_batch_v2');
    const diff = await runBatchDiff(engine, 'orders_batch_v1', 'orders_batch_v2', {
      keyColumns: ['order_id'],
      existingDriftReport: drift,
    });
    const recon = await runLayerReconciliation(
      engine,
      [
        { stageName: 'Bronze', tableName: 'recon_bronze' },
        { stageName: 'Gold', tableName: 'recon_gold' },
      ],
      {
        keyColumn: 'order_id',
        metrics: [{ id: 'm_net', columnName: 'net_amount', aggregation: 'sum', toleranceAbs: 0.01 }],
      }
    );

    const mdRedacted = exportAuditReportToMarkdown({
      schemaDrift: drift,
      batchDiff: diff,
      reconciliation: recon,
      options: { redactRowSamples: true },
    });
    expect(mdRedacted).toContain('BREAKING DRIFT DETECTADO');
    expect(mdRedacted).toContain('Reconciliação de Camadas');
    expect(mdRedacted).not.toContain('Amostra de Registros Modificados');

    const jsonRedacted = JSON.parse(
      exportAuditReportToJson({
        schemaDrift: drift,
        batchDiff: diff,
        reconciliation: recon,
        options: { redactRowSamples: true },
      })
    );
    expect(jsonRedacted.privacyMode).toBe('metadata_only_redacted');
    expect(jsonRedacted.batchDiff.onlyInSourceSamples).toEqual([]);
    expect(jsonRedacted.batchDiff.onlyInTargetSamples).toEqual([]);
    expect(jsonRedacted.batchDiff.keyDiff.modifiedSamples).toEqual([]);
    expect(jsonRedacted.batchDiff.keyDiff.insertedSamples).toEqual([]);
    expect(jsonRedacted.batchDiff.keyDiff.removedSamples).toEqual([]);
  });
});
