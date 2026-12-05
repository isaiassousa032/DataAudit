import {
  escapeSqlString,
  getDesktopBridge,
  type DataEngine,
  type QueryExecutionResult,
} from '@/core/engine';
import { saveExportedBinaryFile, saveExportedTextFile } from './fileExport';

export type SqlExportFormat = 'csv' | 'parquet' | 'xlsx';

export interface CsvSerializeOptions {
  delimiter?: string;
  includeBom?: boolean;
}

function escapeCsvCell(val: unknown, delimiter: string): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serializa um QueryExecutionResult para CSV compatível com RFC 4180 (preservando zeros à esquerda e UTF-8).
 */
export function serializeQueryResultToCsv(
  result: QueryExecutionResult,
  options: CsvSerializeOptions = {}
): string {
  const delimiter = options.delimiter ?? ',';
  const includeBom = options.includeBom ?? true;
  const headers = result.columns.map((c) => c.name);
  const lines: string[] = [];

  lines.push(headers.map((h) => escapeCsvCell(h, delimiter)).join(delimiter));
  for (const row of result.rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h], delimiter)).join(delimiter));
  }

  const body = lines.join('\r\n');
  return includeBom ? `\uFEFF${body}` : body;
}

interface ExcelWriteWorksheetLike {
  columns: Array<{ header: string; key: string; width: number }>;
  autoFilter?: unknown;
  views?: unknown[];
  getRow(index: number): { font?: Record<string, unknown> };
  addRow(values: Record<string, unknown>): void;
}

interface ExcelWriteWorkbookLike {
  creator?: string;
  created?: Date;
  addWorksheet(name: string): ExcelWriteWorksheetLike;
  xlsx: {
    writeBuffer(): Promise<ArrayBuffer | Uint8Array>;
  };
}

async function createUniversalWorkbook(): Promise<ExcelWriteWorkbookLike> {
  if (typeof window === 'undefined') {
    const mod = await import('exceljs');
    const Ctor =
      (mod.default as unknown as { Workbook?: new () => ExcelWriteWorkbookLike } | undefined)
        ?.Workbook ?? (mod as unknown as { Workbook: new () => ExcelWriteWorkbookLike }).Workbook;
    return new Ctor();
  }

  // @ts-expect-error Bundle UMD browser de exceljs sem declaração .d.ts dedicada
  const mod = (await import('exceljs/dist/exceljs.min.js')) as Record<string, unknown>;
  const globalExcel = (
    globalThis as unknown as { ExcelJS?: { Workbook: new () => ExcelWriteWorkbookLike } }
  ).ExcelJS;
  const host =
    (mod.default as { Workbook?: new () => ExcelWriteWorkbookLike } | undefined) ??
    (mod as unknown as { Workbook?: new () => ExcelWriteWorkbookLike } | undefined) ??
    globalExcel;
  const Ctor = host?.Workbook ?? globalExcel?.Workbook;
  if (!Ctor) {
    throw new Error('Não foi possível inicializar o ExcelJS para exportação .xlsx.');
  }
  return new Ctor();
}

/**
 * Gera um workbook .xlsx 100% offline via ExcelJS com cabeçalho formatado, auto-filtro e larguras ajustadas.
 */
