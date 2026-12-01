import { describe, expect, it } from 'vitest';
import {
  detectFormatFromPath,
  formatByteSize,
  normalizeDuckDBValue,
  quoteQualifiedName,
  quoteSqlIdentifier,
  sanitizeTableAlias,
} from '../valueSerializer';

describe('valueSerializer', () => {
  it('sanitiza nomes de arquivos reais com acentos, espaços e dígitos iniciais', () => {
    expect(sanitizeTableAlias('C:\\dados\\Vendas 2026 (Final) - São Paulo.parquet')).toBe(
      'vendas_2026_final_sao_paulo'
    );
    expect(sanitizeTableAlias('2026_relatorio.csv')).toBe('t_2026_relatorio');
    expect(sanitizeTableAlias('   ')).toBe('dataset');
  });

  it('detecta corretamente os 5 formatos suportados', () => {
    expect(detectFormatFromPath('vendas.parquet')).toBe('parquet');
    expect(detectFormatFromPath('clientes.CSV')).toBe('csv');
    expect(detectFormatFromPath('logs.jsonl')).toBe('json');
    expect(detectFormatFromPath('planilha.xlsx')).toBe('xlsx');
    expect(detectFormatFromPath('analytics.duckdb')).toBe('duckdb');
    expect(detectFormatFromPath('doc.pdf')).toBeNull();
  });

  it('normaliza BigInt, Date, Timestamp, Uint8Array e Arrow Decimal/HugeInt 128-bit com segurança', () => {
    expect(normalizeDuckDBValue(42n)).toBe(42);
    expect(normalizeDuckDBValue(9007199254740993123n)).toBe('9007199254740993123');
    expect(normalizeDuckDBValue('6', 'BIGINT')).toBe(6);
    expect(normalizeDuckDBValue(1735689600000, 'TIMESTAMP')).toBe('2025-01-01 00:00:00');
    expect(normalizeDuckDBValue(1735689600000, 'DATE')).toBe('2025-01-01');
    expect(normalizeDuckDBValue(new Uint8Array([0x0a, 0xff]))).toBe('0aff');
    // Arrow JS Decimal(7,2) = 180.00 -> Uint32Array([18000, 0, 0, 0]) com toString() "Decimal[7e+2]"
    expect(normalizeDuckDBValue(new Uint32Array([18000, 0, 0, 0]), 'Decimal[7e+2]')).toBe(180);
    expect(normalizeDuckDBValue(new Uint32Array([18000, 0, 0, 0]), 'DECIMAL(7,2)')).toBe(180);
    // Arrow JS negativo (-45.00 = -4500 em two's complement 128-bit)
    const neg4500 = new Uint32Array([0xffffee6c, 0xffffffff, 0xffffffff, 0xffffffff]);
    expect(normalizeDuckDBValue(neg4500, 'Decimal[7e+2]')).toBe(-45);
    // Arrow JS SUM -> Decimal(38, 0) = "Decimal[38e0]"
    expect(normalizeDuckDBValue(new Uint32Array([6, 0, 0, 0]), 'Decimal[38e0]')).toBe(6);
  });

  it('escapa identificadores SQL simples e qualificados', () => {
    expect(quoteSqlIdentifier('order"id')).toBe('"order""id"');
    expect(quoteQualifiedName(['wh', 'main', 'fct_sales'])).toBe('"wh"."main"."fct_sales"');
    expect(formatByteSize(1536)).toBe('1.5 KB');
  });
});
