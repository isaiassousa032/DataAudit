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

function resolveSnowflakeBaseUrl(profile: ExternalConnectorProfile, override?: string): string {
  if (override) return override.replace(/\/+$/, '');
  const account = profile.account?.trim();
  if (!account) {
    throw new Error('Informe o Snowflake Account Identifier (ex.: xy12345.us-east-1).');
  }
  if (/^https?:\/\//i.test(account)) return account.replace(/\/+$/, '');
  return `https://${account}.snowflakecomputing.com`;
}

function resolveSnowflakeToken(secrets?: ExternalConnectorSecrets): string {
  const token = secrets?.bearerToken?.trim() || secrets?.password?.trim();
  if (!token) {
    throw new Error('Informe um Programmatic Access Token (PAT) ou JWT Bearer do Snowflake.');
  }
  return token;
}

export interface SnowflakeSnapshotData {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Record<string, unknown>>;
}

async function executeSnowflakeStatement(
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  sql: string,
  apiBaseUrlOverride?: string
): Promise<SnowflakeSnapshotData> {
  const guard = assertReadOnlySql(sql);
  if (!guard.ok) throw new Error(guard.reason);

  const baseUrl = resolveSnowflakeBaseUrl(profile, apiBaseUrlOverride);
  const token = resolveSnowflakeToken(secrets);

  const res = await fetch(`${baseUrl}/api/v2/statements`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Snowflake-Authorization-Token-Type': 'PROGRAMMATIC_ACCESS_TOKEN',
    },
    body: JSON.stringify({
      statement: guard.sanitizedSql,
      timeout: 30,
      database: profile.database?.trim() || undefined,
      schema: profile.schema?.trim() || undefined,
      warehouse: profile.warehouse?.trim() || undefined,
      role: profile.role?.trim() || undefined,
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(
      sanitizeConnectorErrorMessage(`Snowflake HTTP ${res.status}: ${txt.slice(0, 300)}`, secrets)
    );
  }

  const payload = (await res.json()) as {
    resultSetMetaData?: {
      rowType?: Array<{ name: string; type: string }>;
    };
    data?: Array<Array<string | null>>;
  };

  const rowType = payload.resultSetMetaData?.rowType ?? [];
  const columns = rowType.map((c) => ({ name: c.name, type: c.type }));
  const rows: Array<Record<string, unknown>> = [];

  for (const rawRow of payload.data ?? []) {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const val = rawRow[i];
      if (val === null || val === undefined) {
        obj[col.name] = null;
      } else if (/^(fixed|real|float|number|integer|bigint)$/i.test(col.type)) {
        const n = Number(val);
        obj[col.name] = Number.isNaN(n) ? val : n;
      } else if (/^boolean$/i.test(col.type)) {
        obj[col.name] = val === 'true' || val === '1';
      } else {
        obj[col.name] = val;
      }
    }
    rows.push(obj);
  }

  return { columns, rows };
}

export async function testSnowflakeConnection(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets,
  apiBaseUrlOverride?: string
): Promise<ConnectorTestResult> {
  const startedAt = performance.now();
  try {
    const res = await executeSnowflakeStatement(
      profile,
      secrets,
      'SELECT CURRENT_VERSION() AS version',
      apiBaseUrlOverride
    );
    const version = String(res.rows[0]?.version ?? res.rows[0]?.VERSION ?? 'Snowflake SQL API v2');
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
      message: `Conectado ao Snowflake (${profile.account ?? 'custom'}) em modo READ_ONLY.`,
      serverVersion: version,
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

export async function listSnowflakeTables(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets,
  apiBaseUrlOverride?: string
): Promise<RemoteTableItem[]> {
  const res = await executeSnowflakeStatement(
    profile,
    secrets,
    `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, ROW_COUNT
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA != 'INFORMATION_SCHEMA'
     ORDER BY TABLE_SCHEMA, TABLE_NAME
     LIMIT 250`,
    apiBaseUrlOverride
  );

  return res.rows.map((r) => {
    const schemaName = String(r.TABLE_SCHEMA ?? r.table_schema ?? 'PUBLIC');
    const tableName = String(r.TABLE_NAME ?? r.table_name ?? '');
    const tableType = String(r.TABLE_TYPE ?? r.table_type ?? 'BASE TABLE');
    const rowCount = r.ROW_COUNT ?? r.row_count;
    return {
      schemaName,
      tableName,
      qualifiedName: `"${schemaName}"."${tableName}"`,
      tableType,
      estimatedRows: rowCount !== null && rowCount !== undefined ? Number(rowCount) : undefined,
    };
  });
}

export async function querySnowflakeSnapshot(
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  sql: string,
  maxRows = 5000,
  apiBaseUrlOverride?: string
): Promise<SnowflakeSnapshotData> {
  const data = await executeSnowflakeStatement(profile, secrets, sql, apiBaseUrlOverride);
  return {
    columns: data.columns,
    rows: data.rows.slice(0, maxRows),
  };
}
