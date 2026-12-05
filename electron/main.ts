import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  utilityProcess,
  type UtilityProcess,
} from 'electron';
import type {
  DataEngineSnapshot,
  ExecuteQueryOptions,
  IngestSourceRequest,
  RegisteredDataSource,
  RuntimeLimitsConfig,
} from '@/core/engine/types';
import type {
  PickFilesOptions,
  PickSavePathOptions,
  PrintHtmlToPdfOptions,
  SaveBinaryFileOptions,
  SaveTextFileOptions,
  WorkerCommand,
  WorkerCommandPayload,
  WorkerResponse,
} from './ipcProtocol';
import type { DbtProjectScanResult } from '@/core/types/dbtProject';
import { scanDbtProjectFolder } from './dbtFolderScanner';
import type {
  ConnectorTestResult,
  ImportRemoteTableRequest,
  ImportRemoteTableResult,
  RemoteTableItem,
  SaveConnectorProfileInput,
} from '@/core/types/connectors';
import type {
  AiCloudProviderKind,
  AiCompletionRequest,
  AiProviderKeyStatus,
  AiStreamEvent,
} from '@/core/types/ai';
import {
  executeAiCompletion,
  executeAiCompletionStream,
  listOllamaModels,
} from '@/core/ai/aiProviders';
import {
  assertReadOnlySql,
  buildDuckdbHttpsViewStatements,
  buildDuckdbMysqlAttachStatements,
  buildDuckdbObjectStorageStatements,
  buildDuckdbPostgresAttachStatements,
  buildDuckdbSqliteAttachStatements,
  buildSnapshotTableStatements,
  sanitizeConnectorErrorMessage,
} from '@/core/connectors';
import { quoteSqlIdentifier, sanitizeTableAlias } from '@/core/engine/valueSerializer';
import {
  listBigQueryTables,
  listMssqlTables,
  listSnowflakeTables,
  queryBigQuerySnapshot,
  queryMssqlSnapshot,
  querySnowflakeSnapshot,
  testBigQueryConnection,
  testMssqlConnection,
  testSnowflakeConnection,
} from './connectors';
import {
  createAesFallbackCryptoBackend,
  CredentialStore,
  type SecretCryptoBackend,
} from './credentialStore';

const isDev =
  !app.isPackaged &&
  (process.argv.includes('--dev') ||
    Boolean(process.env.VITE_DEV_SERVER_URL || process.env.DATAAUDIT_DEV));
const isSmokeTest = process.argv.includes('--smoke-test');
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5185';

