export type ExternalConnectorKind =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 's3'
  | 'gcs'
  | 'https_url'
  | 'mssql'
  | 'bigquery'
  | 'snowflake';

export type ConnectorTier = 'duckdb_attach' | 'duckdb_httpfs' | 'node_adapter';

export interface ExternalConnectorProfile {
  id: string;
  name: string;
  kind: ExternalConnectorKind;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;

  // SQLite
  filePath?: string;

  // PostgreSQL / MySQL / SQL Server / Snowflake
  host?: string;
  port?: number;
  database?: string;
  schema?: string;
  username?: string;
  sslMode?: 'disable' | 'prefer' | 'require';
  trustServerCertificate?: boolean;

  // S3 / R2 / MinIO / GCS
  bucket?: string;
  region?: string;
  endpoint?: string;
  useSsl?: boolean;
  urlStyle?: 'vhost' | 'path';
  objectPath?: string;
  fileFormat?: 'parquet' | 'csv' | 'json';

  // HTTPS direto
  url?: string;

  // BigQuery
  projectId?: string;
  dataset?: string;
  location?: string;
  maximumBytesBilledMb?: number;

  // Snowflake
  account?: string;
  warehouse?: string;
  role?: string;
}

/**
 * Segredos write-only enviados do renderer para o processo main criptografar via safeStorage.
 * NUNCA são retornados de volta ao renderer!
 */
export interface ExternalConnectorSecrets {
  password?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  serviceAccountJson?: string;
  bearerToken?: string;
}

export interface SaveConnectorProfileInput {
  profile: Omit<ExternalConnectorProfile, 'hasSecret' | 'createdAt' | 'updatedAt'>;
  secrets?: ExternalConnectorSecrets;
}

export interface RemoteTableItem {
  schemaName: string;
  tableName: string;
  qualifiedName: string;
  tableType: string;
  estimatedRows?: number;
}

export interface ConnectorTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  serverVersion?: string;
}

export interface ImportRemoteTableRequest {
  profileId: string;
  alias: string;
  schemaName?: string;
  tableName?: string;
  objectUri?: string;
  fileFormat?: 'parquet' | 'csv' | 'json';
  customSelectSql?: string;
  limitRows?: number;
  whereClause?: string;
}

export interface ImportRemoteTableResult {
  alias: string;
  mode: 'attached_catalog' | 'view' | 'snapshot_table';
  rowCount: number;
  columnCount: number;
  attachedTables?: string[];
  message: string;
}
