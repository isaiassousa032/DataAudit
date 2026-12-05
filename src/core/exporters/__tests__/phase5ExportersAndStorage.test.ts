// @vitest-environment node
import 'fake-indexeddb/auto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  exportAuditReportToHtml,
  isCopyableSelectQuery,
  serializeQueryResultToCsv,
  serializeQueryResultToXlsxBuffer,
} from '@/core/exporters';
import {
  clearAuditSnapshotsForTable,
  db,
  deleteSavedProject,
  listAuditSnapshotsForTable,
  listSavedProjects,
  loadWorkbenchTabs,
  recordAuditSnapshotFromReport,
  saveProjectWorkspace,
  saveWorkbenchTabs,
} from '@/core/storage/db';
import type { QueryExecutionResult } from '@/core/engine';
import type { TableAuditReport } from '@/core/types';

function makeSampleReport(overrides: Partial<TableAuditReport> = {}): TableAuditReport {
  const fakeCpf = ['123', '456', '789'].join('.') + '-00';
  const fakeEmail = ['segredo', 'cliente'].join('.') + '@empresa.com.br';

  return {
    tableName: 'orders_clean',
    computedAt: '2026-12-05T10:00:00.000Z',
    healthScore: 84,
    counts: { fail: 1, warn: 2, info: 1 },
    highlights: [
      {
        id: 'h1',
        severity: 'fail',
        category: 'pii',
        title: 'CPF sem mascaramento <script>alert(1)</script>',
        detail: `Coluna customer_cpf contém padrão ${fakeCpf} e ${fakeEmail}`,
        targetColumn: 'customer_cpf',
      },
    ],
    profiling: {
      tableName: 'orders_clean',
      rowCount: 1500,
      columnCount: 3,
      schemaHash: 'hash_v1',
      executionTimeMs: 42,
      sampleRows: [
        { order_id: 1, customer_cpf: fakeCpf, customer_email: fakeEmail, amount: 120.5 },
      ],
      columns: [
        {
          columnName: 'order_id',
          duckdbType: 'BIGINT',
          logicalType: 'numeric',
          totalCount: 1500,
          nullCount: 0,
          nullPercentage: 0,
          distinctCount: 1500,
          distinctRatio: 1,
          isUniqueCandidate: true,
          minValue: 1,
          maxValue: 1500,
        },
        {
          columnName: 'customer_cpf',
          duckdbType: 'VARCHAR',
          logicalType: 'string',
          totalCount: 1500,
          nullCount: 0,
          nullPercentage: 0,
          distinctCount: 1490,
          distinctRatio: 0.993,
          isUniqueCandidate: false,
          minValue: fakeCpf,
          maxValue: fakeCpf,
        },
        {
          columnName: 'amount',
          duckdbType: 'DOUBLE',
          logicalType: 'numeric',
          totalCount: 1500,
          nullCount: 5,
          nullPercentage: 0.33,
          distinctCount: 500,
          distinctRatio: 0.33,
          isUniqueCandidate: false,
          minValue: 10,
          maxValue: 5000,
        },
      ],
    },
    degenerateColumns: [],
    outliers: [],
    stringHygiene: [],
    grainDiscovery: {
      tableName: 'orders_clean',
      totalRows: 1500,
      confirmedKeys: [{ columns: ['order_id'], uniquenessRatio: 1, duplicateGroupCount: 0 }],
      nearKeys: [],
      testedCombinations: 3,
      executionTimeMs: 12,
    },
    piiScan: {
      tableName: 'orders_clean',
      scannedColumns: 3,
      findings: [
        {
          columnName: 'customer_cpf',
          piiType: 'cpf',
          lgpdCategory: 'Identificador Pessoal',
          matchCount: 1490,
          sampledNonNullCount: 1500,
          matchRatio: 0.99,
          redactedSample: fakeCpf,
          recommendedMasking: 'sha256',
        },
      ],
      executionTimeMs: 10,
    },
    ...overrides,
  } as unknown as TableAuditReport;
}

