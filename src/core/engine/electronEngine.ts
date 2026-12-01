import {
  QueryCancelledError,
  QueryTimeoutError,
  type DataEngine,
  type DataEngineCapabilities,
  type DataEngineSnapshot,
  type ExecuteQueryOptions,
  type IngestSourceRequest,
  type QueryExecutionResult,
  type RegisteredDataSource,
  type RuntimeLimitsConfig,
  type TableSchemaInfo,
} from './types';
import type { DataAuditDesktopBridge } from './windowBridge';

type SnapshotListener = (snapshot: DataEngineSnapshot) => void;

export class ElectronDataEngine implements DataEngine {
  readonly capabilities: DataEngineCapabilities = {
    runtime: 'electron-native',
    supportsDirectDiskPaths: true,
    supportsGlobPatterns: true,
    supportsDuckdbAttach: true,
    supportsDiskSpilling: true,
    supportsNativeInterrupt: true,
    recommendedMaxFileSizeMb: null,
  };

  private bridge: DataAuditDesktopBridge;
  private listeners = new Set<SnapshotListener>();
  private snapshot: DataEngineSnapshot = {
    status: 'idle',
    runtime: 'electron-native',
    duckdbVersion: null,
    bundleKind: 'native',
    sources: [],
    respawnCount: 0,
    lastError: null,
    memoryLimitMb: null,
    threads: null,
    tempDirectory: null,
  };

  constructor(bridge: DataAuditDesktopBridge) {
    this.bridge = bridge;
  }

  getSnapshot(): DataEngineSnapshot {
    return this.snapshot;
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: Partial<DataEngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private async syncSnapshot(): Promise<void> {
    try {
      const fresh = await this.bridge.getSnapshot();
      this.emit(fresh);
    } catch {
      // ignora erro transitório de sync
    }
  }

  async initialize(): Promise<void> {
    this.emit({ status: 'initializing', lastError: null });
    try {
      const fresh = await this.bridge.initEngine();
      this.emit(fresh);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ status: 'error', lastError: message });
      throw err;
    }
  }

  async registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource> {
    this.emit({ status: 'executing', lastError: null });
    try {
      const source = await this.bridge.registerSource(request);
      await this.syncSnapshot();
      this.emit({ status: 'ready' });
      return source;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ status: 'ready', lastError: message });
      throw err;
    }
  }

  async listXlsxSheets(source: { filePath?: string; buffer?: ArrayBuffer }): Promise<string[]> {
    return this.bridge.listXlsxSheets(source);
  }

  async removeSource(alias: string): Promise<void> {
    await this.bridge.removeSource(alias);
    await this.syncSnapshot();
  }

  async listTables(): Promise<TableSchemaInfo[]> {
    return this.bridge.listTables();
  }

  async executeQuery(
    sql: string,
    options: ExecuteQueryOptions = {}
  ): Promise<QueryExecutionResult> {
    const requestId =
      options.requestId ?? `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.emit({ status: 'executing', lastError: null });

    try {
      const result = await this.bridge.executeQuery(sql, { ...options, requestId });
      this.emit({ status: 'ready' });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('QUERY_TIMEOUT:')) {
        const ms = Number(message.split('QUERY_TIMEOUT:')[1] ?? options.timeoutMs ?? 30000);
        await this.syncSnapshot();
        this.emit({ status: 'ready' });
        throw new QueryTimeoutError(Number.isFinite(ms) ? ms : 30000, true);
      }
      if (message.includes('QUERY_CANCELLED')) {
        this.emit({ status: 'ready' });
        throw new QueryCancelledError(requestId);
      }
      this.emit({ status: 'ready', lastError: message });
      throw err;
    }
  }

  async cancelQuery(requestId: string): Promise<boolean> {
    const cancelled = await this.bridge.cancelQuery(requestId);
    await this.syncSnapshot();
    return cancelled;
  }

  async updateRuntimeLimits(limits: RuntimeLimitsConfig): Promise<void> {
    const fresh = await this.bridge.updateRuntimeLimits(limits);
    this.emit(fresh);
  }

  async resetSession(): Promise<void> {
    this.emit({ status: 'recovering' });
    const fresh = await this.bridge.resetSession();
    this.emit(fresh);
  }

  async dispose(): Promise<void> {
    this.listeners.clear();
  }
}
