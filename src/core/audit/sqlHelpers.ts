import { quoteQualifiedName, quoteSqlIdentifier } from '@/core/engine/valueSerializer';

export const DEFAULT_LARGE_TABLE_THRESHOLD = 500_000;
export const DEFAULT_AUDIT_SAMPLE_ROWS = 100_000;

/**
 * Formata referência SQL segura tanto para tabelas simples ("dirty_orders")
 * quanto para tabelas anexadas ("warehouse"."fct_sales" ou "wh"."main"."fct_sales").
 */
export function formatTableTarget(tableName: string): string {
  const trimmed = tableName.trim();
  if (trimmed.includes('.')) {
    return quoteQualifiedName(trimmed.split('.').map((p) => p.replace(/^"|"$/g, '')));
  }
  return quoteSqlIdentifier(trimmed.replace(/^"|"$/g, ''));
}

/**
 * Retorna a cláusula FROM (ou subselect amostrado) para proteger scans caros
 * em tabelas acima do limite configurado.
 */
export function buildAuditableSourceSql(
  tableName: string,
  totalRows: number,
  options?: { forceFullScan?: boolean; sampleSize?: number; threshold?: number }
): { fromSql: string; isSampled: boolean; sampleSize?: number } {
  const safeTable = formatTableTarget(tableName);
  const threshold = options?.threshold ?? DEFAULT_LARGE_TABLE_THRESHOLD;
  const sampleSize = options?.sampleSize ?? DEFAULT_AUDIT_SAMPLE_ROWS;

  if (!options?.forceFullScan && totalRows > threshold) {
    return {
      fromSql: `(SELECT * FROM ${safeTable} USING SAMPLE ${sampleSize} ROWS)`,
      isSampled: true,
      sampleSize,
    };
  }

  return {
    fromSql: safeTable,
    isSampled: false,
  };
}
