import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import type {
  DataEngineSnapshot,
  EngineRuntimeKind,
  ExecuteQueryOptions,
  IngestSourceRequest,
  QueryColumn,
  QueryExecutionResult,
  RegisteredDataSource,
  RuntimeLimitsConfig,
  TableColumnSchema,
  TableSchemaInfo,
} from '@/core/engine/types';
import {
  detectFormatFromPath,
  escapeSqlString,
  normalizeDuckDBValue,
  quoteQualifiedName,
  quoteSqlIdentifier,
  sanitizeTableAlias,
} from '@/core/engine/valueSerializer';
import {
  buildDuckdbInsertStatementsForSheet,
  buildParsedSheetTable,
} from '@/core/engine/xlsxRowsToSql';

interface StoredSourceEntry {
  meta: RegisteredDataSource;
  originalRequest: IngestSourceRequest;
}

function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function safeFileByteSize(filePaths?: string[]): number | undefined {
  if (!filePaths || filePaths.length === 0) return undefined;
  let total = 0;
  let counted = 0;
  for (const fp of filePaths) {
    if (fp.includes('*') || fp.includes('?')) continue;
    try {
      const stat = fs.statSync(fp);
      if (stat.isFile()) {
        total += stat.size;
        counted += 1;
      }
    } catch {
      // ignora padrões glob ou caminhos inacessíveis
    }
  }
  return counted > 0 ? total : undefined;
}

/**
 * Núcleo analítico sobre @duckdb/node-api (N-API nativo).
 * Roda tanto no utilityProcess do Electron quanto diretamente na suíte Vitest!
 */
export class NativeDuckDBCore {
  private instance: DuckDBInstance | null = null;
  private conn: DuckDBConnection | null = null;
  private queryQueue: Promise<unknown> = Promise.resolve();
  private sources = new Map<string, StoredSourceEntry>();
  private activeQueryId: string | null = null;
  private cancelledRequestIds = new Set<string>();
  private duckdbVersion: string | null = null;
  private tempDirectory: string | null = null;
  private memoryLimitMb: number | null = null;
  private threads: number | null = null;
  private respawnCount = 0;
  private lastError: string | null = null;
  private status: DataEngineSnapshot['status'] = 'idle';
  private runtimeKind: EngineRuntimeKind = 'electron-native';

