import type * as DuckDBWasmModule from '@duckdb/duckdb-wasm';
import {
  QueryCancelledError,
  QueryTimeoutError,
  type DataEngine,
  type DataEngineCapabilities,
  type DataEngineSnapshot,
  type ExecuteQueryOptions,
  type IngestSourceRequest,
  type QueryColumn,
  type QueryExecutionResult,
  type RegisteredDataSource,
  type RuntimeLimitsConfig,
  type TableColumnSchema,
  type TableSchemaInfo,
} from './types';
import {
  detectFormatFromPath,
  escapeSqlString,
  normalizeDuckDBValue,
  quoteSqlIdentifier,
  sanitizeTableAlias,
} from './valueSerializer';
import { listXlsxSheetsInBrowser, parseXlsxSheetInBrowser } from './xlsxBrowserLoader';
import { buildDuckdbInsertStatementsForSheet } from './xlsxRowsToSql';

type SnapshotListener = (snapshot: DataEngineSnapshot) => void;

interface CachedWasmSource {
  meta: RegisteredDataSource;
  request: IngestSourceRequest;
  virtualFileName?: string;
  bytes?: Uint8Array;
}

/**
 * Fallback Web 100% browser sobre @duckdb/duckdb-wasm em Dedicated Web Worker.
 * Importa @duckdb/duckdb-wasm via dynamic import para nunca carregar WASM no Desktop!
 */
export class WasmDataEngine implements DataEngine {
  readonly capabilities: DataEngineCapabilities = {
    runtime: 'web-wasm',
    supportsDirectDiskPaths: false,
    supportsGlobPatterns: false,
    supportsDuckdbAttach: false,
    supportsDiskSpilling: false,
    supportsNativeInterrupt: false,
    recommendedMaxFileSizeMb: 300,
  };

  private duckdbMod: typeof DuckDBWasmModule | null = null;
  private db: DuckDBWasmModule.AsyncDuckDB | null = null;
  private conn: DuckDBWasmModule.AsyncDuckDBConnection | null = null;
  private worker: Worker | null = null;
  private initPromise: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private activeRequestId: string | null = null;
  private activeReject: ((err: Error) => void) | null = null;
  private sources = new Map<string, CachedWasmSource>();
  private listeners = new Set<SnapshotListener>();

