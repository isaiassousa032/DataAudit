import { Connection, Request, type ConnectionConfiguration } from 'tedious';
import {
  assertReadOnlySql,
  sanitizeConnectorErrorMessage,
} from '@/core/connectors';
import type {
  ConnectorTestResult,
  ExternalConnectorProfile,
  ExternalConnectorSecrets,
  RemoteTableItem,
} from '@/core/types';

export interface MssqlSnapshotData {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Record<string, unknown>>;
}

function buildTediousConfig(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets
): ConnectionConfiguration {
  if (!profile.host?.trim()) {
    throw new Error('Informe o Host do SQL Server.');
  }
  return {
    server: profile.host.trim(),
    authentication: {
      type: 'default',
      options: {
        userName: profile.username?.trim() ?? '',
        password: secrets?.password ?? '',
      },
    },
    options: {
      port: profile.port ?? 1433,
      database: profile.database?.trim() || undefined,
      encrypt: profile.sslMode !== 'disable',
      trustServerCertificate: profile.trustServerCertificate ?? true,
      connectTimeout: 15000,
      requestTimeout: 30000,
      rowCollectionOnRequestCompletion: false,
      readOnlyIntent: true,
    },
  };
}

function executeMssqlQuery(
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  sql: string,
  maxRows = 5000
): Promise<MssqlSnapshotData> {
  const guard = assertReadOnlySql(sql);
  if (!guard.ok) {
    return Promise.reject(new Error(guard.reason));
  }

  const config = buildTediousConfig(profile, secrets);

  return new Promise<MssqlSnapshotData>((resolve, reject) => {
    const conn = new Connection(config);
    const columns: Array<{ name: string; type: string }> = [];
    const rows: Array<Record<string, unknown>> = [];
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        conn.close();
      } catch {
        // ignore close errors
      }
      if (err) {
        reject(new Error(sanitizeConnectorErrorMessage(err.message, secrets)));
      } else {
        resolve({ columns, rows });
      }
    };

    conn.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));

    conn.on('connect', (connErr) => {
      if (connErr) {
        finish(connErr);
        return;
      }

      const request = new Request(guard.sanitizedSql, (reqErr) => {
        if (reqErr) finish(reqErr);
        else finish();
      });

      request.on('columnMetadata', (metaCols) => {
        if (columns.length === 0) {
          const list = Array.isArray(metaCols) ? metaCols : Object.values(metaCols);
          for (const mc of list) {
            columns.push({
              name: mc.colName || `col_${columns.length + 1}`,
              type: mc.type?.name ?? 'VARCHAR',
            });
          }
        }
      });

      request.on('row', (rowCols) => {
        if (rows.length >= maxRows) return;
        const cells = Array.isArray(rowCols) ? rowCols : Object.values(rowCols);
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < cells.length; i += 1) {
          const cell = cells[i];
          const colName = cell.metadata.colName || columns[i]?.name || `col_${i + 1}`;
          obj[colName] = cell.value ?? null;
        }
        rows.push(obj);
      });

      conn.execSql(request);
    });

    conn.connect();
  });
}

export async function testMssqlConnection(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets
): Promise<ConnectorTestResult> {
  const startedAt = performance.now();
  try {
    const res = await executeMssqlQuery(
      profile,
      secrets,
      'SELECT @@VERSION AS server_version',
      1
    );
    const rawVer = String(res.rows[0]?.server_version ?? 'SQL Server');
    const firstLine = rawVer.split(/\r?\n/)[0].trim();
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
      message: `Conectado ao SQL Server (${profile.host}) em modo READ_ONLY.`,
      serverVersion: firstLine,
    };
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

export async function listMssqlTables(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets
): Promise<RemoteTableItem[]> {
  const res = await executeMssqlQuery(
    profile,
    secrets,
    `SELECT TOP 250 TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
     FROM INFORMATION_SCHEMA.TABLES
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    250
  );

  return res.rows.map((r) => {
    const schemaName = String(r.TABLE_SCHEMA ?? 'dbo');
    const tableName = String(r.TABLE_NAME ?? '');
    return {
      schemaName,
      tableName,
      qualifiedName: `[${schemaName}].[${tableName}]`,
      tableType: String(r.TABLE_TYPE ?? 'BASE TABLE'),
    };
  });
}

export async function queryMssqlSnapshot(
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  sql: string,
  maxRows = 5000
): Promise<MssqlSnapshotData> {
  return executeMssqlQuery(profile, secrets, sql, maxRows);
}
