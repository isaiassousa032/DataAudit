import {
  escapeSqlString,
  quoteSqlIdentifier,
  sanitizeTableAlias,
} from '@/core/engine/valueSerializer';
import type {
  ExternalConnectorKind,
  ExternalConnectorProfile,
  ExternalConnectorSecrets,
} from '@/core/types';

export function getConnectorTier(
  kind: ExternalConnectorKind
): 'duckdb_attach' | 'duckdb_httpfs' | 'node_adapter' {
  if (kind === 'sqlite' || kind === 'postgres' || kind === 'mysql') return 'duckdb_attach';
  if (kind === 's3' || kind === 'gcs' || kind === 'https_url') return 'duckdb_httpfs';
  return 'node_adapter';
}

function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function escapeConnPairValue(val: string): string {
  // Escapa aspas simples e espaços no formato key=value do libpq/mysql
  if (/[\s'\\]/.test(val)) {
    return `'${val.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  }
  return val;
}

export function buildDuckdbSqliteAttachStatements(alias: string, filePath: string): string[] {
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const cleanPath = normalizePosixPath(filePath);
  return [
    'INSTALL sqlite;',
    'LOAD sqlite;',
    `DETACH DATABASE IF EXISTS ${safeAlias};`,
    `ATTACH ${escapeSqlString(cleanPath)} AS ${safeAlias} (TYPE SQLITE, READ_ONLY);`,
  ];
}

export function buildDuckdbPostgresAttachStatements(
  alias: string,
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets
): string[] {
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const parts: string[] = [];
  if (profile.host) parts.push(`host=${escapeConnPairValue(profile.host)}`);
  if (profile.port) parts.push(`port=${profile.port}`);
  if (profile.database) parts.push(`dbname=${escapeConnPairValue(profile.database)}`);
  if (profile.username) parts.push(`user=${escapeConnPairValue(profile.username)}`);
  if (secrets?.password) parts.push(`password=${escapeConnPairValue(secrets.password)}`);
  if (profile.sslMode) parts.push(`sslmode=${escapeConnPairValue(profile.sslMode)}`);

  const connStr = parts.join(' ');
  const schemaClause = profile.schema
    ? `, SCHEMA ${escapeSqlString(profile.schema)}`
    : '';

  return [
    'INSTALL postgres;',
    'LOAD postgres;',
    `DETACH DATABASE IF EXISTS ${safeAlias};`,
    `ATTACH ${escapeSqlString(connStr)} AS ${safeAlias} (TYPE POSTGRES, READ_ONLY${schemaClause});`,
  ];
}

export function buildDuckdbMysqlAttachStatements(
  alias: string,
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets
): string[] {
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const parts: string[] = [];
  if (profile.host) parts.push(`host=${escapeConnPairValue(profile.host)}`);
  if (profile.port) parts.push(`port=${profile.port}`);
  if (profile.database) parts.push(`database=${escapeConnPairValue(profile.database)}`);
  if (profile.username) parts.push(`user=${escapeConnPairValue(profile.username)}`);
  if (secrets?.password) parts.push(`password=${escapeConnPairValue(secrets.password)}`);

  const connStr = parts.join(' ');
  return [
    'INSTALL mysql;',
    'LOAD mysql;',
    `DETACH DATABASE IF EXISTS ${safeAlias};`,
    `ATTACH ${escapeSqlString(connStr)} AS ${safeAlias} (TYPE MYSQL, READ_ONLY);`,
  ];
}

function buildReadFunctionSql(uri: string, format: 'parquet' | 'csv' | 'json'): string {
  const safeUri = escapeSqlString(uri);
  if (format === 'csv') return `read_csv_auto(${safeUri}, header = true)`;
  if (format === 'json') return `read_json_auto(${safeUri})`;
  return `read_parquet(${safeUri})`;
}

export function inferRemoteFileFormat(uri: string): 'parquet' | 'csv' | 'json' {
  const clean = uri.split('?')[0].toLowerCase();
  if (clean.endsWith('.csv') || clean.endsWith('.tsv')) return 'csv';
  if (clean.endsWith('.json') || clean.endsWith('.jsonl') || clean.endsWith('.ndjson')) {
    return 'json';
  }
  return 'parquet';
}

export function buildDuckdbObjectStorageStatements(
  alias: string,
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  uriOverride?: string,
  formatOverride?: 'parquet' | 'csv' | 'json'
): string[] {
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const secretName = quoteSqlIdentifier(`da_secret_${sanitizeTableAlias(profile.id)}`);
  const isGcs = profile.kind === 'gcs';

  const uri =
    uriOverride?.trim() ||
    `${isGcs ? 'gs' : 's3'}://${(profile.bucket ?? '').replace(/\/+$/, '')}/${(
      profile.objectPath ?? ''
    ).replace(/^\/+/, '')}`;
  const format = formatOverride ?? profile.fileFormat ?? inferRemoteFileFormat(uri);

  const secretParams: string[] = [`TYPE ${isGcs ? 'GCS' : 'S3'}`];
  if (secrets?.accessKeyId) secretParams.push(`KEY_ID ${escapeSqlString(secrets.accessKeyId)}`);
  if (secrets?.secretAccessKey) {
    secretParams.push(`SECRET ${escapeSqlString(secrets.secretAccessKey)}`);
  }
  if (secrets?.sessionToken && !isGcs) {
    secretParams.push(`SESSION_TOKEN ${escapeSqlString(secrets.sessionToken)}`);
  }
  if (!isGcs) {
    if (profile.region) secretParams.push(`REGION ${escapeSqlString(profile.region)}`);
    if (profile.endpoint) {
      const cleanEndpoint = profile.endpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      secretParams.push(`ENDPOINT ${escapeSqlString(cleanEndpoint)}`);
      secretParams.push(`USE_SSL ${profile.useSsl === false ? 'false' : 'true'}`);
      secretParams.push(`URL_STYLE ${escapeSqlString(profile.urlStyle ?? 'path')}`);
    }
  }

  return [
    'INSTALL httpfs;',
    'LOAD httpfs;',
    `CREATE OR REPLACE SECRET ${secretName} (${secretParams.join(', ')});`,
    `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM ${buildReadFunctionSql(uri, format)};`,
  ];
}

export function buildDuckdbHttpsViewStatements(
  alias: string,
  url: string,
  formatOverride?: 'parquet' | 'csv' | 'json',
  includeHttpfsExtension = true
): string[] {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('A URL deve começar com http:// ou https://.');
  }
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const format = formatOverride ?? inferRemoteFileFormat(trimmed);
  const viewSql = `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM ${buildReadFunctionSql(trimmed, format)};`;
  if (!includeHttpfsExtension) {
    return [viewSql];
  }
  return ['INSTALL httpfs;', 'LOAD httpfs;', viewSql];
}

function sqlLiteralFromValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Date) return escapeSqlString(val.toISOString());
  if (typeof val === 'object') return escapeSqlString(JSON.stringify(val));
  return escapeSqlString(String(val));
}

function mapRemoteTypeToDuckType(rawType?: string): string {
  const t = (rawType ?? 'VARCHAR').toUpperCase();
  if (/^(BIGINT|INT64|INT8)$/.test(t)) return 'BIGINT';
  if (/^(INT|INTEGER|INT4|INT32|SMALLINT|TINYINT)$/.test(t)) return 'INTEGER';
  if (/^(FLOAT|FLOAT64|DOUBLE|REAL|NUMERIC|DECIMAL|NUMBER|FIXED)/.test(t)) return 'DOUBLE';
  if (/^(BOOL|BOOLEAN|BIT)$/.test(t)) return 'BOOLEAN';
  if (/^DATE$/.test(t)) return 'DATE';
  if (/^(TIMESTAMP|DATETIME|TIMESTAMPTZ)/.test(t)) return 'TIMESTAMP';
  return 'VARCHAR';
}

/**
 * Converte linhas retornadas por conectores Tier 2 (SQL Server, BigQuery, Snowflake)
 * em instruções DDL/INSERT seguras para materializar o snapshot no DuckDB local.
 */
export function buildSnapshotTableStatements(
  alias: string,
  columns: Array<{ name: string; type?: string }>,
  rows: Array<Record<string, unknown>>,
  batchSize = 200
): string[] {
  const safeAlias = quoteSqlIdentifier(sanitizeTableAlias(alias));
  const safeCols =
    columns.length > 0
      ? columns
      : [{ name: '_empty', type: 'VARCHAR' }];

  const colDefs = safeCols
    .map((c) => `${quoteSqlIdentifier(c.name)} ${mapRemoteTypeToDuckType(c.type)}`)
    .join(', ');

  const statements: string[] = [
    `DROP VIEW IF EXISTS ${safeAlias};`,
    `DROP TABLE IF EXISTS ${safeAlias};`,
    `CREATE TABLE ${safeAlias} (${colDefs});`,
  ];

  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const tuples = chunk
      .map(
        (row) =>
          `(${safeCols.map((c) => sqlLiteralFromValue(row[c.name])).join(', ')})`
      )
      .join(',\n');
    statements.push(`INSERT INTO ${safeAlias} VALUES\n${tuples};`);
  }

  return statements;
}