  private snapshot: DataEngineSnapshot = {
    status: 'idle',
    runtime: 'web-wasm',
    duckdbVersion: null,
    bundleKind: null,
    sources: [],
    respawnCount: 0,
    lastError: null,
    memoryLimitMb: 512,
    threads: 1,
    tempDirectory: null,
  };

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

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async initialize(): Promise<void> {
    if (this.db && this.conn) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.bootWorker().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async bootWorker(): Promise<void> {
    this.emit({ status: 'initializing', lastError: null });

    try {
      const duckdb = this.duckdbMod ?? (await import('@duckdb/duckdb-wasm'));
      this.duckdbMod = duckdb;

      const baseUrl = new URL('.', window.location.href).href.replace(/\/$/, '');
      const localBundles: DuckDBWasmModule.DuckDBBundles = {
        mvp: {
          mainModule: `${baseUrl}/duckdb/duckdb-mvp.wasm`,
          mainWorker: `${baseUrl}/duckdb/duckdb-browser-mvp.worker.js`,
        },
        eh: {
          mainModule: `${baseUrl}/duckdb/duckdb-eh.wasm`,
          mainWorker: `${baseUrl}/duckdb/duckdb-browser-eh.worker.js`,
        },
      };

      const bundle = await duckdb.selectBundle(localBundles);
      if (!bundle.mainWorker || !bundle.mainModule) {
        throw new Error('Bundles locais DuckDB-Wasm ausentes em /public/duckdb/.');
      }

      const bundleKind: 'eh' | 'mvp' = bundle.mainModule.includes('-eh.wasm') ? 'eh' : 'mvp';
      const worker = new Worker(bundle.mainWorker);
      const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
      const db = new duckdb.AsyncDuckDB(logger, worker);

      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      const conn = await db.connect();

      const memMb = this.snapshot.memoryLimitMb ?? 512;
      try {
        await conn.query(`SET memory_limit = '${memMb}MB';`);
      } catch {
        // nem todo build wasm aceita memory_limit customizado
      }

      const versionTable = await conn.query('SELECT version() AS v;');
      const duckdbVersion = String(versionTable.toArray()[0]?.v ?? 'wasm');

      this.worker = worker;
      this.db = db;
      this.conn = conn;

      this.emit({
        status: 'ready',
        bundleKind,
        duckdbVersion,
        lastError: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ status: 'error', lastError: message });
      throw err;
    }
  }

  private async respawnWorkerAndRehydrate(): Promise<boolean> {
    this.emit({ status: 'recovering' });
    try {
      if (this.worker) {
        this.worker.terminate();
      }
      this.worker = null;
      this.db = null;
      this.conn = null;

      await this.bootWorker();

      // Re-registra todas as fontes em memória após respawn
      const existing = Array.from(this.sources.values());
      this.sources.clear();
      for (const entry of existing) {
        try {
          await this.registerSourceInternal(entry.request);
        } catch {
          // ignora fonte que falhou na reidratação
        }
      }

      this.emit({
        status: 'ready',
        respawnCount: this.snapshot.respawnCount + 1,
        sources: Array.from(this.sources.values()).map((s) => s.meta),
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ status: 'error', lastError: message });
      return false;
    }
  }

  private resolveUniqueAlias(desired: string): string {
    const base = sanitizeTableAlias(desired);
    if (!this.sources.has(base)) return base;
    let suffix = 2;
    while (this.sources.has(`${base}_${suffix}`)) {
      suffix += 1;
    }
    return `${base}_${suffix}`;
  }

  private async runRawQuery(sql: string, maxRows = 1000): Promise<QueryExecutionResult> {
    if (!this.conn) {
      throw new Error('Conexão DuckDB-Wasm não inicializada.');
    }
    const startedAt = performance.now();
    const arrowTable = await this.conn.query(sql);
    const fields = arrowTable.schema.fields;
    const columns: QueryColumn[] = fields.map((f) => ({
      name: f.name,
      type: String(f.type),
    }));

    const totalRowsInResult = arrowTable.numRows;
    const truncated = totalRowsInResult > maxRows;
    const limit = Math.min(totalRowsInResult, maxRows);
    const rows: Record<string, unknown>[] = [];

    for (let r = 0; r < limit; r += 1) {
      const rowProxy = arrowTable.get(r);
      const clean: Record<string, unknown> = {};
      for (let c = 0; c < columns.length; c += 1) {
        const col = columns[c];
        const rawVal = rowProxy ? (rowProxy as Record<string, unknown>)[col.name] : null;
        clean[col.name] = normalizeDuckDBValue(rawVal, col.type);
      }
      rows.push(clean);
    }

    const executionTimeMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return {
      sql,
      columns,
      rows,
      totalRowsInResult,
      totalRowsExact: true,
      truncated,
      executionTimeMs,
    };
  }

  private async registerSourceInternal(request: IngestSourceRequest): Promise<RegisteredDataSource> {
    if (!this.db || !this.conn) {
      await this.initialize();
    }
    if (!this.db || !this.conn) {
      throw new Error('DuckDB-Wasm indisponível.');
    }

    const format =
      request.format ??
      detectFormatFromPath(request.fileName ?? '') ??
      'csv';

    if (format === 'duckdb') {
      throw new Error(
        'Anexar arquivos .duckdb locais exige o aplicativo Desktop (DuckDB Nativo). No fallback Web, importe .parquet, .csv, .json ou .xlsx.'
      );
    }

    if (!request.buffer) {
      throw new Error('No modo Web Fallback, envie o arquivo (ArrayBuffer) para registro em memória.');
    }

    const fileName = request.fileName ?? `upload.${format}`;
    const alias = request.alias
      ? sanitizeTableAlias(request.alias)
      : this.resolveUniqueAlias(fileName);
    const safeAlias = quoteSqlIdentifier(alias);

    if (format === 'xlsx') {
      const parsed = await parseXlsxSheetInBrowser({
        buffer: request.buffer,
        sheetName: request.xlsxOptions?.sheetName,
        headerRow: request.xlsxOptions?.headerRow ?? 1,
        allVarchar: request.xlsxOptions?.allVarchar ?? false,
      });
      const { createSql, insertBatches } = buildDuckdbInsertStatementsForSheet(alias, parsed);
      await this.conn.query(`DROP VIEW IF EXISTS ${safeAlias};`);
      await this.conn.query(`DROP TABLE IF EXISTS ${safeAlias};`);
      await this.conn.query(createSql);
      for (const batchSql of insertBatches) {
        await this.conn.query(batchSql);
      }

      const meta: RegisteredDataSource = {
        id: `src_${alias}_${Date.now()}`,
        alias,
        format: 'xlsx',
        relationKind: 'table',
        originLabel: `${fileName} [${parsed.sheetName}]`,
        byteSize: request.buffer.byteLength,
        rowCount: parsed.rows.length,
        columnCount: parsed.columns.length,
        registeredAt: new Date().toISOString(),
        sheetName: parsed.sheetName,
        allVarchar: request.xlsxOptions?.allVarchar,
      };
      this.sources.set(alias, { meta, request: { ...request, alias } });
      return meta;
    }

    const virtualFileName = `${alias}.${format}`;
    const bytes = new Uint8Array(request.buffer.slice(0));
    await this.db.registerFileBuffer(virtualFileName, bytes);

    await this.conn.query(`DROP TABLE IF EXISTS ${safeAlias};`);
    await this.conn.query(`DROP VIEW IF EXISTS ${safeAlias};`);

    if (format === 'parquet') {
      await this.conn.query(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_parquet(${escapeSqlString(virtualFileName)});`
      );
    } else if (format === 'csv') {
      const opts: string[] = [];
      if (request.csvOptions?.delimiter) {
        opts.push(`delim = ${escapeSqlString(request.csvOptions.delimiter)}`);
      }
      if (request.csvOptions?.header !== undefined) {
        opts.push(`header = ${request.csvOptions.header ? 'true' : 'false'}`);
      }
      if (request.csvOptions?.allVarchar) {
        opts.push('all_varchar = true');
      }
      const optsClause = opts.length > 0 ? `, ${opts.join(', ')}` : '';
      await this.conn.query(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_csv_auto(${escapeSqlString(virtualFileName)}${optsClause});`
      );
    } else if (format === 'json') {
      await this.conn.query(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_json_auto(${escapeSqlString(virtualFileName)});`
      );
    }

    const countRes = await this.runRawQuery(`SELECT COUNT(*) AS cnt FROM ${safeAlias};`, 1);
    const descRes = await this.runRawQuery(`DESCRIBE ${safeAlias};`, 500);

    const meta: RegisteredDataSource = {
      id: `src_${alias}_${Date.now()}`,
      alias,
      format,
      relationKind: 'view',
      originLabel: fileName,
      byteSize: request.buffer.byteLength,
      rowCount: Number(countRes.rows[0]?.cnt ?? 0),
      columnCount: descRes.rows.length,
      registeredAt: new Date().toISOString(),
      allVarchar: request.csvOptions?.allVarchar,
    };

    this.sources.set(alias, { meta, request: { ...request, alias }, virtualFileName, bytes });
    return meta;
  }

  async registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource> {
    await this.initialize();
    return this.enqueue(async () => {
      this.emit({ status: 'executing', lastError: null });
      try {
        const meta = await this.registerSourceInternal(request);
        this.emit({
          status: 'ready',
          sources: Array.from(this.sources.values()).map((s) => s.meta),
        });
        return meta;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.emit({ status: 'ready', lastError: message });
        throw err;
      }
    });
  }

  async listXlsxSheets(source: { filePath?: string; buffer?: ArrayBuffer }): Promise<string[]> {
    if (!source.buffer) {
      throw new Error('No modo Web Fallback, forneça o buffer do arquivo .xlsx.');
    }
    return listXlsxSheetsInBrowser(source.buffer);
  }

  async removeSource(alias: string): Promise<void> {
    await this.initialize();
    return this.enqueue(async () => {
      if (!this.conn) return;
      const safeAlias = quoteSqlIdentifier(alias);
      await this.conn.query(`DROP VIEW IF EXISTS ${safeAlias};`);
      await this.conn.query(`DROP TABLE IF EXISTS ${safeAlias};`);
      this.sources.delete(alias);
      this.emit({
        sources: Array.from(this.sources.values()).map((s) => s.meta),
      });
    });
  }

  async listTables(): Promise<TableSchemaInfo[]> {
    await this.initialize();
    return this.enqueue(async () => {
      const tablesRes = await this.runRawQuery(
        `SELECT table_catalog AS catalog_name, table_schema AS schema_name, table_name AS rel_name, table_type AS rel_type
         FROM information_schema.tables
         WHERE table_schema NOT IN ('information_schema', 'pg_catalog')
         ORDER BY table_name;`,
        500
      );

      const results: TableSchemaInfo[] = [];
      for (const row of tablesRes.rows) {
        const tableName = String(row.rel_name ?? '');
        const catalogName = String(row.catalog_name ?? 'memory');
        const schemaName = String(row.schema_name ?? 'main');
        const relationType = String(row.rel_type ?? '').includes('VIEW') ? 'VIEW' : 'BASE TABLE';
        const safeTbl = quoteSqlIdentifier(tableName);

        let rowCount = 0;
        let columns: TableColumnSchema[] = [];
        try {
          const cntRes = await this.runRawQuery(`SELECT COUNT(*) AS cnt FROM ${safeTbl};`, 1);
          const descRes = await this.runRawQuery(`DESCRIBE ${safeTbl};`, 500);
          rowCount = Number(cntRes.rows[0]?.cnt ?? 0);
          columns = descRes.rows.map((c) => ({
            name: String(c.column_name ?? ''),
            type: String(c.column_type ?? 'UNKNOWN'),
            nullable: String(c.null ?? 'YES').toUpperCase() !== 'NO',
          }));
        } catch {
          // ignora relação inacessível
        }

        results.push({
          tableName,
          qualifiedName: tableName,
          catalogName,
          schemaName,
          relationType,
          rowCount,
          columns,
        });
      }
      return results;
    });
  }

  async executeQuery(
    sql: string,
    options: ExecuteQueryOptions = {}
  ): Promise<QueryExecutionResult> {
    await this.initialize();
    const requestId =
      options.requestId ?? `wasm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timeoutMs = options.timeoutMs ?? 15000;
    const maxRows = options.maxRows ?? 1000;

    return this.enqueue(async () => {
      this.emit({ status: 'executing', lastError: null });
      this.activeRequestId = requestId;

      let timer: ReturnType<typeof setTimeout> | null = null;

      try {
        const result = await new Promise<QueryExecutionResult>((resolve, reject) => {
          this.activeReject = reject;

          timer = setTimeout(() => {
            this.activeReject = null;
            void this.respawnWorkerAndRehydrate().then((respawned) => {
              reject(new QueryTimeoutError(timeoutMs, respawned));
            });
          }, timeoutMs);

          this.runRawQuery(sql, maxRows)
            .then((res) => {
              if (timer) clearTimeout(timer);
              this.activeReject = null;
              resolve({ ...res, requestId });
            })
            .catch((err) => {
              if (timer) clearTimeout(timer);
              this.activeReject = null;
              reject(err);
            });
        });

        this.emit({ status: 'ready' });
        return result;
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (!(err instanceof QueryTimeoutError) && !(err instanceof QueryCancelledError)) {
          this.emit({
            status: 'ready',
            lastError: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      } finally {
        this.activeRequestId = null;
        this.activeReject = null;
      }
    });
  }

  async exportQueryToParquetBuffer(sql: string): Promise<Uint8Array> {
    if (!this.db || !this.conn) {
      await this.initialize();
    }
    const cleanSql = sql.trim().replace(/;+\s*$/, '');
    if (!cleanSql) {
      throw new Error('Nenhuma consulta SQL para exportar.');
    }
    const tmpFile = `__export_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.parquet`;
    await this.conn!.query(`COPY (${cleanSql}) TO '${tmpFile}' (FORMAT PARQUET);`);
    try {
      return await this.db!.copyFileToBuffer(tmpFile);
    } finally {
      try {
        await this.db!.dropFile(tmpFile);
      } catch {
        // ignora limpeza temporária
      }
    }
  }

  async cancelQuery(requestId: string): Promise<boolean> {
    if (this.activeRequestId !== requestId || !this.activeReject) {
      return false;
    }
    const rejectFn = this.activeReject;
    this.activeReject = null;
    await this.respawnWorkerAndRehydrate();
    rejectFn(new QueryCancelledError(requestId));
    return true;
  }

  async updateRuntimeLimits(limits: RuntimeLimitsConfig): Promise<void> {
    if (limits.memoryLimitMb) {
      this.emit({ memoryLimitMb: Math.min(2048, Math.max(256, limits.memoryLimitMb)) });
    }
  }

  async resetSession(): Promise<void> {
    this.sources.clear();
    await this.respawnWorkerAndRehydrate();
  }

  async dispose(): Promise<void> {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.db = null;
    this.conn = null;
    this.listeners.clear();
  }
}