function getCliArgValue(prefix: string): string | undefined {
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

let mainWindow: BrowserWindow | null = null;
let duckdbProcess: UtilityProcess | null = null;
let workerReadyPromise: Promise<DataEngineSnapshot> | null = null;
let respawnCount = 0;
let credentialStore: CredentialStore | null = null;

function getCredentialStore(): CredentialStore {
  if (credentialStore) return credentialStore;
  let backend: SecretCryptoBackend;
  if (safeStorage.isEncryptionAvailable()) {
    backend = {
      encrypt(plaintext: string): string {
        return `dpapi:${safeStorage.encryptString(plaintext).toString('base64')}`;
      },
      decrypt(ciphertext: string): string {
        if (ciphertext.startsWith('dpapi:')) {
          const buf = Buffer.from(ciphertext.slice('dpapi:'.length), 'base64');
          return safeStorage.decryptString(buf);
        }
        return createAesFallbackCryptoBackend().decrypt(ciphertext);
      },
    };
  } else {
    backend = createAesFallbackCryptoBackend();
  }
  credentialStore = new CredentialStore(app.getPath('userData'), backend);
  return credentialStore;
}

interface PendingWorkerRequest {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer?: NodeJS.Timeout;
}

const pending = new Map<string, PendingWorkerRequest>();
const persistedDiskSources = new Map<string, IngestSourceRequest>();
let currentLimits: RuntimeLimitsConfig = {};

function nextCmdId(): string {
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function rejectAllPending(reason: Error): void {
  for (const [, req] of pending) {
    if (req.timer) clearTimeout(req.timer);
    req.reject(reason);
  }
  pending.clear();
}

function getTempSpillDir(): string {
  return path.join(app.getPath('userData'), 'duckdb-temp');
}

function sendToWorker<T>(
  command: WorkerCommandPayload,
  timeoutMs?: number
): Promise<T> {
  if (!duckdbProcess) {
    return Promise.reject(new Error('UtilityProcess DuckDB não está ativo.'));
  }

  const id = nextCmdId();
  const payload = { ...command, id } as WorkerCommand;

  return new Promise<T>((resolve, reject) => {
    const entry: PendingWorkerRequest = {
      resolve: (val) => resolve(val as T),
      reject,
    };

    if (timeoutMs && timeoutMs > 0) {
      entry.timer = setTimeout(() => {
        pending.delete(id);
        // Tenta interrupt gracioso e, se for query travada, força respawn limpo
        void handleQueryTimeout(
          command.type === 'executeQuery' ? command.options?.requestId : undefined,
          timeoutMs
        ).finally(() => {
          reject(new Error(`QUERY_TIMEOUT:${timeoutMs}`));
        });
      }, timeoutMs);
    }

    pending.set(id, entry);
    duckdbProcess!.postMessage(payload);
  });
}

async function handleQueryTimeout(requestId?: string, _timeoutMs?: number): Promise<void> {
  if (duckdbProcess && requestId) {
    try {
      duckdbProcess.postMessage({
        id: nextCmdId(),
        type: 'cancelQuery',
        requestId,
      } satisfies WorkerCommand);
    } catch {
      // fallback para respawn
    }
  }
  await respawnWorker();
}

async function spawnWorker(): Promise<DataEngineSnapshot> {
  if (duckdbProcess) {
    try {
      duckdbProcess.kill();
    } catch {
      // ignora se já encerrado
    }
    duckdbProcess = null;
  }

  const workerEntry = path.join(__dirname, 'duckdbWorker.cjs');
  const child = utilityProcess.fork(workerEntry, [], {
    serviceName: 'DataAudit DuckDB Engine',
  });
  duckdbProcess = child;

  child.on('message', (raw) => {
    const response = raw as WorkerResponse;
    const req = pending.get(response.id);
    if (!req) return;
    pending.delete(response.id);
    if (req.timer) clearTimeout(req.timer);

    if (response.ok) {
      req.resolve(response.data);
    } else {
      const err = new Error(response.error);
      (err as Error & { code?: string }).code = response.code;
      req.reject(err);
    }
  });

  child.on('exit', (code) => {
    if (duckdbProcess === child) {
      duckdbProcess = null;
      workerReadyPromise = null;
      rejectAllPending(new Error(`Motor DuckDB encerrado inesperadamente (código ${code}).`));
    }
  });

  const snapshot = await sendToWorker<DataEngineSnapshot>({
    type: 'init',
    tempDirectory: getTempSpillDir(),
    limits: currentLimits,
  });

  // Reidrata fontes de disco registradas após um respawn automático
  for (const [, srcReq] of persistedDiskSources) {
    try {
      await sendToWorker<RegisteredDataSource>({
        type: 'registerSource',
        request: srcReq,
      });
    } catch {
      // ignora fonte que foi movida/removida no disco
    }
  }

  const refreshed = await sendToWorker<DataEngineSnapshot>({ type: 'getSnapshot' });
  return { ...refreshed, respawnCount: snapshot.respawnCount + respawnCount };
}

async function ensureWorkerReady(): Promise<DataEngineSnapshot> {
  if (duckdbProcess && workerReadyPromise) {
    await workerReadyPromise;
    const snap = await sendToWorker<DataEngineSnapshot>({ type: 'getSnapshot' });
    return { ...snap, respawnCount: snap.respawnCount + respawnCount };
  }
  workerReadyPromise = spawnWorker();
  return workerReadyPromise;
}

async function respawnWorker(): Promise<DataEngineSnapshot> {
  respawnCount += 1;
  rejectAllPending(new Error('Motor DuckDB reiniciado por timeout ou cancelamento forçado.'));
  workerReadyPromise = spawnWorker();
  return workerReadyPromise;
}

function createWindow(): void {
  const iconPath = path.join(__dirname, '../build-resources/icon.png');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0A0C10',
    title: 'DataAudit — Auditoria Local-First de Dados',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev || process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist-renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('duckdb:init', () => ensureWorkerReady());

  ipcMain.handle('duckdb:snapshot', async () => {
    const snap = await ensureWorkerReady();
    return snap;
  });

  ipcMain.handle('duckdb:registerSource', async (_event, request: IngestSourceRequest) => {
    await ensureWorkerReady();
    const result = await sendToWorker<RegisteredDataSource>({
      type: 'registerSource',
      request,
    });
    if (request.filePaths && request.filePaths.length > 0) {
      persistedDiskSources.set(result.alias, { ...request, alias: result.alias });
    }
    return result;
  });

  ipcMain.handle(
    'duckdb:listXlsxSheets',
    async (_event, source: { filePath?: string; buffer?: ArrayBuffer }) => {
      await ensureWorkerReady();
      return sendToWorker<string[]>({
        type: 'listXlsxSheets',
        filePath: source.filePath,
        buffer: source.buffer ? new Uint8Array(source.buffer) : undefined,
      });
    }
  );

  ipcMain.handle('duckdb:removeSource', async (_event, alias: string) => {
    await ensureWorkerReady();
    await sendToWorker({ type: 'removeSource', alias });
    persistedDiskSources.delete(alias);
  });

  ipcMain.handle('duckdb:listTables', async () => {
    await ensureWorkerReady();
    return sendToWorker({ type: 'listTables' });
  });

  ipcMain.handle(
    'duckdb:executeQuery',
    async (_event, sql: string, options?: ExecuteQueryOptions) => {
      await ensureWorkerReady();
      const timeoutMs = options?.timeoutMs ?? currentLimits.defaultTimeoutMs ?? 30000;
      return sendToWorker(
        {
          type: 'executeQuery',
          sql,
          options,
        },
        timeoutMs
      );
    }
  );

  ipcMain.handle('duckdb:cancelQuery', async (_event, requestId: string) => {
    if (!duckdbProcess) return false;
    try {
      return await sendToWorker<boolean>({ type: 'cancelQuery', requestId }, 3000);
    } catch {
      await respawnWorker();
      return true;
    }
  });

  ipcMain.handle('duckdb:updateLimits', async (_event, limits: RuntimeLimitsConfig) => {
    currentLimits = { ...currentLimits, ...limits };
    await ensureWorkerReady();
    return sendToWorker<DataEngineSnapshot>({ type: 'updateLimits', limits });
  });

  ipcMain.handle('duckdb:resetSession', async () => {
    persistedDiskSources.clear();
    await ensureWorkerReady();
    return sendToWorker<DataEngineSnapshot>({ type: 'resetSession' });
  });

  ipcMain.handle('dialog:pickFiles', async (_event, options?: PickFilesOptions) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const properties: Array<'openFile' | 'multiSelections'> = ['openFile'];
    if (options?.multiSelections !== false) {
      properties.push('multiSelections');
    }

    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: options?.title ?? 'Selecionar arquivos de dados para auditoria',
      properties,
      filters: options?.filters ?? [
        {
          name: 'Arquivos de Dados Suportados',
          extensions: ['parquet', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'xlsx', 'duckdb', 'db'],
        },
        { name: 'Parquet', extensions: ['parquet'] },
        { name: 'CSV / TSV', extensions: ['csv', 'tsv', 'txt'] },
        { name: 'JSON / JSONL', extensions: ['json', 'jsonl', 'ndjson'] },
        { name: 'Excel (.xlsx)', extensions: ['xlsx'] },
        { name: 'DuckDB Database', extensions: ['duckdb', 'db'] },
      ],
    });

    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:saveTextFile', async (_event, options: SaveTextFileOptions) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const result = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: options.defaultPath,
      filters: options.filters ?? [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'HTML', extensions: ['html'] },
        { name: 'YAML', extensions: ['yml', 'yaml'] },
        { name: 'JSON', extensions: ['json'] },
        { name: 'SQL', extensions: ['sql'] },
        { name: 'CSV', extensions: ['csv'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    await fs.writeFile(result.filePath, options.content, 'utf8');
    return { saved: true, filePath: result.filePath };
  });

  ipcMain.handle('dialog:saveBinaryFile', async (_event, options: SaveBinaryFileOptions) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const result = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: options.defaultPath,
      filters: options.filters ?? [
        { name: 'Excel (.xlsx)', extensions: ['xlsx'] },
        { name: 'Apache Parquet', extensions: ['parquet'] },
        { name: 'PDF', extensions: ['pdf'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    await fs.writeFile(result.filePath, Buffer.from(options.data));
    return { saved: true, filePath: result.filePath };
  });

  ipcMain.handle('dialog:pickSavePath', async (_event, options: PickSavePathOptions) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const result = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    return result.filePath;
  });

  ipcMain.handle('export:printHtmlToPdf', async (_event, options: PrintHtmlToPdfOptions) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const saveResult = await dialog.showSaveDialog(win ?? undefined!, {
      defaultPath: options.defaultPath ?? 'relatorio_dataaudit.pdf',
      filters: [{ name: 'Documento PDF', extensions: ['pdf'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) {
      return { saved: false };
    }

    const tmpHtmlPath = path.join(
      app.getPath('temp'),
      `dataaudit-pdf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.html`
    );
    await fs.writeFile(tmpHtmlPath, options.html, 'utf8');

    const printWin = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    try {
      await printWin.loadFile(tmpHtmlPath);
      const pdfBuffer = await printWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
      });
      await fs.writeFile(saveResult.filePath, pdfBuffer);
      return { saved: true, filePath: saveResult.filePath };
    } finally {
      if (!printWin.isDestroyed()) {
        printWin.destroy();
      }
      await fs.unlink(tmpHtmlPath).catch(() => {});
    }
  });

  ipcMain.handle('dialog:pickDirectory', async (_event, title?: string) => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: title ?? 'Selecionar pasta raiz do projeto dbt',
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('dbt:scanProjectFolder', async (_event, dirPath: string): Promise<DbtProjectScanResult> => {
    return scanDbtProjectFolder(dirPath);
  });

  // =========================================================================
  // Conectores Externos READ-ONLY & Cofre Criptografado (Fase 3B)
  // =========================================================================
  ipcMain.handle('connectors:listProfiles', async () => {
    return getCredentialStore().listConnectorProfiles();
  });

  ipcMain.handle('connectors:saveProfile', async (_event, input: SaveConnectorProfileInput) => {
    return getCredentialStore().saveConnectorProfile(input);
  });

  ipcMain.handle('connectors:deleteProfile', async (_event, id: string) => {
    return getCredentialStore().deleteConnectorProfile(id);
  });

  ipcMain.handle(
    'connectors:testConnection',
    async (_event, profileId: string): Promise<ConnectorTestResult> => {
      const startedAt = performance.now();
      const entry = await getCredentialStore().getConnectorWithSecrets(profileId);
      if (!entry) {
        return {
          ok: false,
          latencyMs: 0,
          message: 'Perfil de conexão não encontrado.',
        };
      }
      const { profile, secrets } = entry;

      try {
        if (profile.kind === 'bigquery') {
          return await testBigQueryConnection(profile, secrets);
        }
        if (profile.kind === 'snowflake') {
          return await testSnowflakeConnection(profile, secrets);
        }
        if (profile.kind === 'mssql') {
          return await testMssqlConnection(profile, secrets);
        }

        await ensureWorkerReady();
        const probeAlias = `probe_${sanitizeTableAlias(profile.id).slice(0, 18)}`;

        if (profile.kind === 'sqlite') {
          if (!profile.filePath) throw new Error('Informe o caminho do arquivo .sqlite/.db.');
          const stmts = buildDuckdbSqliteAttachStatements(probeAlias, profile.filePath);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 20000);
          const tables = await sendToWorker<RemoteTableItem[]>({
            type: 'listAttachedCatalogTables',
            alias: probeAlias,
          });
          await sendToWorker({
            type: 'runStatements',
            statements: [`DETACH DATABASE IF EXISTS ${quoteSqlIdentifier(probeAlias)};`],
          });
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - startedAt),
            message: `SQLite válido (READ_ONLY) · ${tables.length} tabela(s) detectada(s).`,
            serverVersion: 'DuckDB sqlite extension',
          };
        }

        if (profile.kind === 'postgres') {
          const stmts = buildDuckdbPostgresAttachStatements(probeAlias, profile, secrets);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 25000);
          const tables = await sendToWorker<RemoteTableItem[]>({
            type: 'listAttachedCatalogTables',
            alias: probeAlias,
          });
          await sendToWorker({
            type: 'runStatements',
            statements: [`DETACH DATABASE IF EXISTS ${quoteSqlIdentifier(probeAlias)};`],
          });
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - startedAt),
            message: `PostgreSQL conectado (READ_ONLY) · ${tables.length} tabela(s) visível(is).`,
            serverVersion: 'DuckDB postgres extension',
          };
        }

        if (profile.kind === 'mysql') {
          const stmts = buildDuckdbMysqlAttachStatements(probeAlias, profile, secrets);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 25000);
          const tables = await sendToWorker<RemoteTableItem[]>({
            type: 'listAttachedCatalogTables',
            alias: probeAlias,
          });
          await sendToWorker({
            type: 'runStatements',
            statements: [`DETACH DATABASE IF EXISTS ${quoteSqlIdentifier(probeAlias)};`],
          });
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - startedAt),
            message: `MySQL conectado (READ_ONLY) · ${tables.length} tabela(s) visível(is).`,
            serverVersion: 'DuckDB mysql extension',
          };
        }

        if (profile.kind === 's3' || profile.kind === 'gcs') {
          const stmts = buildDuckdbObjectStorageStatements(probeAlias, profile, secrets);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 25000);
          await sendToWorker({
            type: 'executeQuery',
            sql: `SELECT * FROM ${quoteSqlIdentifier(probeAlias)} LIMIT 1;`,
            options: { maxRows: 1 },
          });
          await sendToWorker({
            type: 'runStatements',
            statements: [`DROP VIEW IF EXISTS ${quoteSqlIdentifier(probeAlias)};`],
          });
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - startedAt),
            message: `Leitura ${profile.kind.toUpperCase()} validada com sucesso via httpfs.`,
            serverVersion: 'DuckDB httpfs',
          };
        }

        if (profile.kind === 'https_url') {
          if (!profile.url) throw new Error('Informe a URL HTTPS do arquivo.');
          const stmts = buildDuckdbHttpsViewStatements(probeAlias, profile.url, profile.fileFormat);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 25000);
          await sendToWorker({
            type: 'executeQuery',
            sql: `SELECT * FROM ${quoteSqlIdentifier(probeAlias)} LIMIT 1;`,
            options: { maxRows: 1 },
          });
          await sendToWorker({
            type: 'runStatements',
            statements: [`DROP VIEW IF EXISTS ${quoteSqlIdentifier(probeAlias)};`],
          });
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - startedAt),
            message: 'Arquivo HTTPS acessível e legível via DuckDB httpfs.',
            serverVersion: 'DuckDB httpfs',
          };
        }

        throw new Error(`Tipo de conector não suportado: ${profile.kind}`);
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.round(performance.now() - startedAt),
          message: sanitizeConnectorErrorMessage(
            err instanceof Error ? err.message : String(err),
            secrets
          ),
        };
      }
    }
  );

  ipcMain.handle(
    'connectors:listRemoteTables',
    async (_event, profileId: string): Promise<RemoteTableItem[]> => {
      const entry = await getCredentialStore().getConnectorWithSecrets(profileId);
      if (!entry) throw new Error('Perfil de conexão não encontrado.');
      const { profile, secrets } = entry;

      try {
        if (profile.kind === 'bigquery') return await listBigQueryTables(profile, secrets);
        if (profile.kind === 'snowflake') return await listSnowflakeTables(profile, secrets);
        if (profile.kind === 'mssql') return await listMssqlTables(profile, secrets);

        if (profile.kind === 'sqlite' || profile.kind === 'postgres' || profile.kind === 'mysql') {
          await ensureWorkerReady();
          const alias = sanitizeTableAlias(profile.name || profile.kind);
          const stmts =
            profile.kind === 'sqlite'
              ? buildDuckdbSqliteAttachStatements(alias, profile.filePath ?? '')
              : profile.kind === 'postgres'
                ? buildDuckdbPostgresAttachStatements(alias, profile, secrets)
                : buildDuckdbMysqlAttachStatements(alias, profile, secrets);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 30000);
          return await sendToWorker<RemoteTableItem[]>({
            type: 'listAttachedCatalogTables',
            alias,
          });
        }

        return [];
      } catch (err) {
        throw new Error(
          sanitizeConnectorErrorMessage(
            err instanceof Error ? err.message : String(err),
            secrets
          )
        );
      }
    }
  );

  ipcMain.handle(
    'connectors:importRemoteTable',
    async (_event, request: ImportRemoteTableRequest): Promise<ImportRemoteTableResult> => {
      const entry = await getCredentialStore().getConnectorWithSecrets(request.profileId);
      if (!entry) throw new Error('Perfil de conexão não encontrado.');
      const { profile, secrets } = entry;
      const alias = sanitizeTableAlias(request.alias || request.tableName || profile.name);
      const limit = Math.max(1, Math.min(request.limitRows ?? 10000, 100000));

      try {
        await ensureWorkerReady();

        // Tier 1A: ATTACH catálogo READ_ONLY (SQLite, PostgreSQL, MySQL)
        if (profile.kind === 'sqlite' || profile.kind === 'postgres' || profile.kind === 'mysql') {
          const stmts =
            profile.kind === 'sqlite'
              ? buildDuckdbSqliteAttachStatements(alias, profile.filePath ?? '')
              : profile.kind === 'postgres'
                ? buildDuckdbPostgresAttachStatements(alias, profile, secrets)
                : buildDuckdbMysqlAttachStatements(alias, profile, secrets);
          await sendToWorker({ type: 'runStatements', statements: stmts }, 30000);
          const tables = await sendToWorker<RemoteTableItem[]>({
            type: 'listAttachedCatalogTables',
            alias,
          });
          return {
            alias,
            mode: 'attached_catalog',
            rowCount: tables.length,
            columnCount: 0,
            attachedTables: tables.map((t) => t.qualifiedName),
            message: `Catálogo "${alias}" anexado em READ_ONLY (${tables.length} tabela(s) disponíveis na sessão).`,
          };
        }

        // Tier 1B: Object Storage S3/GCS & HTTPS VIEW
        if (profile.kind === 's3' || profile.kind === 'gcs' || profile.kind === 'https_url') {
          const stmts =
            profile.kind === 'https_url'
              ? buildDuckdbHttpsViewStatements(
                  alias,
                  request.objectUri || profile.url || '',
                  request.fileFormat ?? profile.fileFormat
                )
              : buildDuckdbObjectStorageStatements(
                  alias,
                  profile,
                  secrets,
                  request.objectUri,
                  request.fileFormat
                );
          await sendToWorker({ type: 'runStatements', statements: stmts }, 30000);
          const desc = await sendToWorker<{ rows: Array<Record<string, unknown>> }>({
            type: 'executeQuery',
            sql: `DESCRIBE ${quoteSqlIdentifier(alias)};`,
            options: { maxRows: 500 },
          });
          const cnt = await sendToWorker<{ rows: Array<Record<string, unknown>> }>({
            type: 'executeQuery',
            sql: `SELECT COUNT(*) AS cnt FROM ${quoteSqlIdentifier(alias)};`,
            options: { maxRows: 1 },
          });
          const rowCount = Number(cnt.rows[0]?.cnt ?? 0);
          return {
            alias,
            mode: 'view',
            rowCount,
            columnCount: desc.rows.length,
            message: `VIEW "${alias}" criada via httpfs (${rowCount.toLocaleString('pt-BR')} linhas × ${desc.rows.length} colunas).`,
          };
        }

        // Tier 2: Snapshot READ-ONLY (SQL Server, BigQuery, Snowflake)
        const wherePart = request.whereClause?.trim()
          ? ` WHERE ${request.whereClause.trim()}`
          : '';

        let sqlToRun = request.customSelectSql?.trim();
        if (!sqlToRun) {
          if (!request.tableName) {
            throw new Error('Selecione uma tabela remota ou informe uma consulta SELECT.');
          }
          if (profile.kind === 'mssql') {
            const schema = request.schemaName || 'dbo';
            sqlToRun = `SELECT TOP ${limit} * FROM [${schema}].[${request.tableName}]${wherePart}`;
          } else if (profile.kind === 'bigquery') {
            const ds = request.schemaName || profile.dataset || '';
            const proj = profile.projectId || '';
            sqlToRun = `SELECT * FROM \`${proj}.${ds}.${request.tableName}\`${wherePart} LIMIT ${limit}`;
          } else {
            const schema = request.schemaName || profile.schema || 'PUBLIC';
            sqlToRun = `SELECT * FROM "${schema}"."${request.tableName}"${wherePart} LIMIT ${limit}`;
          }
        }

        const guard = assertReadOnlySql(sqlToRun);
        if (!guard.ok) throw new Error(guard.reason);

        const snap =
          profile.kind === 'mssql'
            ? await queryMssqlSnapshot(profile, secrets, guard.sanitizedSql, limit)
            : profile.kind === 'bigquery'
              ? await queryBigQuerySnapshot(profile, secrets, guard.sanitizedSql, limit)
              : await querySnowflakeSnapshot(profile, secrets, guard.sanitizedSql, limit);

        const ddlStmts = buildSnapshotTableStatements(alias, snap.columns, snap.rows);
        await sendToWorker({ type: 'runStatements', statements: ddlStmts }, 45000);

        return {
          alias,
          mode: 'snapshot_table',
          rowCount: snap.rows.length,
          columnCount: snap.columns.length,
          message: `Snapshot "${alias}" importado (${snap.rows.length.toLocaleString('pt-BR')} linhas × ${snap.columns.length} colunas) pronto para auditoria local.`,
        };
      } catch (err) {
        throw new Error(
          sanitizeConnectorErrorMessage(
            err instanceof Error ? err.message : String(err),
            secrets
          )
        );
      }
    }
  );

  // =========================================================================
  // Assistente IA Strict Privacy (safeStorage + HTTP Proxy no Main Process)
  // =========================================================================
  const buildAiKeyStatus = async (): Promise<AiProviderKeyStatus> => {
    const store = getCredentialStore();
    return {
      gemini: await store.hasNamedSecret('ai:gemini'),
      openrouter: await store.hasNamedSecret('ai:openrouter'),
      openai_compatible: await store.hasNamedSecret('ai:openai_compatible'),
      anthropic: await store.hasNamedSecret('ai:anthropic'),
    };
  };

  ipcMain.handle('ai:getKeyStatus', async () => buildAiKeyStatus());

  ipcMain.handle(
    'ai:saveKey',
    async (_event, provider: AiCloudProviderKind, apiKey: string) => {
      const store = getCredentialStore();
      if (apiKey.trim()) {
        await store.setNamedSecret(`ai:${provider}`, apiKey.trim());
      } else {
        await store.deleteNamedSecret(`ai:${provider}`);
      }
      return buildAiKeyStatus();
    }
  );

  ipcMain.handle('ai:deleteKey', async (_event, provider: AiCloudProviderKind) => {
    await getCredentialStore().deleteNamedSecret(`ai:${provider}`);
    return buildAiKeyStatus();
  });

  ipcMain.handle('ai:listOllamaModels', async (_event, baseUrl: string) => {
    return listOllamaModels(baseUrl);
  });

  const activeAiStreams = new Map<string, AbortController>();

  ipcMain.handle('ai:complete', async (_event, request: AiCompletionRequest) => {
    const apiKey =
      request.provider !== 'ollama'
        ? (await getCredentialStore().getNamedSecret(`ai:${request.provider}`)) ?? undefined
        : undefined;
    return executeAiCompletion(request, apiKey);
  });

  ipcMain.handle(
    'ai:completeStreamStart',
    async (event, streamId: string, request: AiCompletionRequest) => {
      const controller = new AbortController();
      activeAiStreams.set(streamId, controller);

      const sendStreamEvent = (payload: AiStreamEvent) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('ai:streamEvent', payload);
        }
      };

      const apiKey =
        request.provider !== 'ollama'
          ? (await getCredentialStore().getNamedSecret(`ai:${request.provider}`)) ?? undefined
          : undefined;

      void executeAiCompletionStream(
        request,
        apiKey,
        (chunk) => sendStreamEvent({ streamId, type: 'delta', text: chunk }),
        controller.signal
      )
        .then((response) => {
          sendStreamEvent({ streamId, type: 'done', response });
        })
        .catch((err) => {
          sendStreamEvent({
            streamId,
            type: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          activeAiStreams.delete(streamId);
        });
    }
  );

  ipcMain.handle('ai:completeStreamCancel', async (_event, streamId: string) => {
    const ctrl = activeAiStreams.get(streamId);
    if (!ctrl) return false;
    ctrl.abort();
    activeAiStreams.delete(streamId);
    return true;
  });
}

