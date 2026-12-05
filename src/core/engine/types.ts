export type EngineRuntimeKind = 'electron-native' | 'web-wasm' | 'node-native';

export type DataEngineStatus =
  | 'idle'
  | 'initializing'
  | 'ready'
  | 'executing'
  | 'recovering'
  | 'error';

export type SupportedSourceFormat = 'parquet' | 'csv' | 'json' | 'xlsx' | 'duckdb';

export interface DataEngineCapabilities {
  runtime: EngineRuntimeKind;
  supportsDirectDiskPaths: boolean;
  supportsGlobPatterns: boolean;
  supportsDuckdbAttach: boolean;
  supportsDiskSpilling: boolean;
  supportsNativeInterrupt: boolean;
  recommendedMaxFileSizeMb: number | null;
}

export interface CsvIngestOptions {
  delimiter?: string;
  header?: boolean;
  encoding?: string;
  allVarchar?: boolean;
}

export interface XlsxIngestOptions {
  sheetName?: string;
  headerRow?: number;
  allVarchar?: boolean;
}

export interface DuckdbIngestOptions {
  readOnly?: boolean;
}

export interface IngestSourceRequest {
  alias?: string;
  format: SupportedSourceFormat;
  /** Desktop: caminhos absolutos no disco ou glob (ex.: C:/dados/*.parquet) */
  filePaths?: string[];
  /** Web ou fallback em memória */
  fileName?: string;
  buffer?: ArrayBuffer;
  csvOptions?: CsvIngestOptions;
  xlsxOptions?: XlsxIngestOptions;
  duckdbOptions?: DuckdbIngestOptions;
}

export interface RegisteredDataSource {
  id: string;
  alias: string;
  format: SupportedSourceFormat;
  relationKind: 'view' | 'table' | 'attached_catalog';
  originLabel: string;
  filePaths?: string[];
  byteSize?: number;
  rowCount: number;
  columnCount: number;
  registeredAt: string;
  attachedTables?: string[];
  sheetName?: string;
  allVarchar?: boolean;
}

export interface QueryColumn {
  name: string;
  type: string;
}

export interface QueryExecutionResult {
  requestId?: string;
  sql: string;
  columns: QueryColumn[];
  rows: Record<string, unknown>[];
  totalRowsInResult: number;
  totalRowsExact: boolean;
  truncated: boolean;
  executionTimeMs: number;
}

export interface TableColumnSchema {
  name: string;
  type: string;
  nullable: boolean;
}

export interface TableSchemaInfo {
  tableName: string;
  qualifiedName: string;
  catalogName: string;
  schemaName: string;
  relationType: 'BASE TABLE' | 'VIEW';
  rowCount: number;
  columns: TableColumnSchema[];
}

export interface RuntimeLimitsConfig {
  memoryLimitMb?: number;
  threads?: number;
  defaultTimeoutMs?: number;
}

export interface DataEngineSnapshot {
  status: DataEngineStatus;
  runtime: EngineRuntimeKind;
  duckdbVersion: string | null;
  bundleKind: 'native' | 'eh' | 'mvp' | null;
  sources: RegisteredDataSource[];
  respawnCount: number;
  lastError: string | null;
  memoryLimitMb: number | null;
  threads: number | null;
  tempDirectory: string | null;
}

export interface ExecuteQueryOptions {
  requestId?: string;
  timeoutMs?: number;
  maxRows?: number;
}

export class QueryTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly workerRespawned: boolean;

  constructor(timeoutMs: number, workerRespawned: boolean) {
    super(
      `Consulta excedeu o limite de ${(timeoutMs / 1000).toFixed(1)}s. ${
        workerRespawned
          ? 'O motor DuckDB foi reiniciado automaticamente com segurança.'
          : 'Não foi possível reiniciar o motor automaticamente.'
      }`
    );
    this.name = 'QueryTimeoutError';
    this.timeoutMs = timeoutMs;
    this.workerRespawned = workerRespawned;
  }
}

export class QueryCancelledError extends Error {
  readonly requestId: string;

  constructor(requestId: string) {
    super('Consulta cancelada pelo usuário.');
    this.name = 'QueryCancelledError';
    this.requestId = requestId;
  }
}

export interface DataEngine {
  readonly capabilities: DataEngineCapabilities;
  initialize(): Promise<void>;
  getSnapshot(): DataEngineSnapshot;
  subscribe(listener: (snapshot: DataEngineSnapshot) => void): () => void;

  registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource>;
  listXlsxSheets(source: { filePath?: string; buffer?: ArrayBuffer }): Promise<string[]>;
  removeSource(alias: string): Promise<void>;
  listTables(): Promise<TableSchemaInfo[]>;

  executeQuery(sql: string, options?: ExecuteQueryOptions): Promise<QueryExecutionResult>;
  cancelQuery(requestId: string): Promise<boolean>;
  exportQueryToParquetBuffer?(sql: string): Promise<Uint8Array>;

  updateRuntimeLimits(limits: RuntimeLimitsConfig): Promise<void>;
  resetSession(): Promise<void>;
  dispose(): Promise<void>;
}