  async initialize(options?: {
    tempDirectory?: string;
    limits?: RuntimeLimitsConfig;
    runtime?: EngineRuntimeKind;
  }): Promise<DataEngineSnapshot> {
    if (this.instance && this.conn) {
      return this.getSnapshot();
    }

    if (options?.runtime) {
      this.runtimeKind = options.runtime;
    }
    this.status = 'initializing';
    this.lastError = null;

    try {
      const tempDir =
        options?.tempDirectory ?? path.join(os.tmpdir(), 'dataaudit-duckdb-spill');
      fs.mkdirSync(tempDir, { recursive: true });
      this.tempDirectory = tempDir;

      const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
      const defaultMemoryMb = Math.max(
        1024,
        Math.min(Math.floor(totalRamMb * 0.65), 16384)
      );
      const memMb = options?.limits?.memoryLimitMb ?? defaultMemoryMb;
      const threads = options?.limits?.threads ?? Math.max(2, os.cpus().length);

      this.memoryLimitMb = memMb;
      this.threads = threads;

      this.instance = await DuckDBInstance.create(':memory:', {
        temp_directory: normalizePosixPath(tempDir),
        memory_limit: `${memMb}MB`,
        threads: String(threads),
      });
      this.conn = await this.instance.connect();

      const versionRes = await this.executeQuery('SELECT version() AS v;', { maxRows: 1 });
      this.duckdbVersion = String(versionRes.rows[0]?.v ?? 'unknown');
      this.status = 'ready';
      return this.getSnapshot();
    } catch (err) {
      this.status = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  getSnapshot(): DataEngineSnapshot {
    return {
      status: this.status,
      runtime: this.runtimeKind,
      duckdbVersion: this.duckdbVersion,
      bundleKind: 'native',
      sources: Array.from(this.sources.values()).map((entry) => entry.meta),
      respawnCount: this.respawnCount,
      lastError: this.lastError,
      memoryLimitMb: this.memoryLimitMb,
      threads: this.threads,
      tempDirectory: this.tempDirectory,
    };
  }

  private ensureConnection(): DuckDBConnection {
    if (!this.conn) {
      throw new Error('Motor DuckDB nativo ainda não foi inicializado.');
    }
    return this.conn;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queryQueue.then(task, task);
    this.queryQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async updateLimits(limits: RuntimeLimitsConfig): Promise<DataEngineSnapshot> {
    return this.enqueue(async () => {
      const conn = this.ensureConnection();
      if (limits.memoryLimitMb && limits.memoryLimitMb >= 256) {
        await conn.run(`SET memory_limit = '${Math.floor(limits.memoryLimitMb)}MB';`);
        this.memoryLimitMb = Math.floor(limits.memoryLimitMb);
      }
      if (limits.threads && limits.threads >= 1) {
        await conn.run(`SET threads = ${Math.floor(limits.threads)};`);
        this.threads = Math.floor(limits.threads);
      }
      return this.getSnapshot();
    });
  }

  cancelActiveQuery(requestId: string): boolean {
    this.cancelledRequestIds.add(requestId);
    if (this.conn && (!requestId || this.activeQueryId === requestId)) {
      this.conn.interrupt();
      return true;
    }
    return false;
  }

  private async runQueryDirect(
    sql: string,
    options: ExecuteQueryOptions = {}
  ): Promise<QueryExecutionResult> {
    const conn = this.ensureConnection();
    const requestId =
      options.requestId ?? `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const maxRows = options.maxRows ?? 1000;
    const startedAt = performance.now();

    if (this.cancelledRequestIds.has(requestId)) {
      this.cancelledRequestIds.delete(requestId);
      throw new Error('QUERY_CANCELLED');
    }

    this.activeQueryId = requestId;
    this.status = 'executing';

    try {
      const reader = await conn.streamAndReadUntil(sql, maxRows + 1);
      const colNames = reader.deduplicatedColumnNames();
      const colTypes = reader.columnTypes();
      const columns: QueryColumn[] = colNames.map((name, idx) => ({
        name,
        type: colTypes[idx]?.toString() ?? 'UNKNOWN',
      }));

      const rawRows = reader.getRowObjectsJson();
      const totalRead = rawRows.length;
      const truncated = totalRead > maxRows || !reader.done;
      const sliced = truncated ? rawRows.slice(0, maxRows) : rawRows;

      const rows: Record<string, unknown>[] = sliced.map((rawRow) => {
        const clean: Record<string, unknown> = {};
        for (let idx = 0; idx < columns.length; idx += 1) {
          const col = columns[idx];
          clean[col.name] = normalizeDuckDBValue(rawRow[col.name], col.type);
        }
        return clean;
      });

      const executionTimeMs = Math.round((performance.now() - startedAt) * 100) / 100;
      return {
        requestId,
        sql,
        columns,
        rows,
        totalRowsInResult: truncated ? Math.max(totalRead, maxRows) : totalRead,
        totalRowsExact: reader.done && totalRead <= maxRows,
        truncated,
        executionTimeMs,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (
        this.cancelledRequestIds.has(requestId) ||
        message.toLowerCase().includes('interrupt')
      ) {
        throw new Error('QUERY_CANCELLED');
      }
      throw err;
    } finally {
      this.cancelledRequestIds.delete(requestId);
      if (this.activeQueryId === requestId) {
        this.activeQueryId = null;
      }
      this.status = 'ready';
    }
  }

  async executeQuery(
    sql: string,
    options: ExecuteQueryOptions = {}
  ): Promise<QueryExecutionResult> {
    return this.enqueue(() => this.runQueryDirect(sql, options));
  }

  /**
   * Executa um lote sequencial de instruções DDL/ATTACH/SECRET dentro da fila do motor.
   */
  async runStatements(statements: string[]): Promise<void> {
    return this.enqueue(async () => {
      const conn = this.ensureConnection();
      for (const stmt of statements) {
        const trimmed = stmt.trim();
        if (!trimmed) continue;
        await conn.run(trimmed);
      }
    });
  }

  async listAttachedCatalogTables(alias: string): Promise<
    Array<{
      schemaName: string;
      tableName: string;
      qualifiedName: string;
      tableType: string;
      estimatedRows?: number;
    }>
  > {
    const cleanAlias = sanitizeTableAlias(alias);
    const res = await this.executeQuery(
      `SELECT schema_name, table_name AS rel_name, 'BASE TABLE' AS rel_type, estimated_size
       FROM duckdb_tables()
       WHERE database_name = ${escapeSqlString(cleanAlias)}
         AND internal = false
       UNION ALL
       SELECT schema_name, view_name AS rel_name, 'VIEW' AS rel_type, NULL AS estimated_size
       FROM duckdb_views()
       WHERE database_name = ${escapeSqlString(cleanAlias)}
         AND internal = false
       ORDER BY 1, 2;`,
      { maxRows: 500 }
    );
    return res.rows.map((r) => {
      const schemaName = String(r.schema_name ?? 'main');
      const tableName = String(r.rel_name ?? '');
      return {
        schemaName,
        tableName,
        qualifiedName:
          schemaName === 'main'
            ? `${cleanAlias}.${tableName}`
            : `${cleanAlias}.${schemaName}.${tableName}`,
        tableType: String(r.rel_type ?? 'BASE TABLE'),
        estimatedRows:
          r.estimated_size !== null && r.estimated_size !== undefined
            ? Number(r.estimated_size)
            : undefined,
      };
    });
  }

  async listXlsxSheets(source: { filePath?: string; buffer?: Uint8Array | ArrayBuffer }): Promise<string[]> {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    if (source.filePath) {
      await workbook.xlsx.readFile(source.filePath);
    } else if (source.buffer) {
      const nodeBuf = Buffer.isBuffer(source.buffer)
        ? source.buffer
        : source.buffer instanceof Uint8Array
          ? Buffer.from(source.buffer.buffer, source.buffer.byteOffset, source.buffer.byteLength)
          : Buffer.from(source.buffer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await workbook.xlsx.load(nodeBuf as any);
    } else {
      throw new Error('Informe filePath ou buffer para listar as abas do arquivo .xlsx.');
    }
    return workbook.worksheets.map((ws) => ws.name);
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

  private buildPathListSql(filePaths: string[]): string {
    const normalized = filePaths.map((p) => escapeSqlString(normalizePosixPath(p)));
    if (normalized.length === 1) {
      return normalized[0];
    }
    return `[${normalized.join(', ')}]`;
  }

  async registerSource(request: IngestSourceRequest): Promise<RegisteredDataSource> {
    const conn = this.ensureConnection();
    const filePaths = request.filePaths ?? [];
    const primaryLabel =
      filePaths.length === 1
        ? filePaths[0]
        : filePaths.length > 1
          ? `${path.basename(filePaths[0])} (+${filePaths.length - 1} arquivo(s))`
          : request.fileName ?? 'upload';

    const format =
      request.format ??
      detectFormatFromPath(filePaths[0] ?? request.fileName ?? '') ??
      'csv';

    const alias = request.alias
      ? sanitizeTableAlias(request.alias)
      : this.resolveUniqueAlias(
          filePaths.length > 0 ? path.basename(filePaths[0]) : request.fileName ?? 'dataset'
        );

    const safeAlias = quoteSqlIdentifier(alias);

    if (format === 'duckdb') {
      if (filePaths.length === 0) {
        throw new Error('Para anexar um banco .duckdb no Desktop, informe o caminho do arquivo.');
      }
      const targetPath = normalizePosixPath(filePaths[0]);
      const readOnlyClause = request.duckdbOptions?.readOnly !== false ? ' (READ_ONLY)' : '';
      // Desanexa caso já exista um catálogo com o mesmo alias
      try {
        await conn.run(`DETACH DATABASE IF EXISTS ${safeAlias};`);
      } catch {
        // ok se não existir
      }
      await conn.run(`ATTACH ${escapeSqlString(targetPath)} AS ${safeAlias}${readOnlyClause};`);

      const tablesRes = await this.executeQuery(
        `SELECT schema_name AS table_schema, table_name
         FROM duckdb_tables()
         WHERE database_name = ${escapeSqlString(alias)}
           AND internal = false
         UNION ALL
         SELECT schema_name AS table_schema, view_name AS table_name
         FROM duckdb_views()
         WHERE database_name = ${escapeSqlString(alias)}
           AND internal = false
         ORDER BY 1, 2;`,
        { maxRows: 500 }
      );

      const attachedTables = tablesRes.rows.map((r) => {
        const schema = String(r.table_schema ?? 'main');
        const tbl = String(r.table_name ?? '');
        return schema === 'main' ? `${alias}.${tbl}` : `${alias}.${schema}.${tbl}`;
      });

      const meta: RegisteredDataSource = {
        id: `src_${alias}_${Date.now()}`,
        alias,
        format: 'duckdb',
        relationKind: 'attached_catalog',
        originLabel: primaryLabel,
        filePaths,
        byteSize: safeFileByteSize(filePaths),
        rowCount: attachedTables.length,
        columnCount: 0,
        registeredAt: new Date().toISOString(),
        attachedTables,
      };

      this.sources.set(alias, { meta, originalRequest: { ...request, alias } });
      return meta;
    }

    if (format === 'xlsx') {
      const { default: ExcelJS } = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      if (filePaths.length > 0) {
        await workbook.xlsx.readFile(filePaths[0]);
      } else if (request.buffer) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await workbook.xlsx.load(Buffer.from(request.buffer) as any);
      } else {
        throw new Error('Arquivo .xlsx sem caminho nem buffer de entrada.');
      }

      const targetSheetName = request.xlsxOptions?.sheetName ?? workbook.worksheets[0]?.name;
      const worksheet = targetSheetName
        ? workbook.getWorksheet(targetSheetName)
        : workbook.worksheets[0];

      if (!worksheet) {
        throw new Error(`Aba "${targetSheetName ?? '(primeira)'}" não encontrada na planilha.`);
      }

      const rawRows: unknown[][] = [];
      worksheet.eachRow({ includeEmpty: false }, (row) => {
        // row.values no ExcelJS é 1-indexado (índice 0 é undefined)
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        rawRows.push(vals);
      });

      const parsed = buildParsedSheetTable({
        sheetName: worksheet.name,
        rawRows,
        headerRow: request.xlsxOptions?.headerRow ?? 1,
        allVarchar: request.xlsxOptions?.allVarchar ?? false,
      });

      const { createSql, insertBatches } = buildDuckdbInsertStatementsForSheet(alias, parsed);
      await conn.run(`DROP VIEW IF EXISTS ${safeAlias};`);
      await conn.run(`DROP TABLE IF EXISTS ${safeAlias};`);
      await conn.run(createSql);
      for (const batchSql of insertBatches) {
        await conn.run(batchSql);
      }

      const meta: RegisteredDataSource = {
        id: `src_${alias}_${Date.now()}`,
        alias,
        format: 'xlsx',
        relationKind: 'table',
        originLabel: `${primaryLabel} [${worksheet.name}]`,
        filePaths,
        byteSize: safeFileByteSize(filePaths) ?? request.buffer?.byteLength,
        rowCount: parsed.rows.length,
        columnCount: parsed.columns.length,
        registeredAt: new Date().toISOString(),
        sheetName: worksheet.name,
        allVarchar: request.xlsxOptions?.allVarchar,
      };

      this.sources.set(alias, { meta, originalRequest: { ...request, alias } });
      return meta;
    }

    if (filePaths.length === 0) {
      throw new Error(`Formato ${format} exige filePaths no motor Desktop nativo.`);
    }

    const pathExpr = this.buildPathListSql(filePaths);
    await conn.run(`DROP TABLE IF EXISTS ${safeAlias};`);
    await conn.run(`DROP VIEW IF EXISTS ${safeAlias};`);

    if (format === 'parquet') {
      await conn.run(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_parquet(${pathExpr}, union_by_name = true);`
      );
    } else if (format === 'csv') {
      const opts: string[] = ['ignore_errors = false'];
      if (request.csvOptions?.delimiter) {
        opts.push(`delim = ${escapeSqlString(request.csvOptions.delimiter)}`);
      }
      if (request.csvOptions?.header !== undefined) {
        opts.push(`header = ${request.csvOptions.header ? 'true' : 'false'}`);
      }
      if (request.csvOptions?.allVarchar) {
        opts.push('all_varchar = true');
      }
      await conn.run(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_csv_auto(${pathExpr}, ${opts.join(', ')});`
      );
    } else if (format === 'json') {
      await conn.run(
        `CREATE OR REPLACE VIEW ${safeAlias} AS SELECT * FROM read_json_auto(${pathExpr});`
      );
    }

    const countRes = await this.executeQuery(`SELECT COUNT(*) AS cnt FROM ${safeAlias};`, {
      maxRows: 1,
    });
    const descRes = await this.executeQuery(`DESCRIBE ${safeAlias};`, { maxRows: 500 });

    const rowCount = Number(countRes.rows[0]?.cnt ?? 0);
    const columnCount = descRes.rows.length;

    const meta: RegisteredDataSource = {
      id: `src_${alias}_${Date.now()}`,
      alias,
      format,
      relationKind: 'view',
      originLabel: primaryLabel,
      filePaths,
      byteSize: safeFileByteSize(filePaths),
      rowCount,
      columnCount,
      registeredAt: new Date().toISOString(),
      allVarchar: request.csvOptions?.allVarchar,
    };

    this.sources.set(alias, { meta, originalRequest: { ...request, alias } });
    return meta;
  }

  async removeSource(alias: string): Promise<void> {
    const conn = this.ensureConnection();
    const existing = this.sources.get(alias);
    const safeAlias = quoteSqlIdentifier(alias);

    if (existing?.meta.relationKind === 'attached_catalog') {
      await conn.run(`DETACH DATABASE IF EXISTS ${safeAlias};`);
    } else {
      await conn.run(`DROP VIEW IF EXISTS ${safeAlias};`);
      await conn.run(`DROP TABLE IF EXISTS ${safeAlias};`);
    }

    this.sources.delete(alias);
  }

  async listTables(): Promise<TableSchemaInfo[]> {
    // Identifica catálogos de rede (Postgres/MySQL) para evitar COUNT(*) pesado em rede durante listTables()
    const remoteNetworkCatalogs = new Set<string>();
    try {
      const dbsRes = await this.executeQuery(
        `SELECT database_name, type FROM duckdb_databases();`,
        { maxRows: 100 }
      );
      for (const r of dbsRes.rows) {
        const dbType = String(r.type ?? '').toLowerCase();
        if (dbType === 'postgres' || dbType === 'mysql') {
          remoteNetworkCatalogs.add(String(r.database_name ?? ''));
        }
      }
    } catch {
      // ignora se duckdb_databases não estiver disponível
    }

    const tablesRes = await this.executeQuery(
      `SELECT database_name AS catalog_name, schema_name, table_name AS rel_name, 'BASE TABLE' AS rel_type, estimated_size
       FROM duckdb_tables()
       WHERE internal = false
         AND database_name NOT IN ('system', 'temp')
       UNION ALL
       SELECT database_name AS catalog_name, schema_name, view_name AS rel_name, 'VIEW' AS rel_type, NULL AS estimated_size
       FROM duckdb_views()
       WHERE internal = false
         AND database_name NOT IN ('system', 'temp')
       ORDER BY catalog_name, schema_name, rel_name;`,
      { maxRows: 500 }
    );

    const results: TableSchemaInfo[] = [];

    for (const row of tablesRes.rows) {
      const catalogName = String(row.catalog_name ?? 'memory');
      const schemaName = String(row.schema_name ?? 'main');
      const tableName = String(row.rel_name ?? '');
      const relationType = String(row.rel_type) === 'VIEW' ? 'VIEW' : 'BASE TABLE';

      const isDefaultMemory = catalogName === 'memory' && schemaName === 'main';
      const qualifiedName = isDefaultMemory
        ? tableName
        : schemaName === 'main'
          ? `${catalogName}.${tableName}`
          : `${catalogName}.${schemaName}.${tableName}`;

      const sqlTarget = isDefaultMemory
        ? quoteSqlIdentifier(tableName)
        : quoteQualifiedName([catalogName, schemaName, tableName]);

      let rowCount = Number(row.estimated_size ?? 0);
      let columns: TableColumnSchema[] = [];

      try {
        if (!remoteNetworkCatalogs.has(catalogName)) {
          const cntRes = await this.executeQuery(`SELECT COUNT(*) AS cnt FROM ${sqlTarget};`, {
            maxRows: 1,
          });
          rowCount = Number(cntRes.rows[0]?.cnt ?? 0);
        }
        const descRes = await this.executeQuery(`DESCRIBE ${sqlTarget};`, { maxRows: 500 });
        columns = descRes.rows.map((colRow) => ({
          name: String(colRow.column_name ?? ''),
          type: String(colRow.column_type ?? 'UNKNOWN'),
          nullable: String(colRow.null ?? 'YES').toUpperCase() !== 'NO',
        }));
      } catch {
        // ignora view/tabela temporariamente inacessível
      }

      results.push({
        tableName: isDefaultMemory ? tableName : qualifiedName,
        qualifiedName,
        catalogName,
        schemaName,
        relationType,
        rowCount,
        columns,
      });
    }

    return results;
  }

  async resetSession(): Promise<DataEngineSnapshot> {
    this.sources.clear();
    if (this.conn) {
      this.conn.closeSync();
      this.conn = null;
    }
    if (this.instance) {
      this.instance.closeSync();
      this.instance = null;
    }
    this.respawnCount += 1;
    return this.initialize({
      tempDirectory: this.tempDirectory ?? undefined,
      limits: {
        memoryLimitMb: this.memoryLimitMb ?? undefined,
        threads: this.threads ?? undefined,
      },
    });
  }

  dispose(): void {
    this.sources.clear();
    if (this.conn) {
      this.conn.closeSync();
      this.conn = null;
    }
    if (this.instance) {
      this.instance.closeSync();
      this.instance = null;
    }
    this.status = 'idle';
  }
}