async function runPackagedSmokeTest(): Promise<void> {
  const smokeOut = getCliArgValue('--smoke-out=');
  const smokeFile = getCliArgValue('--smoke-file=');

  try {
    const snap = await ensureWorkerReady();
    const healthRes = await sendToWorker<{ rows: Array<Record<string, unknown>> }>({
      type: 'executeQuery',
      sql: 'SELECT version() AS v, 40 + 2 AS answer;',
      options: { maxRows: 1 },
    });

    let fileRowCount: number | null = null;
    if (smokeFile) {
      const reg = await sendToWorker<RegisteredDataSource>({
        type: 'registerSource',
        request: {
          format: 'parquet',
          alias: 'smoke_fixture',
          filePaths: [smokeFile],
        },
      });
      fileRowCount = reg.rowCount;
    }

    const payload = {
      ok: true,
      packaged: app.isPackaged,
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      duckdbVersion: snap.duckdbVersion,
      answer: healthRes.rows[0]?.answer ?? null,
      fileRowCount,
    };

    const json = JSON.stringify(payload, null, 2);
    if (smokeOut) {
      await fs.writeFile(smokeOut, json, 'utf8');
    } else {
      console.log(json);
    }

    if (duckdbProcess) {
      duckdbProcess.kill();
      duckdbProcess = null;
    }
    app.exit(0);
  } catch (err) {
    const failPayload = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    const json = JSON.stringify(failPayload, null, 2);
    if (smokeOut) {
      await fs.writeFile(smokeOut, json, 'utf8');
    } else {
      console.error(json);
    }
    if (duckdbProcess) {
      duckdbProcess.kill();
      duckdbProcess = null;
    }
    app.exit(1);
  }
}

app.whenReady().then(() => {
  if (isSmokeTest) {
    void runPackagedSmokeTest();
    return;
  }

  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (duckdbProcess) {
    try {
      duckdbProcess.kill();
    } catch {
      // ok
    }
    duckdbProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
