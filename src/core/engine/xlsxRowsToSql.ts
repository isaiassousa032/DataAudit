import { quoteSqlIdentifier, toSqlLiteral } from './valueSerializer';

export interface ParsedSheetTable {
  sheetName: string;
  columns: Array<{ name: string; duckdbType: string }>;
  rows: unknown[][];
}

/**
 * Normaliza valores de células do ExcelJS (fórmulas, richText, hyperlinks, erros).
 */
export function unwrapExcelCellValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw;
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    return raw;
  }

  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    // Fórmula com resultado pré-calculado pelo Excel
    if ('result' in obj) {
      return unwrapExcelCellValue(obj.result);
    }
    // RichText ({ richText: [{ text: '...' }, ...] })
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text ?? '') : ''))
        .join('');
    }
    // Hyperlink ({ text: '...', hyperlink: '...' })
    if ('text' in obj && typeof obj.text === 'string') {
      return obj.text;
    }
    // Erro de célula (#DIV/0!, #N/A, etc.)
    if ('error' in obj) {
      return String(obj.error);
    }
  }

  return String(raw);
}

/**
 * Deduplica e higieniza nomes de cabeçalhos vindos de planilhas Excel.
 */
export function normalizeSheetHeaders(rawHeaders: unknown[], columnCount: number): string[] {
  const seen = new Map<string, number>();
  const headers: string[] = [];

  for (let idx = 0; idx < columnCount; idx += 1) {
    const raw = unwrapExcelCellValue(rawHeaders[idx]);
    const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
    const base = trimmed.length > 0 ? trimmed : `col_${idx + 1}`;
    const key = base.toLowerCase();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    headers.push(count === 0 ? base : `${base}_${count + 1}`);
  }

  return headers;
}

/**
 * Infere o tipo DuckDB seguro para cada coluna da planilha.
 * Preserva strings numéricas com zeros à esquerda como VARCHAR!
 */
export function inferExcelColumnType(values: unknown[], allVarchar = false): string {
  if (allVarchar) return 'VARCHAR';

  let hasNonNull = false;
  let allBool = true;
  let allInt = true;
  let allNum = true;
  let allDate = true;

  for (const val of values) {
    if (val === null || val === undefined || val === '') continue;
    hasNonNull = true;

    if (typeof val === 'boolean') {
      allInt = false;
      allNum = false;
      allDate = false;
    } else if (typeof val === 'number') {
      allBool = false;
      allDate = false;
      if (!Number.isFinite(val)) {
        allInt = false;
        allNum = false;
      } else if (!Number.isInteger(val)) {
        allInt = false;
      }
    } else if (val instanceof Date && !Number.isNaN(val.getTime())) {
      allBool = false;
      allInt = false;
      allNum = false;
    } else {
      allBool = false;
      allInt = false;
      allNum = false;
      allDate = false;
      break;
    }
  }

  if (!hasNonNull) return 'VARCHAR';
  if (allBool) return 'BOOLEAN';
  if (allInt) return 'BIGINT';
  if (allNum) return 'DOUBLE';
  if (allDate) return 'TIMESTAMP';
  return 'VARCHAR';
}

export function buildParsedSheetTable(params: {
  sheetName: string;
  rawRows: unknown[][];
  headerRow?: number;
  allVarchar?: boolean;
}): ParsedSheetTable {
  const { sheetName, rawRows, headerRow = 1, allVarchar = false } = params;
  const headerIdx = Math.max(0, headerRow - 1);
  const headerRaw = rawRows[headerIdx] ?? [];
  const dataRowsRaw = rawRows.slice(headerIdx + 1);

  const maxCols = Math.max(
    headerRaw.length,
    ...dataRowsRaw.slice(0, 200).map((r) => r.length),
    1
  );

  const headers = normalizeSheetHeaders(headerRaw, maxCols);

  const normalizedRows: unknown[][] = [];
  for (const rawRow of dataRowsRaw) {
    const row = new Array<unknown>(maxCols);
    let anyValue = false;
    for (let c = 0; c < maxCols; c += 1) {
      const val = unwrapExcelCellValue(rawRow[c]);
      if (val !== null && val !== undefined && val !== '') {
        anyValue = true;
      }
      row[c] = val ?? null;
    }
    if (anyValue) {
      normalizedRows.push(row);
    }
  }

  const columns = headers.map((name, colIdx) => {
    const sampleValues = normalizedRows.slice(0, 5000).map((r) => r[colIdx]);
    const duckdbType = inferExcelColumnType(sampleValues, allVarchar);
    return { name, duckdbType };
  });

  // Se a coluna acabou sendo VARCHAR, converte valores para string ou null
  const typedRows = normalizedRows.map((row) =>
    row.map((cell, colIdx) => {
      if (cell === null || cell === undefined) return null;
      if (columns[colIdx].duckdbType === 'VARCHAR' && typeof cell !== 'string') {
        if (cell instanceof Date) {
          return Number.isNaN(cell.getTime()) ? null : cell.toISOString().replace('T', ' ').slice(0, 19);
        }
        return String(cell);
      }
      return cell;
    })
  );

  return {
    sheetName,
    columns,
    rows: typedRows,
  };
}

/**
 * Gera instruções DDL + INSERTs em lotes para carregar uma aba Excel no DuckDB
 * (funciona de modo 100% idêntico no Desktop Nativo e no Web Fallback Wasm).
 */
export function buildDuckdbInsertStatementsForSheet(
  tableAlias: string,
  parsed: ParsedSheetTable,
  batchSize = 400
): { createSql: string; insertBatches: string[] } {
  const safeTable = quoteSqlIdentifier(tableAlias);
  const colDefs = parsed.columns
    .map((c) => `${quoteSqlIdentifier(c.name)} ${c.duckdbType}`)
    .join(', ');

  const createSql = `CREATE OR REPLACE TABLE ${safeTable} (${colDefs});`;
  const insertBatches: string[] = [];

  for (let i = 0; i < parsed.rows.length; i += batchSize) {
    const slice = parsed.rows.slice(i, i + batchSize);
    const tuples = slice
      .map((row) => `(${row.map((val) => toSqlLiteral(val)).join(', ')})`)
      .join(',\n');
    insertBatches.push(`INSERT INTO ${safeTable} VALUES ${tuples};`);
  }

  return { createSql, insertBatches };
}