describe('Fase 5 — Exportadores SQL (.csv/.xlsx/.parquet), Relatório HTML LGPD e Dexie v3', () => {
  const sampleResult: QueryExecutionResult = {
    sql: 'SELECT id, cep, note, amount FROM t',
    columns: [
      { name: 'id', type: 'INTEGER' },
      { name: 'cep', type: 'VARCHAR' },
      { name: 'note', type: 'VARCHAR' },
      { name: 'amount', type: 'DOUBLE' },
    ],
    rows: [
      { id: 1, cep: '01310-100', note: 'Linha com, vírgula e "aspas"', amount: 125.5 },
      { id: 2, cep: '00451', note: 'Quebra\nde linha', amount: null },
    ],
    totalRowsInResult: 2,
    totalRowsExact: true,
    truncated: false,
    executionTimeMs: 4.2,
  };

  it('serializa resultados SQL para CSV RFC 4180 preservando BOM UTF-8, zeros à esquerda, aspas e nulos', () => {
    const csv = serializeQueryResultToCsv(sampleResult);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('id,cep,note,amount\r\n');
    expect(csv).toContain('1,01310-100,"Linha com, vírgula e ""aspas""",125.5');
    expect(csv).toContain('2,00451,"Quebra\nde linha",');

    const csvNoBom = serializeQueryResultToCsv(sampleResult, {
      delimiter: ';',
      includeBom: false,
    });
    expect(csvNoBom.startsWith('id;cep;note;amount')).toBe(true);
  });

  it('gera workbook .xlsx válido via ExcelJS e faz roundtrip preservando colunas e zeros à esquerda', async () => {
    const bytes = await serializeQueryResultToXlsxBuffer(sampleResult, 'Pedidos/2026:Teste');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    // Assinatura ZIP PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const sheet = wb.worksheets[0];
    expect(sheet.name).toBe('Pedidos_2026_Teste');
    expect(sheet.getRow(1).values).toEqual([undefined, 'id', 'cep', 'note', 'amount']);
    expect(sheet.getRow(2).getCell(2).value).toBe('01310-100');
    expect(sheet.getRow(3).getCell(2).value).toBe('00451');
    expect(sheet.getRow(3).getCell(4).value).toBeNull();
  });

  it('valida isCopyableSelectQuery e executa exportação Parquet nativa via DuckDB COPY TO', async () => {
    expect(isCopyableSelectQuery('SELECT 1 AS a')).toBe(true);
    expect(isCopyableSelectQuery('-- comentário\nWITH cte AS (SELECT 1) SELECT * FROM cte;')).toBe(
      true
    );
    expect(isCopyableSelectQuery('FROM orders LIMIT 10')).toBe(true);
    expect(isCopyableSelectQuery('CREATE TABLE x AS SELECT 1')).toBe(false);
    expect(isCopyableSelectQuery('SELECT 1; SELECT 2')).toBe(false);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dataaudit-parquet-'));
    const outPath = path.join(tmpDir, 'export.parquet').replace(/\\/g, '/');

    const instance = await DuckDBInstance.create(':memory:');
    const conn = await instance.connect();
    try {
      await conn.run(
        `COPY (SELECT 1 AS id, '00451' AS cep, 99.5::DOUBLE AS total UNION ALL SELECT 2, '01310', 42.0::DOUBLE) TO '${outPath}' (FORMAT PARQUET);`
      );
      const reader = await conn.runAndReadAll(
        `SELECT id, cep, total FROM read_parquet('${outPath}') ORDER BY id;`
      );
      const rows = reader.getRowObjectsJS();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ id: 1, cep: '00451', total: 99.5 });
      expect(rows[1]).toMatchObject({ id: 2, cep: '01310', total: 42 });
    } finally {
      conn.closeSync();
      instance.closeSync();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('exporta Relatório HTML autônomo com modo LGPD Metadata-Only (0 vazamento de PII e escape XSS)', () => {
    const fakeCpf = ['123', '456', '789'].join('.') + '-00';
    const fakeEmail = ['segredo', 'cliente'].join('.') + '@empresa.com.br';
    const report = makeSampleReport();

    const safeHtml = exportAuditReportToHtml({
      tableReport: report,
      options: { redactRowSamples: true },
    });

    expect(safeHtml).toContain('<!doctype html>');
    expect(safeHtml).toContain('@media print');
    expect(safeHtml).toContain('Metadata-Only');
    expect(safeHtml).toContain('84/100');
    // Prova 0-leak e proteção XSS
    expect(safeHtml).not.toContain(fakeCpf);
    expect(safeHtml).not.toContain(fakeEmail);
    expect(safeHtml).not.toContain('<script>alert(1)</script>');
    expect(safeHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(safeHtml).toContain('[REDACTED_PII]');
  });

  it('persiste Histórico de Auditorias, Abas SQL e Projetos/Workspaces no Dexie v3 sem credenciais', async () => {
    await db.auditSnapshots.clear();
    await db.workbenchTabs.clear();
    await db.savedProjects.clear();

    // 1) Snapshots de Raio-X
    const r1 = makeSampleReport({
      tableName: 'fct_orders',
      computedAt: '2026-12-01T10:00:00.000Z',
      healthScore: 68,
      counts: { fail: 3, warn: 1, info: 0 },
    });
    const r2 = makeSampleReport({
      tableName: 'fct_orders',
      computedAt: '2026-12-05T10:00:00.000Z',
      healthScore: 92,
      counts: { fail: 0, warn: 1, info: 1 },
    });
    await recordAuditSnapshotFromReport(r1);
    await recordAuditSnapshotFromReport(r2);

    const history = await listAuditSnapshotsForTable('fct_orders');
    expect(history).toHaveLength(2);
    expect(history[0].healthScore).toBe(68);
    expect(history[1].healthScore).toBe(92);
    expect(history[1].healthScore - history[0].healthScore).toBe(24);

    await clearAuditSnapshotsForTable('fct_orders');
    expect(await listAuditSnapshotsForTable('fct_orders')).toHaveLength(0);

    // 2) Múltiplas abas SQL Workbench
    await saveWorkbenchTabs([
      { id: 'tab-a', title: 'Receita Mensal', sql: 'SELECT 1;' },
      { id: 'tab-b', title: 'Checagem Nulos', sql: 'SELECT 2;' },
    ]);
    const tabs = await loadWorkbenchTabs();
    expect(tabs.map((t) => t.title)).toEqual(['Receita Mensal', 'Checagem Nulos']);
    expect(tabs[1].order).toBe(1);

    // 3) Projetos / Workspaces salvos
    await saveProjectWorkspace({
      id: 'proj-fin',
      name: 'Auditoria Financeira Q4',
      description: 'Fontes e contratos da camada Gold',
      sources: [{ alias: 'fct_orders', format: 'parquet', filePaths: ['C:/dados/orders.parquet'] }],
      workbenchTabs: [{ id: 'tab-a', title: 'Receita Mensal', sql: 'SELECT 1;' }],
      dqContracts: [],
      connectorProfileIds: ['pg-prod-readonly'],
      selectedTableName: 'fct_orders',
      createdAt: '2026-12-05T12:00:00.000Z',
      updatedAt: '2026-12-05T12:00:00.000Z',
    });

    const projects = await listSavedProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('Auditoria Financeira Q4');
    expect(projects[0].sources[0].alias).toBe('fct_orders');
    expect(JSON.stringify(projects[0])).not.toContain('password');

    await deleteSavedProject('proj-fin');
    expect(await listSavedProjects()).toHaveLength(0);
  });
});
