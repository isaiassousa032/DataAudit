// @vitest-environment node
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import type { DataEngine } from '@/core/engine';
import {
  inferScd2ColumnsFromSchema,
  runScd2IntegrityAudit,
  runTemporalCompletenessAudit,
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

describe('Fase 2B — Completude Temporal & Integridade SCD Tipo 2 (DuckDB Nativo Real)', () => {
  const core = new NativeDuckDBCore();
  const engine = createTestEngineAdapter(core);

  beforeAll(async () => {
    await engine.initialize();
    await engine.registerSource({
      format: 'parquet',
      alias: 'daily_revenue_gaps',
      filePaths: [path.join(FIXTURES_DIR, 'daily_revenue_gaps.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'dim_customers_scd2_dirty',
      filePaths: [path.join(FIXTURES_DIR, 'dim_customers_scd2_dirty.parquet')],
    });
    await engine.registerSource({
      format: 'parquet',
      alias: 'dim_customers_scd2_clean',
      filePaths: [path.join(FIXTURES_DIR, 'dim_customers_scd2_clean.parquet')],
    });
  });

  afterAll(async () => {
    await engine.dispose();
  });

  it('detecta buracos consecutivos, queda de volume, datas sentinela e futuras sem explodir generate_series', async () => {
    const rep = await runTemporalCompletenessAudit(engine, 'daily_revenue_gaps', 'event_date', {
      granularity: 'auto',
      groupByColumn: 'store_uf',
    });

    expect(rep.overallStatus).toBe('fail');
    expect(rep.granularity).toBe('day');
    expect(rep.expectedBucketCount).toBe(16); // Jan 01 .. Jan 16 (sentinela 1970 e futuras 2030/2099 excluídas da série!)
    expect(rep.missingBucketCount).toBe(3); // Jan 06, 07, 08
    expect(rep.gaps).toHaveLength(1);
    expect(rep.gaps[0].startBucket).toBe('2026-01-06');
    expect(rep.gaps[0].endBucket).toBe('2026-01-08');
    expect(rep.gaps[0].missingBucketCount).toBe(3);

    // Queda de volume em 2026-01-12 (1 linha vs mediana 10)
    const drop = rep.volumeAnomalies.find((a) => a.bucketLabel === '2026-01-12');
    expect(drop).toBeDefined();
    expect(drop?.kind).toBe('volume_drop');
    expect(drop?.rowCount).toBe(1);

    // Datas futuras (2030-05-01 e 2099-12-31) e sentinela (1970-01-01 e 2099-12-31)
    expect(rep.futureDateCount).toBe(2);
    expect(rep.sentinelTotalCount).toBe(3);
    expect(rep.sentinelDates.some((s) => s.dateLabel === '1970-01-01' && s.rowCount === 2)).toBe(true);
    expect(rep.sentinelDates.some((s) => s.dateLabel === '2099-12-31' && s.rowCount === 1)).toBe(true);

    // Cobertura por grupo (SP e RJ)
    expect(rep.groupCoverages).toHaveLength(2);
  });

  it('produz 0 falsos positivos em série temporal contínua e limpa', async () => {
    await engine.executeQuery(`
      CREATE OR REPLACE TABLE clean_daily_series AS
      SELECT CAST(gs.d AS DATE) AS dt, (10 + r.i) AS val
      FROM generate_series(DATE '2026-02-01', DATE '2026-02-10', INTERVAL 1 DAY) AS gs(d)
      CROSS JOIN range(5) AS r(i);
    `);

    const rep = await runTemporalCompletenessAudit(engine, 'clean_daily_series', 'dt', {
      granularity: 'day',
    });

    expect(rep.overallStatus).toBe('pass');
    expect(rep.expectedBucketCount).toBe(10);
    expect(rep.missingBucketCount).toBe(0);
    expect(rep.coveragePct).toBe(100);
    expect(rep.gaps).toHaveLength(0);
    expect(rep.volumeAnomalies).toHaveLength(0);
    expect(rep.futureDateCount).toBe(0);
    expect(rep.sentinelTotalCount).toBe(0);
  });

  it('detecta todas as 6 violações SCD Tipo 2 na dimensão suja e gera testes singulares dbt', async () => {
    const tables = await engine.listTables();
    const scdSchema = tables.find((t) => t.tableName === 'dim_customers_scd2_dirty');
    const inferred = inferScd2ColumnsFromSchema(scdSchema?.columns ?? []);
    expect(inferred.looksLikeScd2).toBe(true);
    expect(inferred.businessKeyColumn).toBe('customer_id');
    expect(inferred.validFromColumn).toBe('valid_from');
    expect(inferred.validToColumn).toBe('valid_to');
    expect(inferred.isCurrentColumn).toBe('is_current');

    const rep = await runScd2IntegrityAudit(engine, 'dim_customers_scd2_dirty', {
      businessKeyColumns: ['customer_id'],
      validFromColumn: 'valid_from',
      validToColumn: 'valid_to',
      isCurrentColumn: 'is_current',
      intervalConvention: 'half_open',
      openEndMode: 'both',
    });

    expect(rep.overallStatus).toBe('fail');
    expect(rep.distinctEntityCount).toBe(5);

    const byCode = new Map(rep.checks.map((c) => [c.code, c]));
    expect(byCode.get('OVERLAPPING_VERSIONS')?.violationCount).toBeGreaterThanOrEqual(1); // C002 (+ C005)
    expect(byCode.get('TIMELINE_GAP')?.violationCount).toBe(1); // C003
    expect(byCode.get('INVERTED_INTERVAL')?.violationCount).toBe(1); // C004
    expect(byCode.get('CURRENT_FLAG_MISMATCH')?.violationCount).toBe(1); // C004
    expect(byCode.get('MULTIPLE_CURRENT_RECORDS')?.affectedEntityCount).toBe(1); // C005
    expect(byCode.get('NULL_OR_DUPLICATE_START')?.affectedEntityCount).toBe(1); // C005

    // Mini-timeline deve conter C002..C005 e NÃO conter a entidade limpa C001
    const brokenKeys = rep.brokenEntitySamples.map((e) => e.businessKeyDisplay);
    expect(brokenKeys).not.toContain('C001');
    expect(brokenKeys).toContain('C002');
    expect(brokenKeys).toContain('C003');
    expect(brokenKeys).toContain('C004');
    expect(brokenKeys).toContain('C005');

    // Testes singulares dbt gerados
    expect(rep.dbtSingularTests).toHaveLength(3);
    expect(rep.dbtSingularTests[0].sql).toContain("{{ ref('dim_customers_scd2_dirty') }}");
  });

  it('produz 0 falsos positivos no baseline limpo de SCD Tipo 2 e aplica redação LGPD nos exportadores', async () => {
    const cleanRep = await runScd2IntegrityAudit(engine, 'dim_customers_scd2_clean', {
      businessKeyColumns: ['customer_id'],
      validFromColumn: 'valid_from',
      validToColumn: 'valid_to',
      isCurrentColumn: 'is_current',
      intervalConvention: 'half_open',
      openEndMode: 'both',
    });

    expect(cleanRep.overallStatus).toBe('pass');
    expect(cleanRep.failedChecksCount).toBe(0);
    expect(cleanRep.warnedChecksCount).toBe(0);
    expect(cleanRep.brokenEntitySamples).toHaveLength(0);

    const dirtyRep = await runScd2IntegrityAudit(engine, 'dim_customers_scd2_dirty', {
      businessKeyColumns: ['customer_id'],
      validFromColumn: 'valid_from',
      validToColumn: 'valid_to',
      isCurrentColumn: 'is_current',
    });
    const tempRep = await runTemporalCompletenessAudit(engine, 'daily_revenue_gaps', 'event_date');

    const md = exportAuditReportToMarkdown({
      temporalReport: tempRep,
      scd2Report: dirtyRep,
      options: { redactRowSamples: true },
    });
    expect(md).toContain('Auditoria de Completude Temporal');
    expect(md).toContain('Auditoria de Integridade SCD Tipo 2');

    const jsonRedacted = JSON.parse(
      exportAuditReportToJson({
        temporalReport: tempRep,
        scd2Report: dirtyRep,
        options: { redactRowSamples: true },
      })
    );
    expect(jsonRedacted.privacyMode).toBe('metadata_only_redacted');
    expect(jsonRedacted.scd2Report.brokenEntitySamples).toEqual([]);
  });
});
