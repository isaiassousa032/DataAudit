import { describe, expect, it } from 'vitest';
import {
  buildDuckdbInsertStatementsForSheet,
  buildParsedSheetTable,
  inferExcelColumnType,
  unwrapExcelCellValue,
} from '../xlsxRowsToSql';

describe('xlsxRowsToSql', () => {
  it('desembrulha fórmulas, richText e hyperlinks do ExcelJS', () => {
    expect(unwrapExcelCellValue({ formula: 'A1+B1', result: 42 })).toBe(42);
    expect(unwrapExcelCellValue({ richText: [{ text: 'São ' }, { text: 'Paulo' }] })).toBe(
      'São Paulo'
    );
    expect(unwrapExcelCellValue({ text: 'link', hyperlink: 'https://example.com' })).toBe('link');
  });

  it('preserva strings com zeros à esquerda como VARCHAR e infere tipos numéricos/booleanos', () => {
    expect(inferExcelColumnType(['000451', '000892'])).toBe('VARCHAR');
    expect(inferExcelColumnType([1, 2, 3])).toBe('BIGINT');
    expect(inferExcelColumnType([1.5, 2.0])).toBe('DOUBLE');
    expect(inferExcelColumnType([true, false])).toBe('BOOLEAN');
    expect(inferExcelColumnType([1, 2, 3], true)).toBe('VARCHAR');
  });

  it('gera DDL e INSERTs válidos com cabeçalhos deduplicados', () => {
    const parsed = buildParsedSheetTable({
      sheetName: 'Lancamentos',
      rawRows: [
        ['id', 'id', 'codigo', 'valor'],
        [1, 10, '00123', 99.5],
        [2, 20, '00456', null],
      ],
    });

    expect(parsed.columns.map((c) => `${c.name}:${c.duckdbType}`)).toEqual([
      'id:BIGINT',
      'id_2:BIGINT',
      'codigo:VARCHAR',
      'valor:DOUBLE',
    ]);

    const { createSql, insertBatches } = buildDuckdbInsertStatementsForSheet('lancamentos', parsed);
    expect(createSql).toContain('CREATE OR REPLACE TABLE "lancamentos"');
    expect(insertBatches).toHaveLength(1);
    expect(insertBatches[0]).toContain("'00123'");
  });
});
