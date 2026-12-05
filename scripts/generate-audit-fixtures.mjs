import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import ExcelJS from 'exceljs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'tests', 'fixtures', 'generated');

function posixPath(p) {
  return p.replace(/\\/g, '/');
}

async function generateParquetFixtures(conn) {
  const dirtyPath = posixPath(path.join(outDir, 'dirty_orders.parquet'));
  const cleanPath = posixPath(path.join(outDir, 'clean_orders.parquet'));

  await conn.run(`
    CREATE OR REPLACE TABLE dirty_orders AS
    SELECT * FROM (VALUES
      (1001, '01234567890', 'ana.silva@empresa.com.br', '(11) 98765-4321', ' São Paulo ', 'PAID', 'BR', NULL::VARCHAR, 249.90, TIMESTAMP '2026-01-10 10:00:00', TIMESTAMP '2026-01-12 14:00:00'),
      (1002, '98765432100', 'bruno@cliente.org', '21999887766', 'Sao Paulo', 'PAID', 'BR', NULL::VARCHAR, 180.00, TIMESTAMP '2026-01-11 09:00:00', TIMESTAMP '2026-01-13 11:00:00'),
      (1002, '98765432100', 'bruno@cliente.org', '21999887766', 'SAO PAULO', 'PAID', 'BR', NULL::VARCHAR, 180.00, TIMESTAMP '2026-01-11 09:00:00', TIMESTAMP '2026-01-13 11:00:00'),
      (1003, '11122233344', 'N/A', '-', 'Curitiba', 'CANCELLED', 'BR', NULL::VARCHAR, -45.00, TIMESTAMP '2026-01-14 16:00:00', TIMESTAMP '2026-01-10 08:00:00'),
      (1004, '55566677788', 'maria.souza@mail.com', '(31) 98888-1111', '', 'PENDING', 'BR', NULL::VARCHAR, 98500.00, TIMESTAMP '2026-01-15 12:00:00', NULL::TIMESTAMP),
      (1005, '00444555666', 'carlos@teste.com', '(41) 97777-2222', 'Rio de Janeiro', 'null', 'BR', NULL::VARCHAR, 310.50, TIMESTAMP '2026-01-16 18:00:00', TIMESTAMP '2026-01-18 15:00:00')
    ) AS t(order_id, customer_cpf, customer_email, customer_phone, city, status, country_const, legacy_null_col, amount, created_at, delivered_at);
  `);

  await conn.run(`COPY dirty_orders TO '${dirtyPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  await conn.run(`
    CREATE OR REPLACE TABLE clean_orders AS
    SELECT * FROM (VALUES
      (2001, 'ORD-2001', 'São Paulo', 'PAID', 120.00, TIMESTAMP '2026-02-01 09:00:00', TIMESTAMP '2026-02-03 10:00:00'),
      (2002, 'ORD-2002', 'Curitiba', 'PAID', 240.00, TIMESTAMP '2026-02-02 10:00:00', TIMESTAMP '2026-02-04 12:00:00'),
      (2003, 'ORD-2003', 'Recife', 'PENDING', 180.00, TIMESTAMP '2026-02-03 11:00:00', TIMESTAMP '2026-02-05 14:00:00'),
      (2004, 'ORD-2004', 'Manaus', 'PAID', 310.00, TIMESTAMP '2026-02-04 12:00:00', TIMESTAMP '2026-02-06 16:00:00')
    ) AS t(order_id, order_code, city, status, amount, created_at, delivered_at);
  `);

  await conn.run(`COPY clean_orders TO '${cleanPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  // Fase 2A fixtures: Batch Diff + Schema Drift + Layer Reconciliation
  const batchV1Path = posixPath(path.join(outDir, 'orders_batch_v1.parquet'));
  const batchV2Path = posixPath(path.join(outDir, 'orders_batch_v2.parquet'));
  const reconBronzePath = posixPath(path.join(outDir, 'recon_bronze.parquet'));
  const reconSilverPath = posixPath(path.join(outDir, 'recon_silver.parquet'));
  const reconGoldPath = posixPath(path.join(outDir, 'recon_gold.parquet'));

  await conn.run(`
    CREATE OR REPLACE TABLE orders_batch_v1 AS
    SELECT
      order_id::INTEGER AS order_id,
      customer_id::INTEGER AS customer_id,
      status::VARCHAR AS status,
      amount::DECIMAL(10,2) AS amount,
      legacy_channel::VARCHAR AS legacy_channel,
      updated_at::TIMESTAMP AS updated_at
    FROM (VALUES
      (101, 501, 'PAID',      250.00, 'WEB', TIMESTAMP '2026-01-10 10:00:00'),
      (102, 502, 'PENDING',   180.50, 'APP', TIMESTAMP '2026-01-11 11:30:00'),
      (103, 503, 'PAID',      420.00, 'WEB', TIMESTAMP '2026-01-12 09:15:00'),
      (104, 504, 'CANCELLED',  95.00, 'POS', TIMESTAMP '2026-01-13 16:45:00'),
      (105, 505, 'PAID',      310.00, 'APP', TIMESTAMP '2026-01-14 14:20:00')
    ) AS t(order_id, customer_id, status, amount, legacy_channel, updated_at);
  `);
  await conn.run(`COPY orders_batch_v1 TO '${batchV1Path}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  await conn.run(`
    CREATE OR REPLACE TABLE orders_batch_v2 AS
    SELECT
      order_id::BIGINT AS order_id,
      customer_id::VARCHAR AS customer_id,
      status::VARCHAR AS status,
      amount::DECIMAL(8,1) AS amount,
      updated_at::DATE AS updated_at,
      discount_pct::DOUBLE AS discount_pct
    FROM (VALUES
      (101, '501', 'PAID',    250.0, DATE '2026-01-10', 0.0),
      (102, '502', 'PAID',    195.0, DATE '2026-01-11', 5.0),
      (103, '503', 'REFUND',  420.0, DATE '2026-01-12', 0.0),
      (105, '505', 'PAID',    310.0, DATE '2026-01-14', 10.0),
      (106, '506', 'PAID',    540.0, DATE '2026-02-01', 0.0)
    ) AS t(order_id, customer_id, status, amount, updated_at, discount_pct);
  `);
  await conn.run(`COPY orders_batch_v2 TO '${batchV2Path}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  await conn.run(`
    CREATE OR REPLACE TABLE recon_bronze AS
    SELECT * FROM (VALUES
      (1, 200.00, 2),
      (2, 150.00, 1),
      (3, 300.00, 3),
      (4, 170.00, 2),
      (5, 180.00, 1)
    ) AS t(order_id, net_amount, qty);
  `);
  await conn.run(`COPY recon_bronze TO '${reconBronzePath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);
  await conn.run(`COPY recon_bronze TO '${reconSilverPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);
  await conn.run(`
    CREATE OR REPLACE TABLE recon_gold AS
    SELECT * FROM recon_bronze WHERE order_id <> 5;
  `);
  await conn.run(`COPY recon_gold TO '${reconGoldPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  // Fase 2B fixtures: Completude Temporal + SCD Tipo 2 (dirty & clean baselines)
  const temporalGapsPath = posixPath(path.join(outDir, 'daily_revenue_gaps.parquet'));
  const scd2DirtyPath = posixPath(path.join(outDir, 'dim_customers_scd2_dirty.parquet'));
  const scd2CleanPath = posixPath(path.join(outDir, 'dim_customers_scd2_clean.parquet'));

  await conn.run(`
    CREATE OR REPLACE TABLE daily_revenue_gaps AS
    WITH normal_days AS (
      SELECT
        CAST(gs.d AS DATE) AS event_date,
        CASE WHEN (r.i % 2 = 0) THEN 'SP' ELSE 'RJ' END AS store_uf,
        (100.0 + r.i * 15.5)::DOUBLE AS revenue
      FROM generate_series(DATE '2026-01-01', DATE '2026-01-16', INTERVAL 1 DAY) AS gs(d)
      CROSS JOIN range(10) AS r(i)
      WHERE CAST(gs.d AS DATE) NOT IN (DATE '2026-01-06', DATE '2026-01-07', DATE '2026-01-08')
        AND NOT (CAST(gs.d AS DATE) = DATE '2026-01-12' AND r.i > 0)
    )
    SELECT * FROM normal_days
    UNION ALL
    SELECT DATE '1970-01-01', 'SP', 50.0
    UNION ALL
    SELECT DATE '1970-01-01', 'RJ', 40.0
    UNION ALL
    SELECT DATE '2030-05-01', 'SP', 999.0
    UNION ALL
    SELECT DATE '2099-12-31', 'SP', 120.0;
  `);
  await conn.run(`COPY daily_revenue_gaps TO '${temporalGapsPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  await conn.run(`
    CREATE OR REPLACE TABLE dim_customers_scd2_dirty AS
    SELECT * FROM (VALUES
      ('C001', 'Ana Silva',   'Bronze', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-06-01 00:00:00', FALSE),
      ('C001', 'Ana Silva',   'Gold',   TIMESTAMP '2025-06-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
      ('C002', 'Bruno Costa', 'Silver', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-06-15 00:00:00', FALSE),
      ('C002', 'Bruno Costa', 'Gold',   TIMESTAMP '2025-06-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
      ('C003', 'Carla Dias',  'Basic',  TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-03-01 00:00:00', FALSE),
      ('C003', 'Carla Dias',  'Pro',    TIMESTAMP '2025-03-15 00:00:00', NULL::TIMESTAMP,                 TRUE),
      ('C004', 'Diego Lima',  'Basic',  TIMESTAMP '2025-05-10 00:00:00', TIMESTAMP '2025-05-01 00:00:00', TRUE),
      ('C005', 'Eva Souza',   'Pro',    TIMESTAMP '2025-02-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
      ('C005', 'Eva Souza',   'VIP',    TIMESTAMP '2025-02-01 00:00:00', NULL::TIMESTAMP,                 TRUE)
    ) AS t(customer_id, customer_name, tier, valid_from, valid_to, is_current);
  `);
  await conn.run(`COPY dim_customers_scd2_dirty TO '${scd2DirtyPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);

  await conn.run(`
    CREATE OR REPLACE TABLE dim_customers_scd2_clean AS
    SELECT * FROM (VALUES
      ('C001', 'Ana Silva',   'Bronze', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-06-01 00:00:00', FALSE),
      ('C001', 'Ana Silva',   'Gold',   TIMESTAMP '2025-06-01 00:00:00', NULL::TIMESTAMP,                 TRUE),
      ('C002', 'Bruno Costa', 'Silver', TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-04-01 00:00:00', FALSE),
      ('C002', 'Bruno Costa', 'Gold',   TIMESTAMP '2025-04-01 00:00:00', TIMESTAMP '2025-09-01 00:00:00', FALSE),
      ('C002', 'Bruno Costa', 'VIP',    TIMESTAMP '2025-09-01 00:00:00', NULL::TIMESTAMP,                 TRUE)
    ) AS t(customer_id, customer_name, tier, valid_from, valid_to, is_current);
  `);
  await conn.run(`COPY dim_customers_scd2_clean TO '${scd2CleanPath}' (FORMAT PARQUET, COMPRESSION ZSTD);`);
}

function generateCsvAndJsonFixtures() {
  const csvContent = [
    'customer_id;cpf;cep;city;segment',
    '1;00123456789;01310100;São Paulo;enterprise',
    '2;09876543210;04538132;Rio de Janeiro;smb',
    '3;12345678901;30140071;Belo Horizonte;N/A',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'dirty_customers.csv'), csvContent, 'utf8');

  const jsonlContent = [
    JSON.stringify({ event_id: 'ev_1', order_id: 1001, status: 'CREATED', ts: '2026-01-10T10:00:00Z' }),
    JSON.stringify({ event_id: 'ev_2', order_id: 1001, status: 'PAID', ts: '2026-01-10T10:05:00Z' }),
    JSON.stringify({ event_id: 'ev_3', order_id: 1002, status: 'CREATED', ts: '2026-01-11T09:00:00Z' }),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'events.jsonl'), jsonlContent, 'utf8');
}

async function generateXlsxFixture() {
  const workbook = new ExcelJS.Workbook();

  const sheet1 = workbook.addWorksheet('Lancamentos');
  sheet1.addRow(['tx_id', 'conta_codigo', 'valor', 'ativo', 'data_ref']);
  sheet1.addRow([1, '000451', 150.75, true, new Date('2026-01-05T00:00:00Z')]);
  sheet1.addRow([2, '000892', 320.0, false, new Date('2026-01-06T00:00:00Z')]);

  const sheet2 = workbook.addWorksheet('Cadastros');
  sheet2.addRow(['codigo_loja', 'nome_loja', 'uf']);
  sheet2.addRow(['01', 'Matriz Centro', 'SP']);
  sheet2.addRow(['02', 'Filial Sul', 'PR']);
  sheet2.addRow(['03', 'Filial Nordeste', 'PE']);

  await workbook.xlsx.writeFile(path.join(outDir, 'financial_sheets.xlsx'));
}

async function generateDuckdbFixture() {
  const dbPath = path.join(outDir, 'warehouse.duckdb');
  if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
  }
  const inst = await DuckDBInstance.create(dbPath);
  const conn = await inst.connect();
  try {
    await conn.run(`
      CREATE TABLE dim_store (store_id INTEGER, store_name VARCHAR, region VARCHAR);
      INSERT INTO dim_store VALUES
        (1, 'Loja Paulista', 'Sudeste'),
        (2, 'Loja Batel', 'Sul');
      CREATE TABLE fct_sales (sale_id INTEGER, store_id INTEGER, net_amount DOUBLE);
      INSERT INTO fct_sales VALUES
        (10, 1, 500.00),
        (11, 1, 250.50),
        (12, 2, 810.25);
    `);
  } finally {
    conn.closeSync();
    inst.closeSync();
  }
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const inst = await DuckDBInstance.create(':memory:');
  const conn = await inst.connect();
  try {
    await generateParquetFixtures(conn);
  } finally {
    conn.closeSync();
    inst.closeSync();
  }

  generateCsvAndJsonFixtures();
  await generateXlsxFixture();
  await generateDuckdbFixture();

  const files = fs.readdirSync(outDir).sort();
  console.log(`[generate-audit-fixtures] Gerados ${files.length} arquivos em tests/fixtures/generated/: ${files.join(', ')}`);
}

main().catch((err) => {
  console.error('[generate-audit-fixtures] Falha:', err);
  process.exit(1);
});
