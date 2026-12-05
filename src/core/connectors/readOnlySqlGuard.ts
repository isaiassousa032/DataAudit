import type { ExternalConnectorSecrets } from '@/core/types';

function stripCommentsAndStrings(sql: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') i += 1;
        out += ' ';
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
        i += 1;
        out += ' ';
        continue;
      }
    }

    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += ' ';
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ' ';
      continue;
    }

    out += inSingle || inDouble ? ' ' : ch;
  }

  return out;
}

const FORBIDDEN_WRITE_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'MERGE',
  'CREATE',
  'REPLACE',
  'GRANT',
  'REVOKE',
  'EXEC',
  'EXECUTE',
  'CALL',
  'COPY',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'INSTALL',
  'LOAD',
  'PRAGMA',
  'SET',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
];

const ALLOWED_START_RE = /^\s*(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN|VALUES)\b/i;

export type ReadOnlyGuardResult =
  | { ok: true; sanitizedSql: string }
  | { ok: false; reason: string };

/**
 * Garante que qualquer consulta enviada a um conector externo seja estritamente READ-ONLY
 * (statement único iniciando em SELECT/WITH/SHOW/DESCRIBE/EXPLAIN e sem comandos de escrita).
 */
export function assertReadOnlySql(rawSql: string): ReadOnlyGuardResult {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    return { ok: false, reason: 'A consulta SQL está vazia.' };
  }

  const scrubbed = stripCommentsAndStrings(trimmed).trim();
  if (!scrubbed) {
    return { ok: false, reason: 'A consulta contém apenas comentários.' };
  }

  // Permite apenas um ponto-e-vírgula opcional no final (bloqueia multi-statement injection)
  const withoutTrailingSemi = scrubbed.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    return {
      ok: false,
      reason: 'Múltiplas instruções separadas por ";" são bloqueadas no modo READ-ONLY.',
    };
  }

  if (!ALLOWED_START_RE.test(withoutTrailingSemi)) {
    return {
      ok: false,
      reason:
        'Apenas consultas de leitura (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN) são permitidas em conectores externos.',
    };
  }

  for (const kw of FORBIDDEN_WRITE_KEYWORDS) {
    const re = new RegExp(`\\b${kw}\\b`, 'i');
    if (re.test(withoutTrailingSemi)) {
      return {
        ok: false,
        reason: `Comando "${kw}" bloqueado pela proteção estrita READ-ONLY.`,
      };
    }
  }

  const sanitizedSql = trimmed.replace(/;\s*$/, '');
  return { ok: true, sanitizedSql };
}

/**
 * Redige segredos de mensagens de erro antes de exibir na UI ou gravar em logs.
 */
export function sanitizeConnectorErrorMessage(
  rawMessage: string,
  secrets?: ExternalConnectorSecrets
): string {
  let msg = rawMessage;

  if (secrets) {
    const secretValues = [
      secrets.password,
      secrets.secretAccessKey,
      secrets.sessionToken,
      secrets.bearerToken,
      secrets.accessKeyId,
    ].filter((v): v is string => Boolean(v && v.length >= 3));

    for (const secret of secretValues) {
      msg = msg.split(secret).join('***');
    }
  }

  // Redige padrões comuns de connection string / Authorization headers
  msg = msg
    .replace(/(password|passwd|pwd|secret|token)\s*=\s*[^\s;'"]+/gi, '$1=***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/(-----BEGIN [A-Z ]+-----)[\s\S]*?(-----END [A-Z ]+-----)/g, '$1***$2');

  return msg;
}
