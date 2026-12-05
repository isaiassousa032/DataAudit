import type {
  DataEngineSnapshot,
  ExecuteQueryOptions,
  IngestSourceRequest,
  QueryExecutionResult,
  RegisteredDataSource,
  RuntimeLimitsConfig,
  TableSchemaInfo,
} from '@/core/engine/types';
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

export type WorkerCommand =
  | {
      id: string;
      type: 'init';
      tempDirectory: string;
      limits?: RuntimeLimitsConfig;
    }
  | {
      id: string;
      type: 'executeQuery';
      sql: string;
      options?: ExecuteQueryOptions;
    }
  | {
      id: string;
      type: 'cancelQuery';
      requestId: string;
    }
  | {
      id: string;
      type: 'registerSource';
      request: IngestSourceRequest;
    }
  | {
      id: string;
      type: 'listXlsxSheets';
      filePath?: string;
      buffer?: Uint8Array;
    }
  | {
      id: string;
      type: 'removeSource';
      alias: string;
    }
  | {
      id: string;
      type: 'listTables';
    }
  | {
      id: string;
      type: 'updateLimits';
      limits: RuntimeLimitsConfig;
    }
  | {
      id: string;
      type: 'resetSession';
    }
  | {
      id: string;
      type: 'getSnapshot';
    }
  | {
      id: string;
      type: 'runStatements';
      statements: string[];
    }
  | {
      id: string;
      type: 'listAttachedCatalogTables';
      alias: string;
    };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type WorkerCommandPayload = DistributiveOmit<WorkerCommand, 'id'>;

export type WorkerResponse =
  | {
      id: string;
      ok: true;
      data: unknown;
    }
  | {
      id: string;
      ok: false;
      error: string;
      code?: 'CANCELLED' | 'TIMEOUT' | 'SQL_ERROR' | 'ENGINE_ERROR';
    };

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

/**
 * Ponte tipada exposta via Electron contextBridge em window.dataAuditBridge.
 */
export interface ElectronDataAuditBridge {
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

  /** Utilitários nativos de sistema de arquivos (sem expor Node fs ao renderer) */
  pickFiles(options?: PickFilesOptions): Promise<string[]>;
  pickDirectory(title?: string): Promise<string | null>;
  scanDbtProjectFolder(dirPath: string): Promise<DbtProjectScanResult>;
  getPathForFile(file: File): string;
  saveTextFile(options: SaveTextFileOptions): Promise<{ saved: boolean; filePath?: string }>;
  saveBinaryFile(options: SaveBinaryFileOptions): Promise<{ saved: boolean; filePath?: string }>;
  pickSavePath(options: PickSavePathOptions): Promise<string | null>;
  printHtmlToPdf(options: PrintHtmlToPdfOptions): Promise<{ saved: boolean; filePath?: string }>;

  /** Conectores Externos READ-ONLY & Cofre Criptografado (safeStorage) */
  listConnectorProfiles(): Promise<ExternalConnectorProfile[]>;
  saveConnectorProfile(input: SaveConnectorProfileInput): Promise<ExternalConnectorProfile>;
  deleteConnectorProfile(id: string): Promise<boolean>;
  testConnectorConnection(profileId: string): Promise<ConnectorTestResult>;
  listRemoteTables(profileId: string): Promise<RemoteTableItem[]>;
  importRemoteTable(request: ImportRemoteTableRequest): Promise<ImportRemoteTableResult>;

  /** Assistente IA Strict Privacy (safeStorage + HTTP proxy no main process) */
  getAiKeyStatus(): Promise<AiProviderKeyStatus>;
  saveAiProviderKey(provider: AiCloudProviderKind, apiKey: string): Promise<AiProviderKeyStatus>;
  deleteAiProviderKey(provider: AiCloudProviderKind): Promise<AiProviderKeyStatus>;
  listOllamaModels(baseUrl: string): Promise<AiOllamaTagsResponse>;
  runAiCompletion(request: AiCompletionRequest): Promise<AiCompletionResponse>;
  startAiStream(streamId: string, request: AiCompletionRequest): Promise<void>;
  cancelAiStream(streamId: string): Promise<boolean>;
  onAiStreamEvent(listener: (event: AiStreamEvent) => void): () => void;
}
