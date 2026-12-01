import type { SupportedSourceFormat } from './types';

function decodeArrowSignedInt128(words: Uint32Array | Int32Array): bigint {
  const w0 = BigInt(words[0] >>> 0);
  const w1 = BigInt(words[1] >>> 0);
  const w2 = BigInt(words[2] >>> 0);
  const w3 = BigInt(words[3] >>> 0);
  let val = w0 + (w1 << 32n) + (w2 << 64n) + (w3 << 96n);
  if (((words[3] >>> 31) & 1) === 1) {
    val -= 1n << 128n;
  }
  return val;
}

function extractDecimalScale(typeHint?: string): number | null {
  if (!typeHint) return null;
  // Arrow JS oficial: "Decimal[7e+2]" ou "Decimal[38e0]"
  const arrowExp = typeHint.match(/decimal\[\s*\d+\s*e\s*\+?(-?\d+)\s*\]/i);
  if (arrowExp) return Number(arrowExp[1]);
  // Outras variantes: "Decimal[128](scale=2, precision=18)" ou "DECIMAL(7,2)"
  const namedScale = typeHint.match(/scale\s*=\s*(\d+)/i);
  if (namedScale) return Number(namedScale[1]);
  const positional = typeHint.match(/decimal(?:\[\d+\])?\s*\(\s*\d+\s*,\s*(\d+)\s*\)/i);
  if (positional) return Number(positional[1]);
  return null;
}

function formatScaledBigInt(raw: bigint, scale: number): number | string {
  if (scale <= 0) {
    const num = Number(raw);
    return Number.isSafeInteger(num) ? num : raw.toString();
  }
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const digits = abs.toString().padStart(scale + 1, '0');
  const intPart = digits.slice(0, digits.length - scale);
  const fracPart = digits.slice(digits.length - scale);
  const str = `${negative ? '-' : ''}${intPart}.${fracPart}`;
  const asNum = Number(str);
  return Number.isFinite(asNum) && Math.abs(asNum) < 1e15 ? asNum : str;
}

/**
 * Converte valores retornados pelo DuckDB (Arrow/Wasm ou Node-API) em tipos JS
 * seguros para renderização React, IPC e serialização JSON.
 */
export function normalizeDuckDBValue(value: unknown, typeHint?: string): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  // Apache Arrow JS representa DECIMAL e HUGEINT (ex.: SUM) como Uint32Array(4) / Int32Array(4)
  if (
    (value instanceof Uint32Array || value instanceof Int32Array) &&
    value.length === 4 &&
    typeHint &&
    /(decimal|hugeint|int128)/i.test(typeHint)
  ) {
    const raw128 = decodeArrowSignedInt128(value);
    const scale = extractDecimalScale(typeHint) ?? 0;
    return formatScaledBigInt(raw128, scale);
  }

  if (typeHint && (typeof value === 'number' || typeof value === 'bigint')) {
    const upperType = typeHint.toUpperCase();
    if (upperType.startsWith('TIMESTAMP')) {
      const ms = typeof value === 'bigint' ? Number(value) : value;
      const dt = new Date(ms);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toISOString().replace('T', ' ').slice(0, 19);
      }
    } else if (upperType === 'DATE' || upperType.startsWith('DATE32')) {
      const ms = typeof value === 'bigint' ? Number(value) : value;
      const dt = new Date(ms);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toISOString().slice(0, 10);
      }
    }
  }

  if (typeHint && typeof value === 'string') {
    const upperType = typeHint.toUpperCase();
    if (
      (upperType === 'BIGINT' ||
        upperType === 'UBIGINT' ||
        upperType === 'HUGEINT' ||
        upperType === 'UHUGEINT') &&
      /^-?\d+$/.test(value)
    ) {
      const asNum = Number(value);
      if (Number.isSafeInteger(asNum)) {
        return asNum;
      }
      return value;
    }
  }

  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().replace('T', ' ').slice(0, 19);
  }

  if (value instanceof Uint8Array) {
    return Array.from(value, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  if (ArrayBuffer.isView(value)) {
    const arr = Array.from(value as unknown as ArrayLike<number | bigint>);
    return arr.map((item) => normalizeDuckDBValue(item));
  }

  if (Array.isArray(value)) {
    return value.map((item) => normalizeDuckDBValue(item));
  }

  if (typeof value === 'object') {
    const record = value as { toJSON?: () => unknown; toString?: () => string };
    if (typeof record.toJSON === 'function') {
      const jsonVal = record.toJSON();
      if (jsonVal !== value) {
        return normalizeDuckDBValue(jsonVal);
      }
    }
    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      plain[k] = normalizeDuckDBValue(v);
    }
    return plain;
  }

  return String(value);
}

export function quoteSqlIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function quoteQualifiedName(parts: string[]): string {
  return parts.filter(Boolean).map(quoteSqlIdentifier).join('.');
}

export function escapeSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function toSqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return 'NULL';
    return escapeSqlString(value.toISOString().replace('T', ' ').slice(0, 19));
  }
  if (typeof value === 'object') {
    return escapeSqlString(JSON.stringify(value));
  }
  return escapeSqlString(String(value));
}

/**
 * Converte nomes de arquivos/planilhas reais em identificadores SQL limpos em snake_case.
 */
export function sanitizeTableAlias(rawName: string, fallback = 'dataset'): string {
  const withoutPath = rawName.split(/[\\/]/).pop() ?? rawName;
  const withoutExt = withoutPath.replace(/\.(parquet|csv|tsv|txt|json|jsonl|ndjson|xlsx|duckdb|db)$/i, '');
  const normalized = withoutExt
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  if (!normalized) return fallback;
  const startsWithDigit = /^[0-9]/.test(normalized);
  const candidate = startsWithDigit ? `t_${normalized}` : normalized;
  return candidate.slice(0, 60);
}

export function detectFormatFromPath(pathOrName: string): SupportedSourceFormat | null {
  const clean = pathOrName.trim().toLowerCase();
  if (clean.endsWith('.parquet') || clean.endsWith('.pq')) return 'parquet';
  if (clean.endsWith('.csv') || clean.endsWith('.tsv') || clean.endsWith('.txt')) return 'csv';
  if (clean.endsWith('.json') || clean.endsWith('.jsonl') || clean.endsWith('.ndjson')) return 'json';
  if (clean.endsWith('.xlsx')) return 'xlsx';
  if (clean.endsWith('.duckdb') || clean.endsWith('.db')) return 'duckdb';
  return null;
}

export function formatCellDisplay(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function formatByteSize(bytes?: number): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
