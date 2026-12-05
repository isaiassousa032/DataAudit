import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
} from '@/core/engine/types';
import { NativeDuckDBCore } from '../../electron/nativeDuckdbCore';

export interface NodeDataEngineOptions {
  tempDirectory?: string;
  limits?: RuntimeLimitsConfig;
}

/**
 * Adaptador canônico de `NativeDuckDBCore` para a interface `DataEngine` em Node.js puro (CLI & testes).
 * Fornece isolamento de `temp_directory` por processo, timeout com `conn.interrupt()` e limpeza segura.
 */
export class NodeDataEngine implements DataEngine {
  readonly capabilities: DataEngineCapabilities = {
    runtime: 'node-native',
    supportsDirectDiskPaths: true,
    supportsGlobPatterns: true,
    supportsDuckdbAttach: true,
    supportsDiskSpilling: true,
    supportsNativeInterrupt: true,
    recommendedMaxFileSizeMb: null,
  };

  private readonly core = new NativeDuckDBCore();
  private readonly options: NodeDataEngineOptions;
  private ownedTempDir: string | null = null;
  private activeRequestId: string | null = null;
  private defaultTimeoutMs: number;
  private initialized = false;
  private listeners = new Set<(snapshot: DataEngineSnapshot) => void>();

  constructor(options: NodeDataEngineOptions = {}) {
    this.options = options;
    this.defaultTimeoutMs = options.limits?.defaultTimeoutMs ?? 30_000;
  }

  private emit(): void {
    const snap = this.core.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    let tempDir = this.options.tempDirectory;
    if (!tempDir) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataaudit-cli-'));
      this.ownedTempDir = tempDir;
    }

    await this.core.initialize({
      tempDirectory: tempDir,
      limits: this.options.limits,
      runtime: 'node-native',
    });
    this.initialized = true;
    this.emit();
  }

  getSnapshot(): DataEngineSnapshot {
    return this.core.getSnapshot();
  }

  subscribe(listener: (snapshot: DataEngineSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.core.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  async registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource> {
    await this.initialize();
    const res = await this.core.registerSource(request);
    this.emit();
    return res;
  }

  async listXlsxSheets(source: { filePath?: string; buffer?: ArrayBuffer }): Promise<string[]> {
    return this.core.listXlsxSheets(source);
  }

  async removeSource(alias: string): Promise<void> {
    await this.initialize();
    await this.core.removeSource(alias);
    this.emit();
  }

  async listTables(): Promise<TableSchemaInfo[]> {
    await this.initialize();
    return this.core.listTables();
  }

  async executeQuery(
    sql: string,
    options: ExecuteQueryOptions = {}
  ): Promise<QueryExecutionResult> {
    await this.initialize();

    const requestId =
      options.requestId ?? `cli_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    this.activeRequestId = requestId;

    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        timedOut = true;
        this.core.cancelActiveQuery(requestId);
      }, timeoutMs);
      timer.unref?.();
    }

    try {
      const result = await this.core.executeQuery(sql, { ...options, requestId });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (timedOut) {
        throw new QueryTimeoutError(timeoutMs, false);
      }
      if (msg.includes('QUERY_CANCELLED')) {
        throw new QueryCancelledError(requestId);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (this.activeRequestId === requestId) {
        this.activeRequestId = null;
      }
    }
  }

  async cancelQuery(requestId: string): Promise<boolean> {
    return this.core.cancelActiveQuery(requestId);
  }

  cancelActive(): boolean {
    if (!this.activeRequestId) return false;
    return this.core.cancelActiveQuery(this.activeRequestId);
  }

  async updateRuntimeLimits(limits: RuntimeLimitsConfig): Promise<void> {
    if (limits.defaultTimeoutMs && limits.defaultTimeoutMs > 0) {
      this.defaultTimeoutMs = limits.defaultTimeoutMs;
    }
    await this.initialize();
    await this.core.updateLimits(limits);
    this.emit();
  }

  async resetSession(): Promise<void> {
    await this.core.resetSession();
    this.emit();
  }

  async dispose(): Promise<void> {
    this.core.dispose();
    this.initialized = false;
    this.listeners.clear();
    if (this.ownedTempDir) {
      const dir = this.ownedTempDir;
      this.ownedTempDir = null;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignora erro de cleanup temporário no Windows se handle ainda estiver fechando
      }
    }
  }
}
