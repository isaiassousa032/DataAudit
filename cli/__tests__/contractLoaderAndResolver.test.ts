// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QueryTimeoutError } from '@/core/engine/types';
import { buildInlineDqRules, loadDqContractFile } from '../contracts/contractLoader';
import { CliUsageError } from '../exitCodes';
import { NodeDataEngine } from '../runtime/nodeDataEngine';
import { resolveAndRegisterSource } from '../runtime/sourceResolver';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'generated');

describe('NodeDataEngine, SourceResolver & ContractLoader', () => {
  let tempDir: string;
  const engine = new NodeDataEngine();

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dataaudit-cli-unit-'));
    await engine.initialize();
  });

  afterAll(async () => {
    await engine.dispose();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('inicializa NodeDataEngine com runtime node-native e aplica timeout real via interrupt()', async () => {
    const snap = engine.getSnapshot();
    expect(snap.runtime).toBe('node-native');
    expect(snap.status).toBe('ready');

    await expect(
      engine.executeQuery(
        'SELECT COUNT(*) AS cnt FROM range(80000) a CROSS JOIN range(80000) b WHERE (a.range + b.range) % 13 = 0;',
        { timeoutMs: 120 }
      )
    ).rejects.toThrow(QueryTimeoutError);

    // Motor segue saudável após cancelamento por timeout
    const ok = await engine.executeQuery('SELECT 42 AS answer;');
    expect(ok.rows[0]?.answer).toBe(42);
  });

  it('resolve fontes .parquet, .csv, .xlsx::aba e .duckdb::tabela corretamente', async () => {
    const pq = await resolveAndRegisterSource(
      engine,
      path.join(FIXTURES_DIR, 'clean_orders.parquet')
    );
    expect(pq.registered.rowCount).toBe(4);

    const csv = await resolveAndRegisterSource(
      engine,
      path.join(FIXTURES_DIR, 'dirty_customers.csv'),
      { delimiter: ';', allVarchar: true }
    );
    expect(csv.registered.rowCount).toBe(3);

    const xlsx = await resolveAndRegisterSource(
      engine,
      `${path.join(FIXTURES_DIR, 'financial_sheets.xlsx')}::Cadastros`
    );
    expect(xlsx.registered.sheetName).toBe('Cadastros');
    expect(xlsx.registered.rowCount).toBe(3);

    const duck = await resolveAndRegisterSource(
      engine,
      `${path.join(FIXTURES_DIR, 'warehouse.duckdb')}::fct_sales`
    );
    expect(duck.tableName).toBe('warehouse.fct_sales');

    // Arquivo .duckdb multi-tabela sem --table deve falhar com CliUsageError
    await expect(
      resolveAndRegisterSource(engine, path.join(FIXTURES_DIR, 'warehouse.duckdb'), {
        alias: 'wh_err',
      })
    ).rejects.toThrow(CliUsageError);

    // Aba .xlsx inexistente deve falhar com CliUsageError listando abas
    await expect(
      resolveAndRegisterSource(
        engine,
        `${path.join(FIXTURES_DIR, 'financial_sheets.xlsx')}::AbaInexistente`
      )
    ).rejects.toThrow(CliUsageError);
  });

  it('carrega contrato DQ nativo YAML validado via Zod e dbt schema.yml (version: 2)', async () => {
    const nativePath = path.join(tempDir, 'orders.dq.yml');
    await fs.writeFile(
      nativePath,
      `rules:
  - name: PK única
    ruleType: unique
    columnName: order_id
  - name: Cronologia
    ruleType: cross_column
    assertionExpression: delivered_at >= created_at
    nullBehavior: ignore_nulls
`,
      'utf8'
    );

    const nativeLoaded = await loadDqContractFile(nativePath, 'clean_orders');
    expect(nativeLoaded.sourceKind).toBe('dataaudit_contract');
    expect(nativeLoaded.rules).toHaveLength(2);
    expect(nativeLoaded.rules[0].targetTable).toBe('clean_orders');
    expect(nativeLoaded.rules[1].ruleType).toBe('cross_column');

    const dbtSchemaPath = path.join(tempDir, 'schema.yml');
    await fs.writeFile(
      dbtSchemaPath,
      `version: 2
models:
  - name: clean_orders
    columns:
      - name: order_id
        data_tests:
          - unique
          - not_null
      - name: status
        data_tests:
          - accepted_values:
              values: [PAID, PENDING]
              config:
                severity: warn
`,
      'utf8'
    );

    const dbtLoaded = await loadDqContractFile(dbtSchemaPath, 'clean_orders');
    expect(dbtLoaded.sourceKind).toBe('dbt_schema_yml');
    expect(dbtLoaded.rules).toHaveLength(3);
    expect(dbtLoaded.rules[2].severity).toBe('warn');
    expect(dbtLoaded.rules[2].acceptedValues).toEqual(['PAID', 'PENDING']);

    // Contrato inválido no Zod deve lançar CliUsageError
    const badPath = path.join(tempDir, 'bad.dq.yml');
    await fs.writeFile(badPath, `rules:\n  - ruleType: regra_inexistente\n`, 'utf8');
    await expect(loadDqContractFile(badPath, 'clean_orders')).rejects.toThrow(CliUsageError);

    // Regras inline CLI
    const inline = buildInlineDqRules('clean_orders', {
      uniqueCols: ['order_id'],
      notNullCols: ['order_id,amount'],
      assertions: ['delivered_at >= created_at'],
      ranges: ['amount:0:10000'],
    });
    expect(inline).toHaveLength(5);
    expect(inline[4].minValue).toBe(0);
    expect(inline[4].maxValue).toBe(10000);

    // Contrato reutilizável com targetTable legado diferente do dataset CLI + name vazio
    const reusablePath = path.join(tempDir, 'reusable.dq.yml');
    await fs.writeFile(
      reusablePath,
      `rules:
  - id: ""
    name: ""
    ruleType: unique
    targetTable: orders_prod_legado
    columnName: order_id
  - name: Checagem em tabela auxiliar montada
    ruleType: not_null
    targetTable: dim_store
    columnName: store_id
`,
      'utf8'
    );
    const reusableLoaded = await loadDqContractFile(reusablePath, 'staging_orders', {
      companionTableNames: new Set(['dim_store']),
    });
    expect(reusableLoaded.rules[0].id).toBe('rule_1');
    expect(reusableLoaded.rules[0].name).toBe('unique(order_id)');
    expect(reusableLoaded.rules[0].targetTable).toBe('staging_orders');
    expect(reusableLoaded.rules[1].targetTable).toBe('dim_store');
  });
});