export async function serializeQueryResultToXlsxBuffer(
  result: QueryExecutionResult,
  sheetName = 'Resultado'
): Promise<Uint8Array> {
  const wb = await createUniversalWorkbook();
  wb.creator = 'DataAudit';
  wb.created = new Date();

  const safeSheetName = sheetName.replace(/[\\/*?:[\]]/g, '_').slice(0, 31) || 'Resultado';
  const ws = wb.addWorksheet(safeSheetName);

  const sampleForWidth = result.rows.slice(0, 200);
  ws.columns = result.columns.map((col) => {
    let maxLen = col.name.length;
    for (const row of sampleForWidth) {
      const v = row[col.name];
      if (v !== null && v !== undefined) {
        const len = String(v).length;
        if (len > maxLen) maxLen = len;
      }
    }
    return {
      header: col.name,
      key: col.name,
      width: Math.min(48, Math.max(12, maxLen + 3)),
    };
  });

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true };
  if (result.columns.length > 0) {
    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: result.columns.length },
    };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }

  for (const row of result.rows) {
    const cleanRow: Record<string, unknown> = {};
    for (const col of result.columns) {
      const val = row[col.name];
      if (val === undefined || val === null) {
        cleanRow[col.name] = null;
      } else if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'string') {
        cleanRow[col.name] = val;
      } else {
        cleanRow[col.name] = JSON.stringify(val);
      }
    }
    ws.addRow(cleanRow);
  }

  const rawBuf = await wb.xlsx.writeBuffer();
  return rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
}

/**
 * Verifica se a consulta pode ser encapsulada com segurança em `COPY (<sql>) TO ...` no DuckDB.
 */
export function isCopyableSelectQuery(sql: string): boolean {
  const stripped = sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim()
    .replace(/;+\s*$/, '');
  if (!stripped) return false;
  // Rejeita múltiplas instruções separadas por `;`
  if (stripped.includes(';')) return false;
  return /^(select|with|from|values|table|summarize|describe|show)\b/i.test(stripped);
}

export interface ExportSqlQueryResultParams {
  engine: DataEngine;
  sql: string;
  result: QueryExecutionResult;
  format: SqlExportFormat;
  baseName?: string;
}

export interface ExportSqlQueryResultOutcome {
  saved: boolean;
  filePath?: string;
  rowCount: number;
  usedNativeCopy: boolean;
}

/**
 * Exporta o resultado de uma consulta do SQL Workbench para `.csv`, `.parquet` ou `.xlsx`:
 * - No Desktop, `.parquet` e `.csv` (para queries SELECT/WITH/SUMMARIZE) usam `COPY (...) TO`
 *   nativo do DuckDB direto no SSD sem truncar no limite de preview!
 * - No Web Fallback, `.parquet` usa `WasmDataEngine.exportQueryToParquetBuffer()`, `.csv` usa
 *   serializador RFC 4180 e `.xlsx` usa ExcelJS 100% offline.
 */
export async function exportSqlQueryResult(
  params: ExportSqlQueryResultParams
): Promise<ExportSqlQueryResultOutcome> {
  const { engine, sql, result, format } = params;
  const safeBase = (params.baseName ?? 'dataaudit_resultado')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 60);
  const cleanSql = sql.trim().replace(/;+\s*$/, '');
  const canUseCopy = isCopyableSelectQuery(cleanSql);
  const bridge = getDesktopBridge();

  if (format === 'parquet') {
    if (bridge?.pickSavePath) {
      if (!canUseCopy) {
        throw new Error(
          'Exportação para Parquet requer uma consulta única de leitura (SELECT, WITH, SUMMARIZE ou VALUES).'
        );
      }
      const destPath = await bridge.pickSavePath({
        defaultPath: `${safeBase}.parquet`,
        filters: [{ name: 'Apache Parquet', extensions: ['parquet'] }],
      });
      if (!destPath) {
        return { saved: false, rowCount: 0, usedNativeCopy: false };
      }
      const escaped = escapeSqlString(destPath);
      await engine.executeQuery(
        `COPY (${cleanSql}) TO '${escaped}' (FORMAT PARQUET, COMPRESSION ZSTD);`,
        { maxRows: 1, timeoutMs: 120000 }
      );
      return {
        saved: true,
        filePath: destPath,
        rowCount: result.totalRowsInResult,
        usedNativeCopy: true,
      };
    }

    if (engine.exportQueryToParquetBuffer && canUseCopy) {
      const parquetBytes = await engine.exportQueryToParquetBuffer(cleanSql);
      const outcome = await saveExportedBinaryFile({
        defaultFileName: `${safeBase}.parquet`,
        data: parquetBytes,
        mimeType: 'application/vnd.apache.parquet',
        filters: [{ name: 'Apache Parquet', extensions: ['parquet'] }],
      });
      return {
        saved: outcome.saved,
        filePath: outcome.filePath,
        rowCount: result.totalRowsInResult,
        usedNativeCopy: true,
      };
    }

    throw new Error('Exportação Parquet não suportada neste runtime para esta consulta.');
  }

  if (format === 'csv') {
    if (bridge?.pickSavePath && canUseCopy) {
      const destPath = await bridge.pickSavePath({
        defaultPath: `${safeBase}.csv`,
        filters: [{ name: 'CSV (UTF-8)', extensions: ['csv'] }],
      });
      if (!destPath) {
        return { saved: false, rowCount: 0, usedNativeCopy: false };
      }
      const escaped = escapeSqlString(destPath);
      await engine.executeQuery(`COPY (${cleanSql}) TO '${escaped}' (HEADER, DELIMITER ',');`, {
        maxRows: 1,
        timeoutMs: 120000,
      });
      return {
        saved: true,
        filePath: destPath,
        rowCount: result.totalRowsInResult,
        usedNativeCopy: true,
      };
    }

    let exportData = result;
    if (result.truncated && canUseCopy && result.totalRowsInResult <= 200_000) {
      exportData = await engine.executeQuery(cleanSql, {
        maxRows: 200_000,
        timeoutMs: 60000,
      });
    }
    const csvText = serializeQueryResultToCsv(exportData, { includeBom: true });
    const outcome = await saveExportedTextFile({
      defaultFileName: `${safeBase}.csv`,
      content: csvText,
      mimeType: 'text/csv',
      filters: [{ name: 'CSV (UTF-8)', extensions: ['csv'] }],
    });
    return {
      saved: outcome.saved,
      filePath: outcome.filePath,
      rowCount: exportData.rows.length,
      usedNativeCopy: false,
    };
  }

  // XLSX (100% offline via ExcelJS — busca até 50.000 linhas se o preview estava truncado)
  let exportData = result;
  if (result.truncated && canUseCopy && result.totalRowsInResult <= 50_000) {
    exportData = await engine.executeQuery(cleanSql, {
      maxRows: 50_000,
      timeoutMs: 60000,
    });
  }
  const xlsxBytes = await serializeQueryResultToXlsxBuffer(exportData, safeBase);
  const outcome = await saveExportedBinaryFile({
    defaultFileName: `${safeBase}.xlsx`,
    data: xlsxBytes,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filters: [{ name: 'Planilha Excel (.xlsx)', extensions: ['xlsx'] }],
  });
  return {
    saved: outcome.saved,
    filePath: outcome.filePath,
    rowCount: exportData.rows.length,
    usedNativeCopy: false,
  };
}
