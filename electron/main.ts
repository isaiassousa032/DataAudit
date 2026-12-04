import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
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
  SaveTextFileOptions,
  WorkerCommand,
  WorkerCommandPayload,
  WorkerResponse,
} from './ipcProtocol';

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
    backgroundColor: '#0D0E14',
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
        { name: 'YAML', extensions: ['yml', 'yaml'] },
        { name: 'JSON', extensions: ['json'] },
        { name: 'SQL', extensions: ['sql'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    await fs.writeFile(result.filePath, options.content, 'utf8');
    return { saved: true, filePath: result.filePath };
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
