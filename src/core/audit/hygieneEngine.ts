import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type { ProfilingStats, StringHygieneFinding } from '@/core/types';
import { buildAuditableSourceSql, formatTableTarget } from './sqlHelpers';

const DISGUISED_NULL_TOKENS_SQL = [
  "'null'",
  "'n/a'",
  "'na'",
  "'none'",
  "'nan'",
  "'undefined'",
  "'-'",
  "'--'",
  "'nil'",
  "'#n/a'",
  "'(null)'",
  "'sem informacao'",
  "'nao informado'",
  "'não informado'",
].join(', ');

interface LeadingZeroRule {
  pattern: RegExp;
  label: string;
  expectedDigits?: number;
}

const LEADING_ZERO_COLUMN_RULES: LeadingZeroRule[] = [
  { pattern: /(^|_)cpf($|_)/i, label: 'CPF (11 dígitos)', expectedDigits: 11 },
  { pattern: /(^|_)cnpj($|_)/i, label: 'CNPJ (14 dígitos)', expectedDigits: 14 },
  { pattern: /(^|_)(cep|zip|postal)($|_)/i, label: 'CEP / Código Postal (8 dígitos)', expectedDigits: 8 },
  { pattern: /(^|_)(conta|agencia|ibge|ncm|ean|gtin|cnae|inscricao)($|_)/i, label: 'Código/Conta com zeros à esquerda' },
  { pattern: /(^|_)(cod_|codigo|sku)($|_)/i, label: 'Código identificador' },
];

function matchLeadingZeroRule(columnName: string): LeadingZeroRule | null {
  for (const rule of LEADING_ZERO_COLUMN_RULES) {
    if (rule.pattern.test(columnName)) return rule;
  }
  return null;
}

function formatRawTokenLabel(val: string): string {
  if (val === '') return '(string vazia "")';
  if (val.trim() === '') return `(apenas espaços "${val}")`;
  return val;
}

/**
 * Scanner determinístico de higiene de dados em produção:
 * 1) Nulos disfarçados ("", "N/A", "null", "-", "None", etc.);
 * 2) Espaços sobrando (leading/trailing ou espaços duplos);
 * 3) Drift de caixa e acentuação ("São Paulo" vs "Sao Paulo" vs "SAO PAULO");
 * 4) Risco de perda de zeros à esquerda (CPF/CNPJ/CEP/códigos tipados como número ou truncados).
 */
