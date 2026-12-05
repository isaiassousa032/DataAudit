import crypto from 'node:crypto';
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

interface BigQueryServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function resolveBigQueryAccessToken(
  secrets?: ExternalConnectorSecrets,
  tokenEndpointOverride?: string
): Promise<string> {
  if (secrets?.bearerToken?.trim()) {
    return secrets.bearerToken.trim();
  }

  if (!secrets?.serviceAccountJson?.trim()) {
    throw new Error(
      'Informe um Service Account JSON ou OAuth Bearer Token para conectar ao BigQuery.'
    );
  }

  const sa = JSON.parse(secrets.serviceAccountJson) as Partial<BigQueryServiceAccount>;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Service Account JSON inválido: faltam client_email ou private_key.');
  }

  const tokenUri = tokenEndpointOverride ?? sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/bigquery.readonly',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Falha ao autenticar Service Account BigQuery (HTTP ${res.status}): ${body}`);
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error('Resposta OAuth2 do Google não retornou access_token.');
  }
  return data.access_token;
}

export interface BigQuerySnapshotData {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Record<string, unknown>>;
}

export async function testBigQueryConnection(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets,
  apiBaseUrl = 'https://bigquery.googleapis.com'
): Promise<ConnectorTestResult> {
  const startedAt = performance.now();
  try {
    const projectId = profile.projectId?.trim();
    if (!projectId) {
      throw new Error('Informe o GCP Project ID para conectar ao BigQuery.');
    }
    const token = await resolveBigQueryAccessToken(secrets);
    const url = `${apiBaseUrl.replace(/\/+$/, '')}/bigquery/v2/projects/${encodeURIComponent(projectId)}/datasets?maxResults=1`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 240)}`);
    }
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
      message: `Conectado ao projeto BigQuery "${projectId}" (READ_ONLY).`,
      serverVersion: 'BigQuery REST API v2',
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

export async function listBigQueryTables(
  profile: ExternalConnectorProfile,
  secrets?: ExternalConnectorSecrets,
  apiBaseUrl = 'https://bigquery.googleapis.com'
): Promise<RemoteTableItem[]> {
  const projectId = profile.projectId?.trim();
  if (!projectId) throw new Error('Informe o GCP Project ID.');
  const base = apiBaseUrl.replace(/\/+$/, '');
  const token = await resolveBigQueryAccessToken(secrets);

  const datasetIds: string[] = [];
  if (profile.dataset?.trim()) {
    datasetIds.push(profile.dataset.trim());
  } else {
    const dsRes = await fetch(
      `${base}/bigquery/v2/projects/${encodeURIComponent(projectId)}/datasets?maxResults=25`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!dsRes.ok) {
      throw new Error(
        sanitizeConnectorErrorMessage(`BigQuery datasets HTTP ${dsRes.status}`, secrets)
      );
    }
    const dsData = (await dsRes.json()) as {
      datasets?: Array<{ datasetReference?: { datasetId?: string } }>;
    };
    for (const ds of dsData.datasets ?? []) {
      if (ds.datasetReference?.datasetId) datasetIds.push(ds.datasetReference.datasetId);
    }
  }

  const items: RemoteTableItem[] = [];
  for (const dsId of datasetIds) {
    const tblRes = await fetch(
      `${base}/bigquery/v2/projects/${encodeURIComponent(projectId)}/datasets/${encodeURIComponent(dsId)}/tables?maxResults=100`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!tblRes.ok) continue;
    const tblData = (await tblRes.json()) as {
      tables?: Array<{
        tableReference?: { tableId?: string };
        type?: string;
      }>;
    };
    for (const t of tblData.tables ?? []) {
      const tableName = t.tableReference?.tableId;
      if (!tableName) continue;
      items.push({
        schemaName: dsId,
        tableName,
        qualifiedName: `\`${projectId}.${dsId}.${tableName}\``,
        tableType: t.type ?? 'TABLE',
      });
    }
  }
  return items;
}

export async function queryBigQuerySnapshot(
  profile: ExternalConnectorProfile,
  secrets: ExternalConnectorSecrets | undefined,
  sql: string,
  maxRows = 5000,
  apiBaseUrl = 'https://bigquery.googleapis.com'
): Promise<BigQuerySnapshotData> {
  const guard = assertReadOnlySql(sql);
  if (!guard.ok) {
    throw new Error(guard.reason);
  }
  const projectId = profile.projectId?.trim();
  if (!projectId) throw new Error('Informe o GCP Project ID.');

  const token = await resolveBigQueryAccessToken(secrets);
  const base = apiBaseUrl.replace(/\/+$/, '');
  const maxBytesBilled =
    profile.maximumBytesBilledMb && profile.maximumBytesBilledMb > 0
      ? String(Math.floor(profile.maximumBytesBilledMb * 1024 * 1024))
      : undefined;

  const res = await fetch(
    `${base}/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: guard.sanitizedSql,
        useLegacySql: false,
        maxResults: maxRows,
        timeoutMs: 25000,
        location: profile.location?.trim() || undefined,
        maximumBytesBilled: maxBytesBilled,
      }),
    }
  );

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(
      sanitizeConnectorErrorMessage(`BigQuery query HTTP ${res.status}: ${txt.slice(0, 300)}`, secrets)
    );
  }

  const data = (await res.json()) as {
    schema?: { fields?: Array<{ name: string; type: string }> };
    rows?: Array<{ f?: Array<{ v?: unknown }> }>;
  };

  const fields = data.schema?.fields ?? [];
  const columns = fields.map((f) => ({ name: f.name, type: f.type }));
  const rows: Array<Record<string, unknown>> = [];

  for (const r of data.rows ?? []) {
    const obj: Record<string, unknown> = {};
    const cells = r.f ?? [];
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const raw = cells[i]?.v ?? null;
      if (raw === null) {
        obj[col.name] = null;
      } else if (/^(INT64|INTEGER|FLOAT64|FLOAT|NUMERIC|BIGNUMERIC)$/i.test(col.type)) {
        const n = Number(raw);
        obj[col.name] = Number.isNaN(n) ? raw : n;
      } else if (/^(BOOL|BOOLEAN)$/i.test(col.type)) {
        obj[col.name] = raw === true || raw === 'true';
      } else {
        obj[col.name] = raw;
      }
    }
    rows.push(obj);
  }

  return { columns, rows };
}
