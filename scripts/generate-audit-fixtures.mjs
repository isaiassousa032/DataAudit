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
