// @vitest-environment node
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDuckDBCore } from '../nativeDuckdbCore';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'generated');

describe('NativeDuckDBCore (@duckdb/node-api real)', () => {
  const core = new NativeDuckDBCore();

  beforeAll(async () => {
    const snap = await core.initialize();
    expect(snap.status).toBe('ready');
    expect(snap.runtime).toBe('electron-native');
    expect(snap.duckdbVersion).toBeTruthy();
  });

  afterAll(() => {
    core.dispose();
  });

  it('ingere Parquet zero-copy VIEW e consulta linhas reais', async () => {
    const meta = await core.registerSource({
      format: 'parquet',
      alias: 'dirty_orders',
      filePaths: [path.join(FIXTURES_DIR, 'dirty_orders.parquet')],
    });

    expect(meta.relationKind).toBe('view');
    expect(meta.rowCount).toBe(6);
    expect(meta.columnCount).toBe(11);

    const res = await core.executeQuery('SELECT COUNT(*) AS cnt FROM dirty_orders;');
    expect(res.rows[0]?.cnt).toBe(6);
  });

  it('ingere CSV com delimitador ";" e all_varchar preservando zeros à esquerda', async () => {
    const meta = await core.registerSource({
      format: 'csv',
      alias: 'dirty_customers',
      filePaths: [path.join(FIXTURES_DIR, 'dirty_customers.csv')],
      csvOptions: { delimiter: ';', header: true, allVarchar: true },
    });

    expect(meta.rowCount).toBe(3);
    const res = await core.executeQuery(
      'SELECT cpf, cep FROM dirty_customers ORDER BY customer_id LIMIT 1;'
    );
    expect(res.rows[0]?.cpf).toBe('00123456789');
    expect(res.rows[0]?.cep).toBe('01310100');
  });

  it('ingere JSONL diretamente do disco', async () => {
    const meta = await core.registerSource({
      format: 'json',
      alias: 'events_log',
      filePaths: [path.join(FIXTURES_DIR, 'events.jsonl')],
    });
    expect(meta.rowCount).toBe(3);
  });

  it('lista abas de arquivo .xlsx offline via ExcelJS e carrega aba específica preservando zeros', async () => {
    const xlsxPath = path.join(FIXTURES_DIR, 'financial_sheets.xlsx');
    const sheets = await core.listXlsxSheets({ filePath: xlsxPath });
    expect(sheets).toEqual(['Lancamentos', 'Cadastros']);

    const meta = await core.registerSource({
      format: 'xlsx',
      alias: 'cadastros_xlsx',
      filePaths: [xlsxPath],
      xlsxOptions: { sheetName: 'Cadastros' },
    });

    expect(meta.relationKind).toBe('table');
    expect(meta.rowCount).toBe(3);
    const res = await core.executeQuery(
      'SELECT codigo_loja, uf FROM cadastros_xlsx ORDER BY codigo_loja LIMIT 1;'
    );
    expect(res.rows[0]?.codigo_loja).toBe('01');
    expect(res.rows[0]?.uf).toBe('SP');
  });

  it('anexa arquivo .duckdb em modo READ_ONLY e expõe suas tabelas no catálogo', async () => {
    const dbPath = path.join(FIXTURES_DIR, 'warehouse.duckdb');
    const meta = await core.registerSource({
      format: 'duckdb',
      alias: 'wh',
      filePaths: [dbPath],
      duckdbOptions: { readOnly: true },
    });

    expect(meta.relationKind).toBe('attached_catalog');
    expect(meta.attachedTables).toContain('wh.dim_store');
    expect(meta.attachedTables).toContain('wh.fct_sales');

    const res = await core.executeQuery('SELECT SUM(net_amount) AS total FROM wh.fct_sales;');
    expect(Number(res.rows[0]?.total)).toBeCloseTo(1560.75, 2);

    const tables = await core.listTables();
    expect(tables.some((t) => t.tableName === 'wh.fct_sales')).toBe(true);
  });

  it('cancela query longa via conn.interrupt() sem derrubar o motor', async () => {
    const reqId = 'cancel_test_1';
    const heavyPromise = core.executeQuery(
      'SELECT COUNT(*) AS cnt FROM range(80000) a CROSS JOIN range(80000) b WHERE (a.range + b.range) % 13 = 0;',
      { requestId: reqId, maxRows: 10 }
    );

    await new Promise((resolve) => setTimeout(resolve, 60));
    const cancelled = core.cancelActiveQuery(reqId);
    expect(cancelled).toBe(true);

    await expect(heavyPromise).rejects.toThrow('QUERY_CANCELLED');

    // Motor continua operacional logo após o cancelamento
    const health = await core.executeQuery('SELECT 42 AS ok;');
    expect(health.rows[0]?.ok).toBe(42);
  });

  it('permite remover fontes e resetar sessão limpamente', async () => {
    await core.removeSource('events_log');
    const tablesAfterRemove = await core.listTables();
    expect(tablesAfterRemove.some((t) => t.tableName === 'events_log')).toBe(false);

    const resetSnap = await core.resetSession();
    expect(resetSnap.sources).toHaveLength(0);
    expect(resetSnap.respawnCount).toBeGreaterThanOrEqual(1);
  });
});
