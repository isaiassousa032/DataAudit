import type {
  DataEngineSnapshot,
  ExecuteQueryOptions,
  IngestSourceRequest,
  QueryExecutionResult,
  RegisteredDataSource,
  RuntimeLimitsConfig,
  TableSchemaInfo,
} from './types';
import type { DbtProjectScanResult } from '@/core/types/dbtProject';
import type {
  ConnectorTestResult,
  ExternalConnectorProfile,
  ImportRemoteTableRequest,
  ImportRemoteTableResult,
  RemoteTableItem,
  SaveConnectorProfileInput,
} from '@/core/types/connectors';
import type {
  AiCloudProviderKind,
  AiCompletionRequest,
  AiCompletionResponse,
  AiOllamaTagsResponse,
  AiProviderKeyStatus,
  AiStreamEvent,
} from '@/core/types/ai';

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

export interface SaveBinaryFileOptions {
  defaultPath?: string;
  data: Uint8Array;
  filters?: NativeDialogFilter[];
}

export interface PickSavePathOptions {
  defaultPath?: string;
  filters?: NativeDialogFilter[];
}

export interface PrintHtmlToPdfOptions {
  defaultPath?: string;
  html: string;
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
  pickDirectory(title?: string): Promise<string | null>;
  scanDbtProjectFolder(dirPath: string): Promise<DbtProjectScanResult>;
  getPathForFile(file: File): string;
  saveTextFile(options: SaveTextFileOptions): Promise<{ saved: boolean; filePath?: string }>;
  saveBinaryFile(options: SaveBinaryFileOptions): Promise<{ saved: boolean; filePath?: string }>;
  pickSavePath(options: PickSavePathOptions): Promise<string | null>;
  printHtmlToPdf(options: PrintHtmlToPdfOptions): Promise<{ saved: boolean; filePath?: string }>;

  listConnectorProfiles(): Promise<ExternalConnectorProfile[]>;
  saveConnectorProfile(input: SaveConnectorProfileInput): Promise<ExternalConnectorProfile>;
  deleteConnectorProfile(id: string): Promise<boolean>;
  testConnectorConnection(profileId: string): Promise<ConnectorTestResult>;
  listRemoteTables(profileId: string): Promise<RemoteTableItem[]>;
  importRemoteTable(request: ImportRemoteTableRequest): Promise<ImportRemoteTableResult>;

  getAiKeyStatus(): Promise<AiProviderKeyStatus>;
  saveAiProviderKey(provider: AiCloudProviderKind, apiKey: string): Promise<AiProviderKeyStatus>;
  deleteAiProviderKey(provider: AiCloudProviderKind): Promise<AiProviderKeyStatus>;
  listOllamaModels(baseUrl: string): Promise<AiOllamaTagsResponse>;
  runAiCompletion(request: AiCompletionRequest): Promise<AiCompletionResponse>;
  startAiStream(streamId: string, request: AiCompletionRequest): Promise<void>;
  cancelAiStream(streamId: string): Promise<boolean>;
  onAiStreamEvent(listener: (event: AiStreamEvent) => void): () => void;
}

declare global {
  interface Window {
    dataAuditBridge?: DataAuditDesktopBridge;
  }
}
