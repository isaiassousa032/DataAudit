import type { WorkerCommand, WorkerResponse } from './ipcProtocol';
import { NativeDuckDBCore } from './nativeDuckdbCore';

const core = new NativeDuckDBCore();

// O Electron utilityProcess fornece `process.parentPort` nativamente.
const parentPort = (process as unknown as {
  parentPort?: {
    on(event: 'message', listener: (event: { data: WorkerCommand }) => void): void;
    postMessage(message: WorkerResponse): void;
  };
}).parentPort;

if (!parentPort) {
  throw new Error('[duckdbWorker] Deve ser iniciado via Electron utilityProcess.fork().');
}

function reply(response: WorkerResponse): void {
  parentPort!.postMessage(response);
}

parentPort.on('message', async (event) => {
  const cmd = event.data;
  if (!cmd || !cmd.id) return;

  // Cancelamento é tratado imediatamente sem entrar em fila!
  if (cmd.type === 'cancelQuery') {
    const cancelled = core.cancelActiveQuery(cmd.requestId);
    reply({ id: cmd.id, ok: true, data: cancelled });
    return;
  }

  try {
    let data: unknown;
    switch (cmd.type) {
      case 'init':
        data = await core.initialize({
          tempDirectory: cmd.tempDirectory,
          limits: cmd.limits,
        });
        break;
      case 'executeQuery':
        data = await core.executeQuery(cmd.sql, cmd.options);
        break;
      case 'registerSource':
        data = await core.registerSource(cmd.request);
        break;
      case 'listXlsxSheets':
        data = await core.listXlsxSheets({
          filePath: cmd.filePath,
          buffer: cmd.buffer,
        });
        break;
      case 'removeSource':
        await core.removeSource(cmd.alias);
        data = true;
        break;
      case 'listTables':
        data = await core.listTables();
        break;
      case 'updateLimits':
        data = await core.updateLimits(cmd.limits);
        break;
      case 'resetSession':
        data = await core.resetSession();
        break;
      case 'getSnapshot':
        data = core.getSnapshot();
        break;
      case 'runStatements':
        await core.runStatements(cmd.statements);
        data = true;
        break;
      case 'listAttachedCatalogTables':
        data = await core.listAttachedCatalogTables(cmd.alias);
        break;
    }
    reply({ id: cmd.id, ok: true, data });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = message === 'QUERY_CANCELLED' ? 'CANCELLED' : 'SQL_ERROR';
    reply({ id: cmd.id, ok: false, error: message, code });
  }
});