export async function scanTableStringHygiene(
  engine: DataEngine,
  tableName: string,
  profile: ProfilingStats,
  options?: { forceFullScan?: boolean }
): Promise<StringHygieneFinding[]> {
  const findings: StringHygieneFinding[] = [];
  if (profile.rowCount === 0) return findings;

  const safeTable = formatTableTarget(tableName);
  const { fromSql, isSampled, sampleSize } = buildAuditableSourceSql(
    tableName,
    profile.rowCount,
    options
  );
  const denominator = isSampled && sampleSize ? Math.min(profile.rowCount, sampleSize) : profile.rowCount;

  for (const col of profile.columns) {
    if (col.nullCount === col.totalCount) continue;
    const safeCol = quoteSqlIdentifier(col.columnName);

    // 4A. Risco de perda de zeros à esquerda em colunas NUMÉRICAS com nome sensível
    const lzRule = matchLeadingZeroRule(col.columnName);
    if (lzRule && col.logicalType === 'numeric') {
      let truncatedCount = col.totalCount - col.nullCount;
      let examples: StringHygieneFinding['examples'] = [];

      if (lzRule.expectedDigits) {
        const truncRes = await engine.executeQuery(
          `SELECT CAST(${safeCol} AS VARCHAR) AS raw_val, COUNT(*) AS cnt
           FROM ${fromSql} AS __src
           WHERE ${safeCol} IS NOT NULL
             AND LENGTH(regexp_replace(CAST(${safeCol} AS VARCHAR), '[^0-9]', '', 'g')) < ${lzRule.expectedDigits}
           GROUP BY 1
           ORDER BY cnt DESC
           LIMIT 5;`,
          { maxRows: 5, timeoutMs: 10000 }
        );
        const sumTrunc = truncRes.rows.reduce((acc, r) => acc + Number(r.cnt ?? 0), 0);
        if (sumTrunc > 0) {
          truncatedCount = sumTrunc;
        }
        examples = truncRes.rows.map((r) => ({
          rawValue: String(r.raw_val ?? ''),
          normalizedHint: String(r.raw_val ?? '').padStart(lzRule.expectedDigits!, '0'),
          count: Number(r.cnt ?? 0),
        }));
      } else {
        const sampleRes = await engine.executeQuery(
          `SELECT CAST(${safeCol} AS VARCHAR) AS raw_val, COUNT(*) AS cnt
           FROM ${fromSql} AS __src
           WHERE ${safeCol} IS NOT NULL
           GROUP BY 1
           ORDER BY cnt DESC
           LIMIT 4;`,
          { maxRows: 4, timeoutMs: 10000 }
        );
        examples = sampleRes.rows.map((r) => ({
          rawValue: String(r.raw_val ?? ''),
          count: Number(r.cnt ?? 0),
        }));
      }

      findings.push({
        columnName: col.columnName,
        kind: 'leading_zero_risk',
        severity: 'fail',
        affectedRowCount: truncatedCount,
        affectedRatio: denominator > 0 ? Math.min(1, truncatedCount / denominator) : 1,
        examples,
        detail: `Coluna "${col.columnName}" (${lzRule.label}) está tipada como ${col.duckdbType} — zeros à esquerda são destruídos silenciosamente em tipos numéricos.`,
        recommendation:
          'Reimporte o arquivo marcando `all_varchar` (ou aplique LPAD no pipeline) e mantenha códigos/documentos como VARCHAR.',
        investigationSql: `SELECT ${safeCol}, LENGTH(CAST(${safeCol} AS VARCHAR)) AS len, COUNT(*) AS cnt\nFROM ${safeTable}\nWHERE ${safeCol} IS NOT NULL\nGROUP BY 1, 2\nORDER BY len ASC, cnt DESC\nLIMIT 20;`,
      });
      continue;
    }

    if (col.logicalType !== 'string') continue;

    // 1. Nulos disfarçados
    const disguisedRes = await engine.executeQuery(
      `SELECT ${safeCol} AS raw_val, COUNT(*) AS cnt
       FROM ${fromSql} AS __src
       WHERE ${safeCol} IS NOT NULL
         AND (
           TRIM(${safeCol}) = ''
           OR LOWER(TRIM(${safeCol})) IN (${DISGUISED_NULL_TOKENS_SQL})
         )
       GROUP BY 1
       ORDER BY cnt DESC
       LIMIT 6;`,
      { maxRows: 6, timeoutMs: 10000 }
    );

    if (disguisedRes.rows.length > 0) {
      const totalRes = await engine.executeQuery(
        `SELECT COUNT(*) AS cnt
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL
           AND (
             TRIM(${safeCol}) = ''
             OR LOWER(TRIM(${safeCol})) IN (${DISGUISED_NULL_TOKENS_SQL})
           );`,
        { maxRows: 1, timeoutMs: 10000 }
      );
      const affected = Number(totalRes.rows[0]?.cnt ?? 0);
      if (affected > 0) {
        findings.push({
          columnName: col.columnName,
          kind: 'disguised_nulls',
          severity: 'warn',
          affectedRowCount: affected,
          affectedRatio: denominator > 0 ? Math.round((affected / denominator) * 10000) / 10000 : 0,
          examples: disguisedRes.rows.map((r) => ({
            rawValue: formatRawTokenLabel(String(r.raw_val ?? '')),
            normalizedHint: 'NULL',
            count: Number(r.cnt ?? 0),
          })),
          detail: `Encontradas ${affected.toLocaleString('pt-BR')} linha(s) com nulos disfarçados em "${col.columnName}" (strings vazias, "N/A", "null", "-", etc.) que escapam de IS NULL.`,
          recommendation: `Converta na camada staging com CASE WHEN LOWER(TRIM(${safeCol})) IN ('', 'null', 'n/a', '-') THEN NULL ELSE TRIM(${safeCol}) END.`,
          investigationSql: `SELECT ${safeCol}, COUNT(*) AS cnt\nFROM ${safeTable}\nWHERE ${safeCol} IS NOT NULL\n  AND (TRIM(${safeCol}) = '' OR LOWER(TRIM(${safeCol})) IN (${DISGUISED_NULL_TOKENS_SQL}))\nGROUP BY 1\nORDER BY cnt DESC;`,
        });
      }
    }

    // 2. Espaços à esquerda/direita ou duplicados internos
    const spaceRes = await engine.executeQuery(
      `SELECT ${safeCol} AS raw_val, COUNT(*) AS cnt
       FROM ${fromSql} AS __src
       WHERE ${safeCol} IS NOT NULL
         AND TRIM(${safeCol}) != ''
         AND (${safeCol} != TRIM(${safeCol}) OR regexp_matches(${safeCol}, ' {2,}'))
       GROUP BY 1
       ORDER BY cnt DESC
       LIMIT 6;`,
      { maxRows: 6, timeoutMs: 10000 }
    );

    if (spaceRes.rows.length > 0) {
      const totalSpaceRes = await engine.executeQuery(
        `SELECT COUNT(*) AS cnt
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL
           AND TRIM(${safeCol}) != ''
           AND (${safeCol} != TRIM(${safeCol}) OR regexp_matches(${safeCol}, ' {2,}'));`,
        { maxRows: 1, timeoutMs: 10000 }
      );
      const affected = Number(totalSpaceRes.rows[0]?.cnt ?? 0);
      if (affected > 0) {
        findings.push({
          columnName: col.columnName,
          kind: 'leading_trailing_space',
          severity: 'warn',
          affectedRowCount: affected,
          affectedRatio: denominator > 0 ? Math.round((affected / denominator) * 10000) / 10000 : 0,
          examples: spaceRes.rows.map((r) => {
            const raw = String(r.raw_val ?? '');
            return {
              rawValue: `«${raw}»`,
              normalizedHint: raw.trim().replace(/\s{2,}/g, ' '),
              count: Number(r.cnt ?? 0),
            };
          }),
          detail: `${affected.toLocaleString('pt-BR')} linha(s) em "${col.columnName}" contêm espaços no início/fim ou espaços duplos — causa comum de falha silenciosa em JOINs e GROUP BY.`,
          recommendation: `Padronize na camada staging usando TRIM(regexp_replace(${safeCol}, '\\s+', ' ', 'g')).`,
          investigationSql: `SELECT ${safeCol}, LENGTH(${safeCol}) AS raw_len, LENGTH(TRIM(${safeCol})) AS trim_len, COUNT(*) AS cnt\nFROM ${safeTable}\nWHERE ${safeCol} IS NOT NULL\n  AND TRIM(${safeCol}) != ''\n  AND (${safeCol} != TRIM(${safeCol}) OR regexp_matches(${safeCol}, ' {2,}'))\nGROUP BY 1, 2, 3\nORDER BY cnt DESC\nLIMIT 25;`,
        });
      }
    }

    // 3. Drift de caixa e acentos ("São Paulo" vs "Sao Paulo" vs "SAO PAULO")
    if (col.distinctCount >= 2 && col.distinctCount <= 10_000) {
      const driftRes = await engine.executeQuery(
        `WITH clean_vals AS (
           SELECT
             TRIM(${safeCol}) AS trimmed_val,
             LOWER(strip_accents(TRIM(${safeCol}))) AS norm_val
           FROM ${fromSql} AS __src
           WHERE ${safeCol} IS NOT NULL
             AND TRIM(${safeCol}) != ''
             AND LOWER(TRIM(${safeCol})) NOT IN (${DISGUISED_NULL_TOKENS_SQL})
         ),
         drifting_groups AS (
           SELECT
             norm_val,
             COUNT(*) AS group_rows,
             COUNT(DISTINCT trimmed_val) AS variant_count,
             STRING_AGG(DISTINCT trimmed_val, ' | ' ORDER BY trimmed_val) AS variants
           FROM clean_vals
           GROUP BY norm_val
           HAVING COUNT(DISTINCT trimmed_val) > 1
         )
         SELECT norm_val, group_rows, variant_count, variants
         FROM drifting_groups
         ORDER BY group_rows DESC
         LIMIT 6;`,
        { maxRows: 6, timeoutMs: 12000 }
      );

      if (driftRes.rows.length > 0) {
        const affectedRows = driftRes.rows.reduce((sum, r) => sum + Number(r.group_rows ?? 0), 0);
        findings.push({
          columnName: col.columnName,
          kind: 'case_accent_drift',
          severity: 'warn',
          affectedRowCount: affectedRows,
          affectedRatio:
            denominator > 0 ? Math.min(1, Math.round((affectedRows / denominator) * 10000) / 10000) : 0,
          examples: driftRes.rows.map((r) => ({
            rawValue: String(r.variants ?? ''),
            normalizedHint: String(r.norm_val ?? ''),
            count: Number(r.group_rows ?? 0),
          })),
          detail: `Variantes de caixa/acento detectadas em "${col.columnName}" (${driftRes.rows.length} grupo(s) fragmentado(s)) — métricas por categoria ficam divididas em múltiplas linhas.`,
          recommendation: `Normalize com LOWER(TRIM(strip_accents(${safeCol}))) ou mapeie para uma tabela de domínio canônica.`,
          investigationSql: `SELECT LOWER(strip_accents(TRIM(${safeCol}))) AS canonical_key,\n       STRING_AGG(DISTINCT TRIM(${safeCol}), ' | ') AS variants,\n       COUNT(*) AS rows_affected\nFROM ${safeTable}\nWHERE ${safeCol} IS NOT NULL AND TRIM(${safeCol}) != ''\nGROUP BY 1\nHAVING COUNT(DISTINCT TRIM(${safeCol})) > 1\nORDER BY rows_affected DESC;`,
        });
      }
    }

    // 4B. String CPF/CNPJ/CEP com dígitos truncados (zeros à esquerda já perdidos na origem)
    if (lzRule?.expectedDigits) {
      const shortRes = await engine.executeQuery(
        `SELECT ${safeCol} AS raw_val, COUNT(*) AS cnt
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL
           AND TRIM(${safeCol}) != ''
           AND LOWER(TRIM(${safeCol})) NOT IN (${DISGUISED_NULL_TOKENS_SQL})
           AND LENGTH(regexp_replace(${safeCol}, '[^0-9]', '', 'g')) > 0
           AND LENGTH(regexp_replace(${safeCol}, '[^0-9]', '', 'g')) < ${lzRule.expectedDigits}
         GROUP BY 1
         ORDER BY cnt DESC
         LIMIT 5;`,
        { maxRows: 5, timeoutMs: 10000 }
      );

      if (shortRes.rows.length > 0) {
        const affected = shortRes.rows.reduce((sum, r) => sum + Number(r.cnt ?? 0), 0);
        findings.push({
          columnName: col.columnName,
          kind: 'leading_zero_risk',
          severity: 'warn',
          affectedRowCount: affected,
          affectedRatio: denominator > 0 ? Math.round((affected / denominator) * 10000) / 10000 : 0,
          examples: shortRes.rows.map((r) => ({
            rawValue: String(r.raw_val ?? ''),
            normalizedHint: String(r.raw_val ?? '')
              .replace(/\D/g, '')
              .padStart(lzRule.expectedDigits!, '0'),
            count: Number(r.cnt ?? 0),
          })),
          detail: `${affected.toLocaleString('pt-BR')} valor(es) em "${col.columnName}" possuem menos de ${lzRule.expectedDigits} dígitos (${lzRule.label}) — forte indício de perda de zeros à esquerda na origem.`,
          recommendation: `Avalie aplicar LPAD(regexp_replace(${safeCol}, '[^0-9]', '', 'g'), ${lzRule.expectedDigits}, '0') após confirmar com o time de origem.`,
          investigationSql: `SELECT ${safeCol}, LENGTH(regexp_replace(${safeCol}, '[^0-9]', '', 'g')) AS digit_len, COUNT(*) AS cnt\nFROM ${safeTable}\nWHERE ${safeCol} IS NOT NULL\n  AND LENGTH(regexp_replace(${safeCol}, '[^0-9]', '', 'g')) < ${lzRule.expectedDigits}\nGROUP BY 1, 2\nORDER BY cnt DESC;`,
        });
      }
    }
  }

  return findings;
}
