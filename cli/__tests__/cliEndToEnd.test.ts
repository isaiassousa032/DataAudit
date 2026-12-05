// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI_VERSION } from '../exitCodes';

const CLI_BIN = path.resolve(process.cwd(), 'dist-cli', 'dataaudit.cjs');
const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'generated');

function runBin(args: string[], input?: string) {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30_000,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

describe('DataAudit CLI E2E (binário compilado dist-cli/dataaudit.cjs)', () => {
  let tempDir: string;

  beforeAll(async () => {
    // Garante que o bundle CLI exista antes da suíte E2E (auto-build em clones limpos)
    try {
      await fs.access(CLI_BIN);
    } catch {
      const buildRes = spawnSync(
        process.execPath,
        [path.resolve(process.cwd(), 'scripts', 'build-cli.mjs')],
        { encoding: 'utf8', timeout: 30_000 }
      );
      if (buildRes.status !== 0) {
        throw new Error(`Falha ao gerar bundle CLI para E2E: ${buildRes.stderr}`);
      }
    }
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dataaudit-cli-e2e-'));
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('exibe versão e ajuda com exit code 0', () => {
    const v = runBin(['--version']);
    expect(v.status).toBe(0);
    expect(v.stdout).toContain(`dataaudit v${CLI_VERSION}`);

    const h = runBin(['--help']);
    expect(h.status).toBe(0);
    expect(h.stdout).toContain('xray');
    expect(h.stdout).toContain('diff');
    expect(h.stdout).toContain('dbt');
    expect(h.stdout).toContain('temporal');
    expect(h.stdout).toContain('scd2');
    expect(h.stdout).toContain('check');
    expect(h.stdout).toContain('lint');
  });

  it('xray: audita dirty_orders.parquet em --json/--md garantindo Metadata-Only (0 vazamento PII) e exit codes', () => {
    const dirtyPath = path.join(FIXTURES_DIR, 'dirty_orders.parquet');
    const resJson = runBin(['xray', dirtyPath, '--json']);
    expect(resJson.status).toBe(1);

    const payload = JSON.parse(resJson.stdout);
    expect(payload.generator).toBe('DataAudit v0.4.0');
    expect(payload.privacyMode).toBe('metadata_only_redacted');
    expect(payload.cli.command).toBe('xray');
    expect(payload.cli.exitCode).toBe(1);
    expect(payload.tableReport.piiScan.hasPiiDetected).toBe(true);
    expect(payload.tableReport.profiling.sampleRows).toEqual([]);

    // Asserção estrita LGPD: nenhum valor PII bruto pode vazar no JSON ou Markdown padrão
    expect(resJson.stdout).not.toContain('ana.silva@empresa.com.br');
    expect(resJson.stdout).not.toContain('01234567890');
    expect(resJson.stdout).not.toContain('(11) 98765-4321');

    const resMd = runBin(['xray', dirtyPath, '--md']);
    expect(resMd.status).toBe(1);
    expect(resMd.stdout).toContain('Metadata-Only');
    expect(resMd.stdout).not.toContain('ana.silva@empresa.com.br');
    expect(resMd.stdout).not.toContain('01234567890');

    // --fail-on never deve retornar exit 0 mesmo com achados críticos
    const resNever = runBin(['xray', dirtyPath, '--fail-on', 'never', '--json']);
    expect(resNever.status).toBe(0);
  }, 30_000);

  it('xray: aprova clean_orders.parquet e suporta endereço .duckdb::tabela', () => {
    const cleanRes = runBin(['xray', path.join(FIXTURES_DIR, 'clean_orders.parquet'), '--json']);
    expect(cleanRes.status).toBe(0);

    const duckRes = runBin([
      'xray',
      `${path.join(FIXTURES_DIR, 'warehouse.duckdb')}::fct_sales`,
      '--json',
    ]);
    expect(duckRes.status).toBe(0);
    const duckPayload = JSON.parse(duckRes.stdout);
    expect(duckPayload.tableReport.tableName).toBe('warehouse.fct_sales');
  }, 30_000);

  it('diff: detecta breaking schema drift e diff por chave, redigindo amostras por padrão', () => {
    const v1 = path.join(FIXTURES_DIR, 'orders_batch_v1.parquet');
    const v2 = path.join(FIXTURES_DIR, 'orders_batch_v2.parquet');

    const res = runBin(['diff', v1, v2, '--key', 'order_id', '--json']);
    expect(res.status).toBe(1);
    const payload = JSON.parse(res.stdout);
    expect(payload.schemaDrift.isBreaking).toBe(true);
    expect(payload.batchDiff.keyDiff.modifiedCount).toBeGreaterThan(0);
    // Metadata-Only por padrão
    expect(payload.batchDiff.keyDiff.modifiedSamples).toEqual([]);

    // Com --include-samples libera amostras
    const resSamples = runBin([
      'diff',
      v1,
      v2,
      '--key',
      'order_id',
      '--include-samples',
      '--json',
    ]);
    expect(resSamples.status).toBe(1);
    const payloadSamples = JSON.parse(resSamples.stdout);
    expect(payloadSamples.privacyMode).toBe('full_with_samples');
    expect(payloadSamples.batchDiff.keyDiff.modifiedSamples.length).toBeGreaterThan(0);

    // Mesmo dataset contra si mesmo -> exit 0
    const clean = path.join(FIXTURES_DIR, 'clean_orders.parquet');
    const resSame = runBin(['diff', clean, clean, '--json']);
    expect(resSame.status).toBe(0);
    expect(JSON.parse(resSame.stdout).batchDiff.isIdentical).toBe(true);
  });

  it('dbt: audita projeto demo e projeto limpo local sem inicializar DuckDB', async () => {
    const demoRes = runBin(['dbt', '--demo', '--json']);
    expect(demoRes.status).toBe(1);
    const demoPayload = JSON.parse(demoRes.stdout);
    expect(demoPayload.dbtAudit.counts.fail).toBeGreaterThan(0);

    // Cria mini projeto dbt 100% aderente
    const cleanProjDir = path.join(tempDir, 'clean_dbt');
    await fs.mkdir(path.join(cleanProjDir, 'models', 'staging'), { recursive: true });
    await fs.mkdir(path.join(cleanProjDir, 'models', 'marts'), { recursive: true });
    await fs.writeFile(
      path.join(cleanProjDir, 'dbt_project.yml'),
      `name: 'clean_analytics'\nversion: '1.0.0'\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(cleanProjDir, 'models', 'staging', 'sources.yml'),
      `version: 2\nsources:\n  - name: raw\n    tables:\n      - name: orders\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(cleanProjDir, 'models', 'staging', 'stg_orders.sql'),
      `SELECT order_id, amount FROM {{ source('raw', 'orders') }}\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(cleanProjDir, 'models', 'staging', 'schema.yml'),
      `version: 2\nmodels:\n  - name: stg_orders\n    description: Staging de pedidos.\n    columns:\n      - name: order_id\n        data_tests: [unique, not_null]\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(cleanProjDir, 'models', 'marts', 'fct_orders.sql'),
      `SELECT order_id, amount FROM {{ ref('stg_orders') }}\n`,
      'utf8'
    );
    await fs.writeFile(
      path.join(cleanProjDir, 'models', 'marts', 'schema.yml'),
      `version: 2\nmodels:\n  - name: fct_orders\n    description: Fato de pedidos.\n    columns:\n      - name: order_id\n        data_tests: [unique, not_null]\n`,
      'utf8'
    );

    const cleanRes = runBin(['dbt', cleanProjDir, '--json']);
    expect(cleanRes.status).toBe(0);
    const cleanPayload = JSON.parse(cleanRes.stdout);
    expect(cleanPayload.dbtAudit.score).toBe(100);
    expect(cleanPayload.dbtAudit.findings).toEqual([]);
  });

  it('temporal e scd2: detectam falhas em fixtures sujas e aprovam baseline limpa', () => {
    const tempPath = path.join(FIXTURES_DIR, 'daily_revenue_gaps.parquet');
    const tempRes = runBin([
      'temporal',
      tempPath,
      '--date-col',
      'event_date',
      '--group-by',
      'store_uf',
      '--json',
    ]);
    expect(tempRes.status).toBe(1);
    const tempPayload = JSON.parse(tempRes.stdout);
    expect(tempPayload.temporalReport.missingBucketCount).toBeGreaterThan(0);
    expect(tempPayload.temporalReport.groupCoverages.length).toBeGreaterThan(0);

    const scdDirty = path.join(FIXTURES_DIR, 'dim_customers_scd2_dirty.parquet');
    const scdDirtyRes = runBin(['scd2', scdDirty, '--json']);
    expect(scdDirtyRes.status).toBe(1);
    const scdDirtyPayload = JSON.parse(scdDirtyRes.stdout);
    expect(scdDirtyPayload.scd2Report.overallStatus).toBe('fail');
    // Metadata-Only: sem timeline de entidades quebradas por padrão
    expect(scdDirtyPayload.scd2Report.brokenEntitySamples).toEqual([]);

    const scdClean = path.join(FIXTURES_DIR, 'dim_customers_scd2_clean.parquet');
    const scdCleanRes = runBin(['scd2', scdClean, '--json']);
    expect(scdCleanRes.status).toBe(0);
    expect(JSON.parse(scdCleanRes.stdout).scd2Report.overallStatus).toBe('pass');
  });

  it('check: valida contratos inline, YAML nativo, dbt schema.yml e --out', async () => {
    const cleanPath = path.join(FIXTURES_DIR, 'clean_orders.parquet');
    const dirtyPath = path.join(FIXTURES_DIR, 'dirty_orders.parquet');

    const inlinePass = runBin([
      'check',
      cleanPath,
      '--unique',
      'order_id',
      '--not-null',
      'order_id,amount',
      '--assert',
      'delivered_at >= created_at',
      '--range',
      'amount:0:',
      '--json',
    ]);
    expect(inlinePass.status).toBe(0);
    expect(JSON.parse(inlinePass.stdout).dqSummary.overallStatus).toBe('pass');

    const contractFile = path.join(tempDir, 'dirty_check.yml');
    await fs.writeFile(
      contractFile,
      `rules:
  - name: PK única
    ruleType: unique
    columnName: order_id
  - name: Entrega após criação
    ruleType: cross_column
    assertionExpression: delivered_at >= created_at
`,
      'utf8'
    );

    const outJsonFile = path.join(tempDir, 'out', 'check-report.json');
    const failRes = runBin([
      'check',
      dirtyPath,
      '--contract',
      contractFile,
      '--out',
      outJsonFile,
    ]);
    expect(failRes.status).toBe(1);
    expect(failRes.stdout).toBe(''); // nada no stdout quando usa --out

    const savedJson = JSON.parse(await fs.readFile(outJsonFile, 'utf8'));
    expect(savedJson.privacyMode).toBe('metadata_only_redacted');
    expect(savedJson.dqSummary.failedCount).toBe(2);
    expect(savedJson.dqSummary.results[0].sampleFailingRows).toEqual([]);
  });

  it('lint: executa lint estático (stdin e --sql) e runtime com --join-audit', () => {
    const staticFail = runBin([
      'lint',
      '-',
      '--json',
    ], `SELECT * FROM t_orders o LEFT JOIN t_payments p ON o.order_id = p.order_id WHERE p.method = 'PIX';`);
    expect(staticFail.status).toBe(1);
    const failPayload = JSON.parse(staticFail.stdout);
    expect(
      failPayload.sqlLint.findings.some((f: { ruleId: string }) => f.ruleId === 'LEFT_JOIN_FILTERED_IN_WHERE')
    ).toBe(true);

    const staticClean = runBin([
      'lint',
      '--sql',
      'SELECT order_id, amount FROM clean_orders WHERE amount > 0',
      '--json',
    ]);
    expect(staticClean.status).toBe(0);

    // Runtime lint + join-audit usando DuckDB real
    const dirtyPath = path.join(FIXTURES_DIR, 'dirty_orders.parquet');
    const joinRes = runBin([
      'lint',
      '--sql',
      'SELECT a.order_id, b.amount FROM orders_a a LEFT JOIN orders_b b ON a.order_id = b.order_id',
      '--source',
      `orders_a=${dirtyPath}`,
      '--source',
      `orders_b=${dirtyPath}`,
      '--join-audit',
      '--json',
    ]);
    expect(joinRes.status).toBe(1);
    const joinPayload = JSON.parse(joinRes.stdout);
    expect(joinPayload.joinAnalysis.hasFanout).toBe(true);
  });

  it('retorna exit code 2 (erro de uso) para argumentos inválidos, posicionais extras ou arquivo inexistente', () => {
    const missing = runBin(['xray', path.join(tempDir, 'nao_existe.parquet')]);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('Erro de uso:');

    const badCmd = runBin(['comando_invalido']);
    expect(badCmd.status).toBe(2);
    expect(badCmd.stdout).toBe('');

    const extraPos = runBin([
      'xray',
      path.join(FIXTURES_DIR, 'clean_orders.parquet'),
      path.join(FIXTURES_DIR, 'dirty_orders.parquet'),
    ]);
    expect(extraPos.status).toBe(2);
    expect(extraPos.stderr).toContain('aspas');
  });

  it('cobre casos de borda: .xlsx::aba, mesmo .duckdb no diff, exports dbt/view, --dbt-jinja, gateReasons e exit code 3', async () => {
    // 1) .xlsx::aba no bundle compilado (valida lazy import de exceljs)
    const xlsxRes = runBin([
      'xray',
      `${path.join(FIXTURES_DIR, 'financial_sheets.xlsx')}::Cadastros`,
      '--json',
    ]);
    expect(xlsxRes.status).toBe(0);
    expect(JSON.parse(xlsxRes.stdout).tableReport.profiling.rowCount).toBe(3);

    // 2) xray --export-dbt, --export-masked-view e gateReasons (--min-score / --fail-on-pii)
    const dbtExportDir = path.join(tempDir, 'xray_dbt_export');
    const maskedViewFile = path.join(tempDir, 'masked_orders.sql');
    const xrayGate = runBin([
      'xray',
      path.join(FIXTURES_DIR, 'dirty_orders.parquet'),
      '--min-score',
      '90',
      '--fail-on-pii',
      '--export-dbt',
      dbtExportDir,
      '--export-masked-view',
      maskedViewFile,
      '--json',
    ]);
    expect(xrayGate.status).toBe(1);
    const xrayGateJson = JSON.parse(xrayGate.stdout);
    expect(xrayGateJson.cli.gateReasons).toHaveLength(2);
    expect(await fs.readFile(path.join(dbtExportDir, 'schema.yml'), 'utf8')).toContain('version: 2');
    expect(await fs.readFile(maskedViewFile, 'utf8')).toContain('CREATE OR REPLACE VIEW');

    // 3) diff entre duas tabelas no MESMO arquivo .duckdb
    const whPath = path.join(FIXTURES_DIR, 'warehouse.duckdb');
    const sameDbDiff = runBin([
      'diff',
      `${whPath}::dim_store`,
      `${whPath}::fct_sales`,
      '--schema-only',
      '--json',
    ]);
    expect(sameDbDiff.status).toBe(1);
    expect(JSON.parse(sameDbDiff.stdout).schemaDrift.isBreaking).toBe(true);

    // 4) check com dbt schema.yml (relationships + --source) e contrato reutilizável
    const dbtSchemaContract = path.join(tempDir, 'dbt_check_schema.yml');
    await fs.writeFile(
      dbtSchemaContract,
      `version: 2
models:
  - name: fct_sales
    columns:
      - name: sale_id
        data_tests: [unique, not_null]
      - name: store_id
        data_tests:
          - relationships:
              to: ref('warehouse.dim_store')
              field: store_id
`,
      'utf8'
    );
    const dbtCheckRes = runBin([
      'check',
      `${whPath}::fct_sales`,
      '--contract',
      dbtSchemaContract,
      '--json',
    ]);
    expect(dbtCheckRes.status).toBe(0);
    expect(JSON.parse(dbtCheckRes.stdout).dqSummary.passedCount).toBe(3);

    // 5) scd2 --export-dbt-tests e dbt --generate-schema-yml + ordenação por severidade no terminal
    const scdTestsDir = path.join(tempDir, 'scd2_dbt_tests');
    const scdExportRes = runBin([
      'scd2',
      path.join(FIXTURES_DIR, 'dim_customers_scd2_clean.parquet'),
      '--export-dbt-tests',
      scdTestsDir,
      '--json',
    ]);
    expect(scdExportRes.status).toBe(0);
    const scdFiles = await fs.readdir(path.join(scdTestsDir, 'tests'));
    expect(scdFiles.length).toBe(3);

    const genSchemaPath = path.join(tempDir, 'missing_schema.yml');
    const dbtTermRes = runBin([
      'dbt',
      '--demo',
      '--generate-schema-yml',
      genSchemaPath,
      '--no-color',
    ]);
    expect(dbtTermRes.status).toBe(1);
    expect(await fs.readFile(genSchemaPath, 'utf8')).toContain('version: 2');
    // Verifica que [FAIL] aparece antes de [WARN] e [INFO] na tabela do terminal
    const failIdx = dbtTermRes.stdout.indexOf('[FAIL]');
    const warnIdx = dbtTermRes.stdout.indexOf('[WARN]');
    const infoIdx = dbtTermRes.stdout.indexOf('[INFO]');
    expect(failIdx).toBeGreaterThan(-1);
    expect(failIdx).toBeLessThan(warnIdx);
    expect(warnIdx).toBeLessThan(infoIdx);

    // 6) lint com --dbt-jinja
    const jinjaLint = runBin([
      'lint',
      '--dbt-jinja',
      '--sql',
      `{{ config(materialized='table') }} SELECT o.order_id, o.discount / NULLIF(o.total, 0) AS rate FROM {{ ref('stg_orders') }} o`,
      '--json',
    ]);
    expect(jinjaLint.status).toBe(0);

    // 7) Exit code 3 para erro runtime DuckDB (arquivo Parquet corrompido)
    const corruptParquet = path.join(tempDir, 'corrupt.parquet');
    await fs.writeFile(corruptParquet, 'NOT_A_VALID_PARQUET_FILE', 'utf8');
    const corruptRes = runBin(['xray', corruptParquet, '--json']);
    expect(corruptRes.status).toBe(3);
    expect(corruptRes.stdout).toBe('');
    expect(corruptRes.stderr.length).toBeGreaterThan(0);
  }, 45_000);
});
