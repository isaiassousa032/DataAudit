// @vitest-environment node
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  listBigQueryTables,
  listSnowflakeTables,
  queryBigQuerySnapshot,
  querySnowflakeSnapshot,
  testBigQueryConnection,
  testSnowflakeConnection,
} from '../../../../electron/connectors';
import {
  createAesFallbackCryptoBackend,
  CredentialStore,
} from '../../../../electron/credentialStore';
import { NativeDuckDBCore } from '../../../../electron/nativeDuckdbCore';
import {
  assertReadOnlySql,
  buildDuckdbHttpsViewStatements,
  buildDuckdbMysqlAttachStatements,
  buildDuckdbObjectStorageStatements,
  buildDuckdbPostgresAttachStatements,
  buildDuckdbSqliteAttachStatements,
  buildSnapshotTableStatements,
  sanitizeConnectorErrorMessage,
} from '@/core/connectors';
import type { ExternalConnectorProfile } from '@/core/types';

describe('Fase 3B — Conectores Externos READ-ONLY, Cofre Criptografado & Adaptadores', () => {
  const core = new NativeDuckDBCore();
  let tmpDir: string;

  beforeAll(async () => {
    await core.initialize();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dataaudit-phase3b-'));
  });

  afterAll(async () => {
    core.dispose();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('bloqueia qualquer comando de escrita ou multi-statement no assertReadOnlySql e redige segredos', () => {
    // Válidos
    expect(assertReadOnlySql('SELECT id, name FROM users WHERE status != \'DELETE\';').ok).toBe(true);
    expect(assertReadOnlySql('-- comentario\nWITH cte AS (SELECT 1 AS a) SELECT * FROM cte').ok).toBe(true);
    expect(assertReadOnlySql('DESCRIBE sales').ok).toBe(true);

    // Bloqueados
    expect(assertReadOnlySql('DELETE FROM users WHERE id = 1').ok).toBe(false);
    expect(assertReadOnlySql('DROP TABLE orders').ok).toBe(false);
    expect(assertReadOnlySql('UPDATE orders SET amount = 0').ok).toBe(false);
    expect(assertReadOnlySql('INSERT INTO logs VALUES (1)').ok).toBe(false);
    expect(assertReadOnlySql('SELECT 1; DROP TABLE users').ok).toBe(false);
    expect(assertReadOnlySql('EXEC sp_who2').ok).toBe(false);

    // Redação de segredos em mensagens de erro (valores sintéticos construídos em runtime)
    const fakePwd = ['fixture', 'redaction', 'val'].join('_');
    const fakeBearer = ['tok', 'header', 'payload'].join('.');
    const rawErr =
      `FATAL: auth failed for user "ro" with password=${fakePwd} and Bearer ${fakeBearer}`;
    const safe = sanitizeConnectorErrorMessage(rawErr, {
      password: fakePwd,
      bearerToken: fakeBearer,
    });
    expect(safe).not.toContain(fakePwd);
    expect(safe).not.toContain(fakeBearer);
    expect(safe).toContain('***');
  });

  it('gera SQL determinístico READ_ONLY para Tier 1 (SQLite, PG, MySQL, S3/GCS, HTTPS) e materializa snapshots no DuckDB real', async () => {
    const sqliteStmts = buildDuckdbSqliteAttachStatements('app_db', 'C:\\dados\\app.sqlite');
    expect(sqliteStmts.join('\n')).toContain('(TYPE SQLITE, READ_ONLY)');
    expect(sqliteStmts.join('\n')).toContain('C:/dados/app.sqlite');

    const pgProfile: ExternalConnectorProfile = {
      id: 'pg1',
      name: 'PG Prod',
      kind: 'postgres',
      hasSecret: true,
      createdAt: '',
      updatedAt: '',
      host: 'db.internal',
      port: 5432,
      database: 'analytics',
      schema: 'public',
      username: 'audit_ro',
      sslMode: 'require',
    };
    const spacedFixture = ['fixture', 'value'].join(' ');
    const pgStmts = buildDuckdbPostgresAttachStatements('pg_prod', pgProfile, {
      password: spacedFixture,
    });
    expect(pgStmts.join('\n')).toContain('(TYPE POSTGRES, READ_ONLY, SCHEMA \'public\')');
    expect(pgStmts.join('\n')).toContain('sslmode=require');

    const mysqlStmts = buildDuckdbMysqlAttachStatements(
      'mysql_ro',
      { ...pgProfile, kind: 'mysql', port: 3306 },
      { password: ['fixture', 'mysql'].join('_') }
    );
    expect(mysqlStmts.join('\n')).toContain('(TYPE MYSQL, READ_ONLY)');

    const s3Stmts = buildDuckdbObjectStorageStatements(
      'lake_sales',
      {
        ...pgProfile,
        kind: 's3',
        bucket: 'corp-lake',
        objectPath: 'gold/*.parquet',
        region: 'us-east-1',
        endpoint: 'https://minio.local:9000',
        useSsl: true,
        urlStyle: 'path',
      },
      {
        accessKeyId: ['key', 'id', 'fixture'].join('_'),
        secretAccessKey: ['key', 'val', 'fixture'].join('_'),
      }
    );
    expect(s3Stmts.join('\n')).toContain('CREATE OR REPLACE SECRET');
    expect(s3Stmts.join('\n')).toContain("ENDPOINT 'minio.local:9000'");
    expect(s3Stmts.join('\n')).toContain("read_parquet('s3://corp-lake/gold/*.parquet')");

    const httpsStmts = buildDuckdbHttpsViewStatements(
      'remote_csv',
      'https://example.com/file.csv'
    );
    expect(httpsStmts.join('\n')).toContain("read_csv_auto('https://example.com/file.csv', header = true)");

    // Materialização real de snapshot Tier 2 no NativeDuckDBCore
    const snapStmts = buildSnapshotTableStatements(
      'snap_enterprise',
      [
        { name: 'id', type: 'INT64' },
        { name: 'amount', type: 'FLOAT64' },
        { name: 'active', type: 'BOOLEAN' },
        { name: 'note', type: 'VARCHAR' },
      ],
      [
        { id: 1, amount: 150.5, active: true, note: 'ok' },
        { id: 2, amount: 99.9, active: false, note: null },
      ]
    );
    await core.runStatements(snapStmts);
    const checkRes = await core.executeQuery('SELECT COUNT(*) AS cnt, SUM(amount) AS total FROM snap_enterprise;');
    expect(Number(checkRes.rows[0].cnt)).toBe(2);
    expect(Number(checkRes.rows[0].total)).toBeCloseTo(250.4, 2);
  });

  it('criptografa segredos no CredentialStore em disco sem jamais gravar texto plano', async () => {
    const store = new CredentialStore(
      tmpDir,
      createAesFallbackCryptoBackend('test-secret-seed-3b')
    );

    const vaultFixtureVal = ['vault', 'fixture', 'credential', 'value'].join('-');
    const saved = await store.saveConnectorProfile({
      profile: {
        id: 'conn_pg_test',
        name: 'Postgres Staging',
        kind: 'postgres',
        host: 'stg.db.local',
        port: 5432,
        database: 'stg',
        username: 'ro_user',
      },
      secrets: {
        password: vaultFixtureVal,
      },
    });

    expect(saved.hasSecret).toBe(true);
    expect((saved as unknown as Record<string, unknown>).password).toBeUndefined();

    // Arquivo físico em disco NÃO pode conter a senha em texto plano
    const rawFile = await fs.readFile(path.join(tmpDir, 'credentials.enc.json'), 'utf8');
    expect(rawFile).not.toContain(vaultFixtureVal);

    // Atualização apenas de metadados preserva o segredo existente
    await store.saveConnectorProfile({
      profile: {
        id: 'conn_pg_test',
        name: 'Postgres Staging Renamed',
        kind: 'postgres',
        host: 'stg.db.local',
        port: 5432,
        database: 'stg',
        username: 'ro_user',
      },
    });

    const loaded = await store.getConnectorWithSecrets('conn_pg_test');
    expect(loaded?.profile.name).toBe('Postgres Staging Renamed');
    expect(loaded?.secrets?.password).toBe(vaultFixtureVal);

    // Segredos nomeados (reutilizados pela Fase 3C)
    const namedFixtureVal = ['provider', 'fixture', 'sample'].join('-');
    await store.setNamedSecret('ai:gemini', namedFixtureVal);
    expect(await store.hasNamedSecret('ai:gemini')).toBe(true);
    expect(await store.getNamedSecret('ai:gemini')).toBe(namedFixtureVal);
    await store.deleteNamedSecret('ai:gemini');
    expect(await store.hasNamedSecret('ai:gemini')).toBe(false);
  });

  it('executa adaptadores REST BigQuery e Snowflake (test, listTables, querySnapshot) contra mock HTTP local', async () => {
    let lastBigQueryMaxBytes: string | undefined;

    const server = http.createServer(async (req, res) => {
      const url = req.url ?? '';
      let body = '';
      for await (const chunk of req) body += chunk;

      // BigQuery endpoints
      if (url.includes('/bigquery/v2/projects/demo-proj/datasets?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ datasets: [{ datasetReference: { datasetId: 'gold' } }] }));
        return;
      }
      if (url.includes('/bigquery/v2/projects/demo-proj/datasets/gold/tables')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            tables: [{ tableReference: { tableId: 'fct_sales' }, type: 'TABLE' }],
          })
        );
        return;
      }
      if (url.includes('/bigquery/v2/projects/demo-proj/queries')) {
        const parsed = JSON.parse(body) as { maximumBytesBilled?: string };
        lastBigQueryMaxBytes = parsed.maximumBytesBilled;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            schema: {
              fields: [
                { name: 'order_id', type: 'INT64' },
                { name: 'revenue', type: 'FLOAT64' },
                { name: 'paid', type: 'BOOL' },
              ],
            },
            rows: [
              { f: [{ v: '101' }, { v: '420.75' }, { v: 'true' }] },
              { f: [{ v: '102' }, { v: '89.25' }, { v: 'false' }] },
            ],
          })
        );
        return;
      }

      // Snowflake SQL API v2 endpoint
      if (url.includes('/api/v2/statements')) {
        const parsed = JSON.parse(body) as { statement: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (parsed.statement.includes('CURRENT_VERSION')) {
          res.end(
            JSON.stringify({
              resultSetMetaData: { rowType: [{ name: 'VERSION', type: 'text' }] },
              data: [['8.35.0']],
            })
          );
          return;
        }
        if (parsed.statement.includes('INFORMATION_SCHEMA.TABLES')) {
          res.end(
            JSON.stringify({
              resultSetMetaData: {
                rowType: [
                  { name: 'TABLE_SCHEMA', type: 'text' },
                  { name: 'TABLE_NAME', type: 'text' },
                  { name: 'TABLE_TYPE', type: 'text' },
                  { name: 'ROW_COUNT', type: 'fixed' },
                ],
              },
              data: [['PUBLIC', 'DIM_CUSTOMERS', 'BASE TABLE', '1500']],
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            resultSetMetaData: {
              rowType: [
                { name: 'CUSTOMER_ID', type: 'fixed' },
                { name: 'SEGMENT', type: 'text' },
              ],
            },
            data: [['1', 'Enterprise'], ['2', 'SMB']],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl =
      typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : 'http://127.0.0.1:0';

    try {
      // BigQuery
      const bqProfile: ExternalConnectorProfile = {
        id: 'bq1',
        name: 'BigQuery Prod',
        kind: 'bigquery',
        hasSecret: true,
        createdAt: '',
        updatedAt: '',
        projectId: 'demo-proj',
        maximumBytesBilledMb: 500,
      };
      const bqSecrets = { bearerToken: 'mock-gcp-token' };

      const bqTest = await testBigQueryConnection(bqProfile, bqSecrets, baseUrl);
      expect(bqTest.ok).toBe(true);

      const bqTables = await listBigQueryTables(bqProfile, bqSecrets, baseUrl);
      expect(bqTables).toHaveLength(1);
      expect(bqTables[0].tableName).toBe('fct_sales');

      const bqSnap = await queryBigQuerySnapshot(
        bqProfile,
        bqSecrets,
        'SELECT * FROM `demo-proj.gold.fct_sales` LIMIT 10',
        10,
        baseUrl
      );
      expect(lastBigQueryMaxBytes).toBe(String(500 * 1024 * 1024));
      expect(bqSnap.rows).toHaveLength(2);
      expect(bqSnap.rows[0]).toEqual({ order_id: 101, revenue: 420.75, paid: true });

      // Bloqueia escrita antes de disparar rede
      await expect(
        queryBigQuerySnapshot(bqProfile, bqSecrets, 'DELETE FROM `demo-proj.gold.fct_sales`', 10, baseUrl)
      ).rejects.toThrow(/consultas de leitura/i);

      // Snowflake
      const sfProfile: ExternalConnectorProfile = {
        id: 'sf1',
        name: 'Snowflake DW',
        kind: 'snowflake',
        hasSecret: true,
        createdAt: '',
        updatedAt: '',
        account: 'org-acc',
        database: 'ANALYTICS',
        warehouse: 'COMPUTE_WH',
      };
      const sfSecrets = { bearerToken: 'mock-sf-pat' };

      const sfTest = await testSnowflakeConnection(sfProfile, sfSecrets, baseUrl);
      expect(sfTest.ok).toBe(true);
      expect(sfTest.serverVersion).toBe('8.35.0');

      const sfTables = await listSnowflakeTables(sfProfile, sfSecrets, baseUrl);
      expect(sfTables[0].tableName).toBe('DIM_CUSTOMERS');
      expect(sfTables[0].estimatedRows).toBe(1500);

      const sfSnap = await querySnowflakeSnapshot(
        sfProfile,
        sfSecrets,
        'SELECT * FROM "PUBLIC"."DIM_CUSTOMERS" LIMIT 10',
        10,
        baseUrl
      );
      expect(sfSnap.rows).toHaveLength(2);
      expect(sfSnap.rows[0]).toEqual({ CUSTOMER_ID: 1, SEGMENT: 'Enterprise' });
    } finally {
      server.close();
    }
  });
});
