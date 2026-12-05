import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier, sanitizeTableAlias } from '@/core/engine/valueSerializer';
import type {
  ColumnProfile,
  LgpdCategory,
  MaskingAuditReport,
  MaskingStrategy,
  PiiDetectionFinding,
  PiiScanReport,
  PiiType,
  ProfilingStats,
} from '@/core/types';
import { buildAuditableSourceSql, formatTableTarget } from './sqlHelpers';

interface PiiRuleSpec {
  piiType: PiiType;
  lgpdCategory: LgpdCategory;
  namePattern: RegExp;
  /** Regex estrito (seguro para rodar em qualquer coluna texto sem falso positivo) */
  strictContentRegex?: string;
  /** Regex flexível (usado quando o nome da coluna já sugere o campo PII) */
  relaxedContentRegex?: string;
  recommendedMasking: MaskingStrategy;
  buildMaskExpr: (safeCol: string) => string;
}

const PII_RULE_SPECS: PiiRuleSpec[] = [
  {
    piiType: 'email',
    lgpdCategory: 'contact',
    namePattern: /(e_?mail|correio)/i,
    strictContentRegex: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}',
    recommendedMasking: 'partial_mask',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL OR NOT regexp_matches(CAST(${col} AS VARCHAR), '@') THEN NULL ELSE regexp_replace(CAST(${col} AS VARCHAR), '^([^@]{1,2})[^@]*(@.*)$', '\\1***\\2') END`,
  },
  {
    piiType: 'cpf',
    lgpdCategory: 'personal_identifier',
    namePattern: /(^|_)cpf($|_)/i,
    strictContentRegex: '\\b\\d{3}\\.\\d{3}\\.\\d{3}-\\d{2}\\b',
    relaxedContentRegex: '^\\s*\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}\\s*$',
    recommendedMasking: 'sha256_hash',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE sha256(CAST(${col} AS VARCHAR)) END`,
  },
  {
    piiType: 'cnpj',
    lgpdCategory: 'personal_identifier',
    namePattern: /(^|_)cnpj($|_)/i,
    strictContentRegex: '\\b\\d{2}\\.\\d{3}\\.\\d{3}/\\d{4}-\\d{2}\\b',
    relaxedContentRegex: '^\\s*\\d{2}\\.?\\d{3}\\.?\\d{3}/?\\d{4}-?\\d{2}\\s*$',
    recommendedMasking: 'sha256_hash',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE sha256(CAST(${col} AS VARCHAR)) END`,
  },
  {
    piiType: 'phone_br',
    lgpdCategory: 'contact',
    namePattern: /(phone|telefone|celular|whatsapp|fone|mobile)/i,
    strictContentRegex: '(?:\\+?55\\s?)?\\(\\d{2}\\)\\s?9?\\d{4}-?\\d{4}',
    relaxedContentRegex: '(?:\\+?55\\s?)?(?:\\(?\\d{2}\\)?\\s?)?9?\\d{4}-?\\d{4}',
    recommendedMasking: 'partial_mask',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL OR LENGTH(regexp_replace(CAST(${col} AS VARCHAR), '[^0-9]', '', 'g')) < 8 THEN NULL ELSE CONCAT('***-***-', RIGHT(regexp_replace(CAST(${col} AS VARCHAR), '[^0-9]', '', 'g'), 4)) END`,
  },
  {
    piiType: 'cep',
    lgpdCategory: 'contact',
    namePattern: /(^|_)(cep|zip_?code|postal)($|_)/i,
    strictContentRegex: '^\\s*\\d{5}-\\d{3}\\s*$',
    relaxedContentRegex: '^\\s*\\d{5}-?\\d{3}\\s*$',
    recommendedMasking: 'generalize',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE CONCAT(LEFT(regexp_replace(CAST(${col} AS VARCHAR), '[^0-9]', '', 'g'), 5), '-***') END`,
  },
  {
    piiType: 'credit_card',
    lgpdCategory: 'financial',
    namePattern: /(credit_?card|cartao|card_?num|pan)/i,
    strictContentRegex: '\\b(?:\\d{4}[-\\s]){3}\\d{4}\\b',
    relaxedContentRegex: '^\\s*(?:\\d{4}[-\\s]?){3}\\d{4}\\s*$',
    recommendedMasking: 'sha256_hash',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE sha256(CAST(${col} AS VARCHAR)) END`,
  },
  {
    piiType: 'ip_address',
    lgpdCategory: 'personal_identifier',
    namePattern: /(^|_)(ip|ip_address|client_ip|remote_addr)($|_)/i,
    strictContentRegex:
      '\\b(?:(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\.){3}(?:25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\b',
    recommendedMasking: 'partial_mask',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE regexp_replace(CAST(${col} AS VARCHAR), '\\.\\d+\\.\\d+$', '.***.***') END`,
  },
  {
    piiType: 'person_name',
    lgpdCategory: 'personal_identifier',
    namePattern:
      /(^|_)(full_name|nome_completo|customer_name|nome_cliente|client_name|first_name|last_name|sobrenome|titular)($|_)/i,
    recommendedMasking: 'partial_mask',
    buildMaskExpr: (col) =>
      `CASE WHEN ${col} IS NULL THEN NULL ELSE CONCAT(LEFT(TRIM(CAST(${col} AS VARCHAR)), 1), '***') END`,
  },
  {
    piiType: 'birth_date',
    lgpdCategory: 'sensitive_personal',
    namePattern: /(^|_)(birth_?date|dob|data_nascimento|dt_nascimento|dt_nasc)($|_)/i,
    recommendedMasking: 'generalize',
    buildMaskExpr: (col) => `DATE_TRUNC('year', TRY_CAST(${col} AS DATE))`,
  },
];

export function redactPiiSample(raw: string, piiType: PiiType): string {
  const clean = raw.trim();
  if (!clean) return '***';
  if (piiType === 'email') {
    const at = clean.indexOf('@');
    if (at > 0) {
      return `${clean.slice(0, Math.min(2, at))}***${clean.slice(at)}`;
    }
  }
  if (piiType === 'phone_br') {
    const digits = clean.replace(/\D/g, '');
    return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
  }
  if (piiType === 'cpf' || piiType === 'cnpj' || piiType === 'credit_card') {
    const digits = clean.replace(/\D/g, '');
    return digits.length >= 2 ? `***.***.***-${digits.slice(-2)}` : '***';
  }
  if (piiType === 'cep') {
    const digits = clean.replace(/\D/g, '');
    return digits.length >= 5 ? `${digits.slice(0, 5)}-***` : '***';
  }
  return `${clean.slice(0, 1)}***`;
}

export function generateMaskedViewSql(
  tableName: string,
  columns: ColumnProfile[],
  findings: PiiDetectionFinding[],
  targetViewName?: string
): { viewName: string; sql: string } {
  const baseAlias = sanitizeTableAlias(tableName.split('.').pop() ?? tableName);
  const viewName = targetViewName ?? `${baseAlias}_masked`;
  const safeView = quoteSqlIdentifier(viewName);
  const safeTable = formatTableTarget(tableName);

  const findingByCol = new Map<string, PiiDetectionFinding>();
  for (const f of findings) {
    if (!findingByCol.has(f.columnName.toLowerCase())) {
      findingByCol.set(f.columnName.toLowerCase(), f);
    }
  }

  const projections = columns.map((col, idx) => {
    const safeCol = quoteSqlIdentifier(col.columnName);
    const comma = idx < columns.length - 1 ? ',' : '';
    const match = findingByCol.get(col.columnName.toLowerCase());
    if (!match) {
      return `  ${safeCol}${comma}`;
    }
    return `  ${match.suggestedMaskSqlExpr} AS ${safeCol}${comma} -- [${match.piiType.toUpperCase()} · ${match.recommendedMasking}]`;
  });

  const sql = `CREATE OR REPLACE VIEW ${safeView} AS\nSELECT\n${projections.join('\n')}\nFROM ${safeTable};`;
  return { viewName, sql };
}

/**
 * Scanner automático de PII/LGPD (heurística de nome + regex diretamente no DuckDB)
 * e gerador de DDL para VIEW mascarada pronta para uso.
 */
export async function scanTablePii(
  engine: DataEngine,
  tableName: string,
  profile: ProfilingStats,
  options?: { forceFullScan?: boolean }
): Promise<PiiScanReport> {
  const startedAt = performance.now();
  const findings: PiiDetectionFinding[] = [];

  if (profile.rowCount === 0) {
    const { viewName, sql } = generateMaskedViewSql(tableName, profile.columns, []);
    return {
      hasPiiDetected: false,
      findings: [],
      suggestedViewName: viewName,
      suggestedMaskedViewSql: sql,
      executionTimeMs: 0,
    };
  }

  const { fromSql } = buildAuditableSourceSql(tableName, profile.rowCount, {
    forceFullScan: options?.forceFullScan,
    sampleSize: 25_000,
    threshold: 50_000,
  });

  for (const col of profile.columns) {
    if (col.nullCount === col.totalCount) continue;
    const safeCol = quoteSqlIdentifier(col.columnName);

    let detectedForCol: PiiDetectionFinding | null = null;

    for (const rule of PII_RULE_SPECS) {
      const nameMatches = rule.namePattern.test(col.columnName);

      // Regras somente de nome (person_name / birth_date)
      if (!rule.strictContentRegex && !rule.relaxedContentRegex) {
        if (nameMatches) {
          const sampleRes = await engine.executeQuery(
            `SELECT CAST(${safeCol} AS VARCHAR) AS val
             FROM ${fromSql} AS __src
             WHERE ${safeCol} IS NOT NULL AND TRIM(CAST(${safeCol} AS VARCHAR)) != ''
             LIMIT 1;`,
            { maxRows: 1, timeoutMs: 8000 }
          );
          const rawSample = sampleRes.rows[0]?.val ? String(sampleRes.rows[0].val) : undefined;
          detectedForCol = {
            columnName: col.columnName,
            duckdbType: col.duckdbType,
            piiType: rule.piiType,
            detectionSource: 'column_name_only',
            lgpdCategory: rule.lgpdCategory,
            severity: 'warn',
            matchedRowCount: col.totalCount - col.nullCount,
            sampledRowCount: col.totalCount - col.nullCount,
            matchRatio: 1,
            recommendedMasking: rule.recommendedMasking,
            suggestedMaskSqlExpr: rule.buildMaskExpr(safeCol),
            redactedSample: rawSample ? redactPiiSample(rawSample, rule.piiType) : undefined,
          };
          break;
        }
        continue;
      }

      // Para colunas não string/numeric, pula regex de texto
      if (col.logicalType !== 'string' && col.logicalType !== 'numeric') {
        continue;
      }

      // Se a coluna é numérica, só roda regex quando o nome sugere fortemente PII (evita falsos positivos em preços/IDs)
      if (col.logicalType === 'numeric' && !nameMatches) {
        continue;
      }

      const regexToUse = nameMatches
        ? rule.relaxedContentRegex ?? rule.strictContentRegex
        : rule.strictContentRegex;

      if (!regexToUse) continue;

      const escapedRegex = regexToUse.replace(/'/g, "''");
      const scanRes = await engine.executeQuery(
        `SELECT
           COUNT(${safeCol}) AS non_null_cnt,
           COUNT(*) FILTER (WHERE regexp_matches(CAST(${safeCol} AS VARCHAR), '${escapedRegex}')) AS match_cnt,
           MIN(CASE WHEN regexp_matches(CAST(${safeCol} AS VARCHAR), '${escapedRegex}') THEN CAST(${safeCol} AS VARCHAR) ELSE NULL END) AS sample_val
         FROM ${fromSql} AS __src
         WHERE ${safeCol} IS NOT NULL;`,
        { maxRows: 1, timeoutMs: 10000 }
      );

      const nonNullCnt = Number(scanRes.rows[0]?.non_null_cnt ?? 0);
      const matchCnt = Number(scanRes.rows[0]?.match_cnt ?? 0);
      const matchRatio = nonNullCnt > 0 ? matchCnt / nonNullCnt : 0;

      // Exige >= 15% de match quando detectado só por conteúdo, ou >= 1 linha quando nome + regex batem
      const isHit =
        (nameMatches && matchCnt > 0) || (!nameMatches && matchCnt > 0 && matchRatio >= 0.15);

      if (isHit) {
        const rawSample = scanRes.rows[0]?.sample_val ? String(scanRes.rows[0].sample_val) : undefined;
        detectedForCol = {
          columnName: col.columnName,
          duckdbType: col.duckdbType,
          piiType: rule.piiType,
          detectionSource: nameMatches ? 'name_and_regex' : 'regex_content',
          lgpdCategory: rule.lgpdCategory,
          severity: 'fail',
          matchedRowCount: matchCnt,
          sampledRowCount: nonNullCnt,
          matchRatio: Math.round(matchRatio * 10000) / 10000,
          recommendedMasking: rule.recommendedMasking,
          suggestedMaskSqlExpr: rule.buildMaskExpr(safeCol),
          redactedSample: rawSample ? redactPiiSample(rawSample, rule.piiType) : undefined,
          validationRegex: regexToUse,
        };
        break;
      }

      // Se o nome bate claramente (ex: customer_cpf), mas veio truncado/sujo, ainda sinaliza como warn por nome
      if (nameMatches && !detectedForCol) {
        detectedForCol = {
          columnName: col.columnName,
          duckdbType: col.duckdbType,
          piiType: rule.piiType,
          detectionSource: 'column_name_only',
          lgpdCategory: rule.lgpdCategory,
          severity: 'warn',
          matchedRowCount: 0,
          sampledRowCount: nonNullCnt,
          matchRatio: 0,
          recommendedMasking: rule.recommendedMasking,
          suggestedMaskSqlExpr: rule.buildMaskExpr(safeCol),
          validationRegex: regexToUse,
        };
      }
    }

    if (detectedForCol) {
      findings.push(detectedForCol);
    }
  }

  const { viewName, sql } = generateMaskedViewSql(tableName, profile.columns, findings);

  return {
    hasPiiDetected: findings.length > 0,
    findings,
    suggestedViewName: viewName,
    suggestedMaskedViewSql: sql,
    executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

/**
 * Executa a VIEW SQL de mascaramento no DuckDB e audita deterministicamente:
 * 1) preservação exata do número de linhas da tabela original;
 * 2) zero vazamentos residuais de PII via regexp_matches;
 * 3) verificação de que colunas mascaradas não foram zeradas para 100% NULL.
 */
export async function executeAndAuditMaskedView(
  engine: DataEngine,
  params: {
    sourceTableName: string;
    targetViewName: string;
    viewSql: string;
    piiFindings: PiiDetectionFinding[];
  }
): Promise<MaskingAuditReport> {
  const { sourceTableName, targetViewName, viewSql, piiFindings } = params;
  const trimmed = viewSql.trim();
  const safeView = quoteSqlIdentifier(targetViewName);
  const safeOrigin = formatTableTarget(sourceTableName);

  if (!trimmed) {
    return {
      executed: false,
      passed: false,
      viewName: targetViewName,
      rowCountExpected: 0,
      rowCountActual: 0,
      rowCountMatched: false,
      allNullColumns: [],
      leaks: [],
      previewRows: [],
      errorMessage: 'DDL da VIEW de mascaramento está vazio.',
    };
  }

  try {
    await engine.executeQuery(trimmed, { maxRows: 10, timeoutMs: 15000 });

    const originRes = await engine.executeQuery(`SELECT COUNT(*) AS cnt FROM ${safeOrigin};`, {
      maxRows: 1,
    });
    const viewRes = await engine.executeQuery(`SELECT COUNT(*) AS cnt FROM ${safeView};`, {
      maxRows: 1,
    });
    const previewRes = await engine.executeQuery(`SELECT * FROM ${safeView} LIMIT 10;`, {
      maxRows: 10,
    });

    const rowCountExpected = Number(originRes.rows[0]?.cnt ?? 0);
    const rowCountActual = Number(viewRes.rows[0]?.cnt ?? 0);
    const rowCountMatched = rowCountActual === rowCountExpected;
    const viewColsLower = new Set(previewRes.columns.map((c) => c.name.toLowerCase()));

    const leaks: MaskingAuditReport['leaks'] = [];
    const allNullColumns: string[] = [];

    for (const finding of piiFindings) {
      if (!viewColsLower.has(finding.columnName.toLowerCase())) continue;
      const safeCol = quoteSqlIdentifier(finding.columnName);

      // Checa se não foi simplesmente zerada para 100% NULL quando tinha dados válidos
      if (finding.matchedRowCount > 0) {
        const nonNullRes = await engine.executeQuery(
          `SELECT COUNT(${safeCol}) AS cnt FROM ${safeView};`,
          { maxRows: 1 }
        );
        if (Number(nonNullRes.rows[0]?.cnt ?? 0) === 0) {
          allNullColumns.push(finding.columnName);
        }
      }

      if (!finding.validationRegex) continue;
      const escapedRegex = finding.validationRegex.replace(/'/g, "''");
      // Para email mascarado (a***@dominio), não considerar o próprio padrão mascarado com '***' como vazamento!
      const extraMaskedGuard =
        finding.piiType === 'email'
          ? ` AND NOT CONTAINS(CAST(${safeCol} AS VARCHAR), '***')`
          : '';

      const leakRes = await engine.executeQuery(
        `SELECT COUNT(*) AS cnt
         FROM ${safeView}
         WHERE ${safeCol} IS NOT NULL
           AND regexp_matches(CAST(${safeCol} AS VARCHAR), '${escapedRegex}')${extraMaskedGuard};`,
        { maxRows: 1 }
      );
      const leakedRowCount = Number(leakRes.rows[0]?.cnt ?? 0);

      let redactedSamples: string[] = [];
      if (leakedRowCount > 0) {
        const sampRes = await engine.executeQuery(
          `SELECT CAST(${safeCol} AS VARCHAR) AS val
           FROM ${safeView}
           WHERE ${safeCol} IS NOT NULL
             AND regexp_matches(CAST(${safeCol} AS VARCHAR), '${escapedRegex}')${extraMaskedGuard}
           LIMIT 3;`,
          { maxRows: 3 }
        );
        redactedSamples = sampRes.rows.map((r) =>
          redactPiiSample(String(r.val ?? ''), finding.piiType)
        );
      }

      leaks.push({
        columnName: finding.columnName,
        piiType: finding.piiType,
        leakedRowCount,
        redactedSamples,
      });
    }

    const totalLeaks = leaks.reduce((acc, l) => acc + l.leakedRowCount, 0);
    const passed = rowCountMatched && totalLeaks === 0 && allNullColumns.length === 0;

    return {
      executed: true,
      passed,
      viewName: targetViewName,
      rowCountExpected,
      rowCountActual,
      rowCountMatched,
      allNullColumns,
      leaks,
      previewRows: previewRes.rows,
    };
  } catch (err) {
    return {
      executed: false,
      passed: false,
      viewName: targetViewName,
      rowCountExpected: 0,
      rowCountActual: 0,
      rowCountMatched: false,
      allNullColumns: [],
      leaks: [],
      previewRows: [],
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}
