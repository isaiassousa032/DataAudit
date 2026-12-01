import type {
  DataEngineSnapshot,
  ExecuteQueryOptions,
  IngestSourceRequest,
  QueryExecutionResult,
  RegisteredDataSource,
  RuntimeLimitsConfig,
  TableSchemaInfo,
} from './types';

export interface NativeDialogFilter {
  name: string;
  extensions: string[];
}

export interface PickFilesOptions {
  title?: string;
  multiSelections?: boolean;
  filters?: NativeDialogFilter[];
}

export interface SaveTextFileOptions {
  defaultPath?: string;
  content: string;
  filters?: NativeDialogFilter[];
}

export interface DataAuditDesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  readonly electronVersion: string;

  initEngine(): Promise<DataEngineSnapshot>;
  getSnapshot(): Promise<DataEngineSnapshot>;
  registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource>;
  listXlsxSheets(source: { filePath?: string; buffer?: ArrayBuffer }): Promise<string[]>;
  removeSource(alias: string): Promise<void>;
  listTables(): Promise<TableSchemaInfo[]>;
  executeQuery(sql: string, options?: ExecuteQueryOptions): Promise<QueryExecutionResult>;
  cancelQuery(requestId: string): Promise<boolean>;
  updateRuntimeLimits(limits: RuntimeLimitsConfig): Promise<DataEngineSnapshot>;
  resetSession(): Promise<DataEngineSnapshot>;

  pickFiles(options?: PickFilesOptions): Promise<string[]>;
  getPathForFile(file: File): string;
  saveTextFile(options: SaveTextFileOptions): Promise<{ saved: boolean; filePath?: string }>;
}

declare global {
  interface Window {
    dataAuditBridge?: DataAuditDesktopBridge;
  }
}
