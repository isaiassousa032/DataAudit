import type { DataEngine } from '@/core/engine/types';
import type {
  ColumnSchemaDriftItem,
  SchemaDriftKind,
  SchemaDriftReport,
} from '@/core/types';
import { formatTableTarget } from './sqlHelpers';

interface ParsedDuckType {
  raw: string;
  canonical: string;
  family: 'int' | 'uint' | 'float' | 'decimal' | 'string' | 'bool' | 'date' | 'timestamp' | 'other';
  rank: number;
  precision?: number;
  scale?: number;
}

function parseDuckType(rawType: string): ParsedDuckType {
  const upper = rawType.trim().toUpperCase();

  const decMatch = upper.match(/^(?:DECIMAL|NUMERIC)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (decMatch) {
    const precision = Number(decMatch[1]);
    const scale = Number(decMatch[2]);
    return {
      raw: rawType,
      canonical: `DECIMAL(${precision},${scale})`,
      family: 'decimal',
      rank: precision,
      precision,
      scale,
    };
  }

  if (/^(TINYINT|INT1)$/.test(upper)) {
    return { raw: rawType, canonical: 'TINYINT', family: 'int', rank: 1 };
  }
  if (/^(SMALLINT|INT2|SHORT)$/.test(upper)) {
    return { raw: rawType, canonical: 'SMALLINT', family: 'int', rank: 2 };
  }
  if (/^(INTEGER|INT4|INT|SIGNED)$/.test(upper)) {
    return { raw: rawType, canonical: 'INTEGER', family: 'int', rank: 3 };
  }
  if (/^(BIGINT|INT8|LONG)$/.test(upper)) {
    return { raw: rawType, canonical: 'BIGINT', family: 'int', rank: 4 };
  }
  if (/^HUGEINT$/.test(upper)) {
    return { raw: rawType, canonical: 'HUGEINT', family: 'int', rank: 5 };
  }
  if (/^UTINYINT$/.test(upper)) {
    return { raw: rawType, canonical: 'UTINYINT', family: 'uint', rank: 1 };
  }
  if (/^USMALLINT$/.test(upper)) {
    return { raw: rawType, canonical: 'USMALLINT', family: 'uint', rank: 2 };
  }
  if (/^UINTEGER$/.test(upper)) {
    return { raw: rawType, canonical: 'UINTEGER', family: 'uint', rank: 3 };
  }
  if (/^UBIGINT$/.test(upper)) {
    return { raw: rawType, canonical: 'UBIGINT', family: 'uint', rank: 4 };
  }
  if (/^(FLOAT|FLOAT4|REAL)$/.test(upper)) {
    return { raw: rawType, canonical: 'FLOAT', family: 'float', rank: 1 };
  }
  if (/^(DOUBLE|FLOAT8)$/.test(upper)) {
    return { raw: rawType, canonical: 'DOUBLE', family: 'float', rank: 2 };
  }
  if (/^(VARCHAR|TEXT|STRING|CHAR|BPCHAR)/.test(upper)) {
    return { raw: rawType, canonical: 'VARCHAR', family: 'string', rank: 1 };
  }
  if (/^(BOOLEAN|BOOL)$/.test(upper)) {
    return { raw: rawType, canonical: 'BOOLEAN', family: 'bool', rank: 1 };
  }
  if (/^DATE$/.test(upper)) {
    return { raw: rawType, canonical: 'DATE', family: 'date', rank: 1 };
  }
  if (/^TIMESTAMP/.test(upper)) {
    const isTz = upper.includes('TZ') || upper.includes('WITH TIME ZONE');
    return {
      raw: rawType,
      canonical: isTz ? 'TIMESTAMPTZ' : 'TIMESTAMP',
      family: 'timestamp',
      rank: isTz ? 2 : 1,
    };
  }

  return { raw: rawType, canonical: upper, family: 'other', rank: 0 };
}

export function isNumericDuckType(rawType: string): boolean {
  const f = parseDuckType(rawType).family;
  return f === 'int' || f === 'uint' || f === 'float' || f === 'decimal';
}

export function classifySchemaTypeChange(
  srcRaw: string,
  dstRaw: string
): {
  kind: Exclude<SchemaDriftKind, 'added' | 'removed'>;
  isBreaking: boolean;
  detail: string;
} {
  const src = parseDuckType(srcRaw);
  const dst = parseDuckType(dstRaw);

  if (src.canonical === dst.canonical) {
    return { kind: 'unchanged', isBreaking: false, detail: 'Tipo preservado.' };
  }

  // Mesma família inteira ou float
  if (
    (src.family === 'int' && dst.family === 'int') ||
    (src.family === 'uint' && dst.family === 'uint') ||
    (src.family === 'float' && dst.family === 'float')
  ) {
    if (dst.rank > src.rank) {
      return {
        kind: 'type_widened',
        isBreaking: false,
        detail: `Ampliação segura de precisão (${src.canonical} → ${dst.canonical}).`,
      };
    }
    return {
      kind: 'type_narrowed',
      isBreaking: true,
      detail: `Redução de precisão com risco de overflow/truncamento (${src.canonical} → ${dst.canonical}).`,
    };
  }

  // Decimal -> Decimal
  if (src.family === 'decimal' && dst.family === 'decimal') {
    const srcIntDigits = (src.precision ?? 0) - (src.scale ?? 0);
    const dstIntDigits = (dst.precision ?? 0) - (dst.scale ?? 0);
    if (dstIntDigits >= srcIntDigits && (dst.scale ?? 0) >= (src.scale ?? 0)) {
      return {
        kind: 'type_widened',
        isBreaking: false,
        detail: `Ampliação segura de escala/precisão (${src.canonical} → ${dst.canonical}).`,
      };
    }
    return {
      kind: 'type_narrowed',
      isBreaking: true,
      detail: `Redução de dígitos/casas decimais (${src.canonical} → ${dst.canonical}).`,
    };
  }

  // Inteiro -> Float/Decimal (widening numérico)
  if ((src.family === 'int' || src.family === 'uint') && (dst.family === 'float' || dst.family === 'decimal')) {
    return {
      kind: 'type_widened',
      isBreaking: false,
      detail: `Promoção de inteiro para ponto flutuante/decimal (${src.canonical} → ${dst.canonical}).`,
    };
  }

  // Float/Decimal -> Inteiro (perda de casas decimais)
  if ((src.family === 'float' || src.family === 'decimal') && (dst.family === 'int' || dst.family === 'uint')) {
    return {
      kind: 'type_narrowed',
      isBreaking: true,
      detail: `Conversão de decimal/float para inteiro pode truncar frações (${src.canonical} → ${dst.canonical}).`,
    };
  }

  // Decimal <-> Double
  if (src.family === 'decimal' && dst.family === 'float' && dst.canonical === 'DOUBLE') {
    return {
      kind: 'type_widened',
      isBreaking: false,
      detail: `Mudança de DECIMAL para DOUBLE (${src.canonical} → ${dst.canonical}); atenção a arredondamento binário.`,
    };
  }

  // DATE -> TIMESTAMP (widening) vs TIMESTAMP -> DATE (narrowing)
  if (src.family === 'date' && dst.family === 'timestamp') {
    return {
      kind: 'type_widened',
      isBreaking: false,
      detail: `Ampliação temporal (${src.canonical} → ${dst.canonical}).`,
    };
  }
  if (src.family === 'timestamp' && dst.family === 'date') {
    return {
      kind: 'type_narrowed',
      isBreaking: true,
      detail: `Truncamento de horário ao converter ${src.canonical} → ${dst.canonical}.`,
    };
  }
  if (src.family === 'timestamp' && dst.family === 'timestamp') {
    return {
      kind: 'type_widened',
      isBreaking: false,
      detail: `Alteração de fuso horário (${src.canonical} → ${dst.canonical}).`,
    };
  }

  // Qualquer tipo -> VARCHAR (widening textual, geralmente não quebra ingestão mas muda contrato)
  if (dst.family === 'string') {
    return {
      kind: 'type_widened',
      isBreaking: false,
      detail: `Conversão para texto (${src.canonical} → VARCHAR); pode impactar agregações numéricas downstream.`,
    };
  }

  return {
    kind: 'type_incompatible',
    isBreaking: true,
    detail: `Mudança de tipo incompatível (${src.canonical} → ${dst.canonical}) com alto risco de falha em cast.`,
  };
}

async function describeTableColumns(
  engine: DataEngine,
  tableName: string
): Promise<Array<{ name: string; type: string; ordinal: number }>> {
  const safeRef = formatTableTarget(tableName);
  const res = await engine.executeQuery(`DESCRIBE ${safeRef};`);
  return res.rows.map((row, idx) => ({
    name: String(row.column_name ?? ''),
    type: String(row.column_type ?? 'VARCHAR'),
    ordinal: idx + 1,
  }));
}

/**
 * Compara o schema de duas tabelas/views (Lote A vs Lote B) e classifica cada drift
 * entre breaking (remoção, narrowing, incompatível) e não-breaking (adição, widening, reordenação).
 */
export async function analyzeSchemaDrift(
  engine: DataEngine,
  sourceTable: string,
  targetTable: string
): Promise<SchemaDriftReport> {
  const startedAt = performance.now();

  const [sourceCols, targetCols] = await Promise.all([
    describeTableColumns(engine, sourceTable),
    describeTableColumns(engine, targetTable),
  ]);

  const sourceMap = new Map(sourceCols.map((c) => [c.name, c]));
  const targetMap = new Map(targetCols.map((c) => [c.name, c]));

  const orderedNames: string[] = [];
  for (const col of sourceCols) orderedNames.push(col.name);
  for (const col of targetCols) {
    if (!sourceMap.has(col.name)) orderedNames.push(col.name);
  }

  const columns: ColumnSchemaDriftItem[] = [];
  const sharedColumns: SchemaDriftReport['sharedColumns'] = [];
  const counts = {
    unchanged: 0,
    added: 0,
    removed: 0,
    typeWidened: 0,
    typeNarrowed: 0,
    typeIncompatible: 0,
    reordered: 0,
  };

  for (const colName of orderedNames) {
    const src = sourceMap.get(colName);
    const dst = targetMap.get(colName);

    if (src && !dst) {
      counts.removed += 1;
      columns.push({
        columnName: colName,
        kind: 'removed',
        severity: 'fail',
        isBreaking: true,
        sourceType: src.type,
        targetType: null,
        sourceOrdinal: src.ordinal,
        targetOrdinal: null,
        reordered: false,
        detail: `Coluna removida no destino (era ${src.type} na posição #${src.ordinal}).`,
        requiresCastForDiff: false,
      });
      continue;
    }

    if (!src && dst) {
      counts.added += 1;
      columns.push({
        columnName: colName,
        kind: 'added',
        severity: 'info',
        isBreaking: false,
        sourceType: null,
        targetType: dst.type,
        sourceOrdinal: null,
        targetOrdinal: dst.ordinal,
        reordered: false,
        detail: `Nova coluna adicionada no destino (${dst.type} na posição #${dst.ordinal}).`,
        requiresCastForDiff: false,
      });
      continue;
    }

    if (src && dst) {
      const reordered = src.ordinal !== dst.ordinal;
      if (reordered) counts.reordered += 1;

      const typeCheck = classifySchemaTypeChange(src.type, dst.type);
      const requiresCast = typeCheck.kind !== 'unchanged';

      sharedColumns.push({
        columnName: colName,
        sourceType: src.type,
        targetType: dst.type,
        requiresCast,
      });

      if (typeCheck.kind === 'unchanged') counts.unchanged += 1;
      else if (typeCheck.kind === 'type_widened') counts.typeWidened += 1;
      else if (typeCheck.kind === 'type_narrowed') counts.typeNarrowed += 1;
      else counts.typeIncompatible += 1;

      const severity =
        typeCheck.kind === 'type_narrowed' || typeCheck.kind === 'type_incompatible'
          ? 'fail'
          : typeCheck.kind === 'type_widened'
            ? 'warn'
            : reordered
              ? 'info'
              : 'ok';

      columns.push({
        columnName: colName,
        kind: typeCheck.kind,
        severity,
        isBreaking: typeCheck.isBreaking,
        sourceType: src.type,
        targetType: dst.type,
        sourceOrdinal: src.ordinal,
        targetOrdinal: dst.ordinal,
        reordered,
        detail:
          reordered && typeCheck.kind === 'unchanged'
            ? `Tipo preservado; posição alterada (#${src.ordinal} → #${dst.ordinal}).`
            : typeCheck.detail,
        requiresCastForDiff: requiresCast,
      });
    }
  }

  const isBreaking =
    counts.removed > 0 || counts.typeNarrowed > 0 || counts.typeIncompatible > 0;
  const hasAnyDrift =
    isBreaking || counts.added > 0 || counts.typeWidened > 0 || counts.reordered > 0;

  return {
    sourceTable,
    targetTable,
    sourceColumnCount: sourceCols.length,
    targetColumnCount: targetCols.length,
    isBreaking,
    hasAnyDrift,
    counts,
    sharedColumns,
    columns,
    executionTimeMs: performance.now() - startedAt,
  };
}
