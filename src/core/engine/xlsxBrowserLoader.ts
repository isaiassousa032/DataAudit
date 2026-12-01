import { buildParsedSheetTable, type ParsedSheetTable } from './xlsxRowsToSql';

interface ExcelWorksheetLike {
  name: string;
  eachRow(
    opts: { includeEmpty: boolean },
    callback: (row: { values: unknown[] | Record<string, unknown> }) => void
  ): void;
}

interface ExcelWorkbookLike {
  worksheets: ExcelWorksheetLike[];
  getWorksheet(name?: string): ExcelWorksheetLike | undefined;
  xlsx: {
    load(data: ArrayBuffer): Promise<unknown>;
  };
}

interface ExcelJsConstructorHost {
  Workbook: new () => ExcelWorkbookLike;
}

async function createBrowserWorkbook(): Promise<ExcelWorkbookLike> {
  // Carregamento lazy do bundle browser pré-empacotado do ExcelJS (100% offline, sem polyfills Node)
  // @ts-expect-error Bundle UMD browser de exceljs sem declaração d.ts dedicada
  const mod = (await import('exceljs/dist/exceljs.min.js')) as Record<string, unknown>;
  const globalExcel = (globalThis as unknown as { ExcelJS?: ExcelJsConstructorHost }).ExcelJS;
  const host =
    (mod.default as ExcelJsConstructorHost | undefined) ??
    (mod as unknown as ExcelJsConstructorHost | undefined) ??
    globalExcel;

  const WorkbookCtor = host?.Workbook ?? globalExcel?.Workbook;
  if (!WorkbookCtor) {
    throw new Error('Não foi possível inicializar o leitor ExcelJS no navegador.');
  }
  return new WorkbookCtor();
}

export async function listXlsxSheetsInBrowser(buffer: ArrayBuffer): Promise<string[]> {
  const wb = await createBrowserWorkbook();
  await wb.xlsx.load(buffer);
  return wb.worksheets.map((ws) => ws.name);
}

export async function parseXlsxSheetInBrowser(params: {
  buffer: ArrayBuffer;
  sheetName?: string;
  headerRow?: number;
  allVarchar?: boolean;
}): Promise<ParsedSheetTable> {
  const wb = await createBrowserWorkbook();
  await wb.xlsx.load(params.buffer);

  const worksheet = params.sheetName
    ? wb.getWorksheet(params.sheetName)
    : wb.worksheets[0];

  if (!worksheet) {
    throw new Error(`Aba "${params.sheetName ?? '(primeira)'}" não encontrada na planilha.`);
  }

  const rawRows: unknown[][] = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
    rawRows.push(vals);
  });

  return buildParsedSheetTable({
    sheetName: worksheet.name,
    rawRows,
    headerRow: params.headerRow ?? 1,
    allVarchar: params.allVarchar ?? false,
  });
}
