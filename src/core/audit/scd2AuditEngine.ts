import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type {
  Scd2AuditConfig,
  Scd2AuditReport,
  Scd2CheckCode,
  Scd2CheckResult,
  Scd2DbtSingularTest,
  Scd2EntityTimelineSample,
  Scd2IntervalConvention,
  Scd2OpenEndMode,
  Scd2TimelineVersion,
} from '@/core/types';
import { formatTableTarget } from './sqlHelpers';

function toSafeNumber(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function sanitizeFileSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

/**
 * Infere automaticamente colunas candidatas de SCD Tipo 2 a partir do schema da tabela.
 */
export function inferScd2ColumnsFromSchema(
  columns: Array<{ name: string; type: string }>
): {
  businessKeyColumn: string;
  validFromColumn: string;
  validToColumn: string;
  isCurrentColumn: string;
  looksLikeScd2: boolean;
} {
  const names = columns.map((c) => c.name);
  const findMatch = (patterns: RegExp[], exclude: Set<string> = new Set()): string => {
    for (const p of patterns) {
      const hit = names.find((n) => !exclude.has(n) && p.test(n));
      if (hit) return hit;
    }
    return '';
  };

  const validFromColumn = findMatch([
    /^dbt_valid_from$/i,
    /^valid_from$/i,
    /^effective_from$/i,
    /^start_date$/i,
    /^dt_inicio/i,
    /^vigencia_inicio/i,
    /valid.*from/i,
    /eff.*from/i,
    /start.*(date|at|ts)/i,
  ]);

  const excludeAfterFrom = new Set(validFromColumn ? [validFromColumn] : []);
  const validToColumn = findMatch(
    [
      /^dbt_valid_to$/i,
      /^valid_to$/i,
      /^effective_to$/i,
      /^end_date$/i,
      /^dt_fim/i,
      /^vigencia_fim/i,
      /valid.*to/i,
      /eff.*to/i,
      /end.*(date|at|ts)/i,
    ],
    excludeAfterFrom
  );

  const excludeDates = new Set(
    [validFromColumn, validToColumn].filter((v): v is string => Boolean(v))
  );
  const isCurrentColumn = findMatch(
    [
      /^is_current$/i,
      /^current_flag$/i,
      /^fl_ativo$/i,
      /^is_active$/i,
      /^vigente$/i,
      /current/i,
    ],
    excludeDates
  );

  const excludeNonKeys = new Set(
    [validFromColumn, validToColumn, isCurrentColumn].filter((v): v is string => Boolean(v))
  );
  const businessKeyColumn =
    findMatch(
      [
        /_nk$/i,
        /business_key/i,
        /^(customer|client|user|account|product|employee|store|entity)_id$/i,
        /_id$/i,
        /^id$/i,
        /_key$/i,
        /_code$/i,
      ],
      excludeNonKeys
    ) ||
    names.find((n) => !excludeNonKeys.has(n)) ||
    '';

  return {
    businessKeyColumn,
    validFromColumn,
    validToColumn,
    isCurrentColumn,
    looksLikeScd2: Boolean(validFromColumn && validToColumn && businessKeyColumn),
  };
}

function buildOpenEndPredicate(colExpr: string, mode: Scd2OpenEndMode): string {
  switch (mode) {
    case 'null_only':
      return `(${colExpr} IS NULL)`;
    case 'sentinel_only':
      return `(${colExpr} IS NOT NULL AND EXTRACT(YEAR FROM ${colExpr}) >= 9999)`;
    case 'both':
    default:
      return `(${colExpr} IS NULL OR EXTRACT(YEAR FROM ${colExpr}) >= 9999)`;
  }
}

export function generateScd2DbtSingularTests(
  tableName: string,
  businessKeyColumns: string[],
  validFromColumn: string,
  validToColumn: string,
  intervalConvention: Scd2IntervalConvention,
  openEndMode: Scd2OpenEndMode
): Scd2DbtSingularTest[] {
  const modelName = sanitizeFileSlug(tableName.split('.').pop() ?? tableName);
  const keyColsSql = businessKeyColumns.map((k) => quoteSqlIdentifier(k)).join(', ');
  const qFrom = quoteSqlIdentifier(validFromColumn);
  const qTo = quoteSqlIdentifier(validToColumn);
  const openPred = buildOpenEndPredicate(qTo, openEndMode);
  const overlapCond =
    intervalConvention === 'closed_day'
      ? `(${openPred} AND next_valid_from IS NOT NULL) OR (NOT ${openPred} AND next_valid_from <= ${qTo})`
      : `(${openPred} AND next_valid_from IS NOT NULL) OR (NOT ${openPred} AND next_valid_from < ${qTo})`;
  const gapCond =
    intervalConvention === 'closed_day'
      ? `NOT ${openPred} AND next_valid_from IS NOT NULL AND next_valid_from > (${qTo} + INTERVAL 1 DAY)`
      : `NOT ${openPred} AND next_valid_from IS NOT NULL AND next_valid_from > ${qTo}`;

  return [
    {
      fileName: `tests/assert_scd2_no_overlaps_${modelName}.sql`,
      title: 'Sem Sobreposição de Vigências (Overlaps)',
      sql: `-- Falha se existir qualquer chave com duas versões vigentes simultaneamente (0 linhas = PASS)
WITH ordered AS (
  SELECT
    ${keyColsSql},
    ${qFrom},
    ${qTo},
    LEAD(${qFrom}) OVER (
      PARTITION BY ${keyColsSql}
      ORDER BY ${qFrom} ASC, ${qTo} ASC NULLS LAST
    ) AS next_valid_from
  FROM {{ ref('${modelName}') }}
)
SELECT *
FROM ordered
WHERE ${overlapCond};
`,
    },
    {
      fileName: `tests/assert_scd2_no_gaps_${modelName}.sql`,
      title: 'Sem Lacunas Históricas (Timeline Gaps)',
      sql: `-- Falha se existir buraco temporal entre versões consecutivas de uma mesma entidade (0 linhas = PASS)
WITH ordered AS (
  SELECT
    ${keyColsSql},
    ${qFrom},
    ${qTo},
    LEAD(${qFrom}) OVER (
      PARTITION BY ${keyColsSql}
      ORDER BY ${qFrom} ASC, ${qTo} ASC NULLS LAST
    ) AS next_valid_from
  FROM {{ ref('${modelName}') }}
)
SELECT *
FROM ordered
WHERE ${gapCond};
`,
    },
    {
      fileName: `tests/assert_scd2_single_current_${modelName}.sql`,
      title: 'Exatamente 1 Registro Vigente por Entidade',
      sql: `-- Falha se alguma chave de negócio possuir mais de 1 versão aberta/corrente (0 linhas = PASS)
SELECT
  ${keyColsSql},
  COUNT(*) AS active_versions
FROM {{ ref('${modelName}') }}
WHERE ${openPred}
GROUP BY ${keyColsSql}
HAVING COUNT(*) > 1;
`,
    },
  ];
}

/**
 * Executa 6 checagens determinísticas de integridade SCD Tipo 2 via Window Functions (`LEAD`/`LAG`)
 * no DuckDB, monta mini-timelines das entidades com erro e gera testes singulares dbt Core.
 */
export async function runScd2IntegrityAudit(
  engine: DataEngine,
  tableName: string,
  config: Scd2AuditConfig
): Promise<Scd2AuditReport> {
  const startedAt = performance.now();
  const safeTable = formatTableTarget(tableName);
  const businessKeyColumns = config.businessKeyColumns.filter(Boolean);
  if (businessKeyColumns.length === 0) {
    throw new Error('Selecione ao menos 1 coluna de Chave de Negócio para auditar SCD Tipo 2.');
  }

  const validFromColumn = config.validFromColumn;
  const validToColumn = config.validToColumn;
  const isCurrentColumn = config.isCurrentColumn?.trim() || null;
  const intervalConvention: Scd2IntervalConvention = config.intervalConvention ?? 'half_open';
  const openEndMode: Scd2OpenEndMode = config.openEndMode ?? 'both';

  const qFrom = quoteSqlIdentifier(validFromColumn);
  const qTo = quoteSqlIdentifier(validToColumn);
  const qKeys = businessKeyColumns.map((k) => quoteSqlIdentifier(k));
  const keyConcatExpr =
    qKeys.length === 1
      ? `COALESCE(CAST(${qKeys[0]} AS VARCHAR), '(NULL)')`
      : `CONCAT_WS(' | ', ${qKeys.map((k) => `COALESCE(CAST(${k} AS VARCHAR), '(NULL)')`).join(', ')})`;

  const openPred = buildOpenEndPredicate('_vto', openEndMode);
  const curBoolExpr = isCurrentColumn
    ? `COALESCE(
        TRY_CAST(${quoteSqlIdentifier(isCurrentColumn)} AS BOOLEAN),
        LOWER(TRIM(CAST(${quoteSqlIdentifier(isCurrentColumn)} AS VARCHAR))) IN ('1', 't', 'true', 'y', 'yes', 's', 'sim')
      )`
    : 'NULL::BOOLEAN';

  const invertedCond =
    intervalConvention === 'closed_day'
      ? `(NOT _is_open AND _vfrom IS NOT NULL AND _vto IS NOT NULL AND _vto < _vfrom)`
      : `(NOT _is_open AND _vfrom IS NOT NULL AND _vto IS NOT NULL AND _vto <= _vfrom)`;

  const overlapCond =
    intervalConvention === 'closed_day'
      ? `(_next_vfrom IS NOT NULL AND (_is_open OR _next_vfrom <= _vto))`
      : `(_next_vfrom IS NOT NULL AND (_is_open OR _next_vfrom < _vto))`;

  const gapCond =
    intervalConvention === 'closed_day'
      ? `(NOT _is_open AND _vto IS NOT NULL AND _next_vfrom IS NOT NULL AND _next_vfrom > (_vto + INTERVAL 1 DAY))`
      : `(NOT _is_open AND _vto IS NOT NULL AND _next_vfrom IS NOT NULL AND _next_vfrom > _vto)`;

  const baseCte = `
    WITH _raw AS (
      SELECT
        ${keyConcatExpr} AS _bk,
        TRY_CAST(${qFrom} AS TIMESTAMP) AS _vfrom,
        TRY_CAST(${qTo} AS TIMESTAMP) AS _vto,
        ${curBoolExpr} AS _is_cur_flag
      FROM ${safeTable}
    ),
    _norm AS (
      SELECT
        _bk,
        _vfrom,
        _vto,
        _is_cur_flag,
        ${openPred} AS _is_open
      FROM _raw
    ),
    _win AS (
      SELECT
        _bk,
        _vfrom,
        _vto,
        _is_cur_flag,
        _is_open,
        LEAD(_vfrom) OVER (PARTITION BY _bk ORDER BY _vfrom ASC NULLS FIRST, _vto ASC NULLS LAST) AS _next_vfrom,
        COUNT(*) OVER (PARTITION BY _bk, _vfrom) AS _same_start_cnt,
        COUNT(*) FILTER (WHERE _is_open) OVER (PARTITION BY _bk) AS _open_cnt_for_bk,
        COUNT(*) FILTER (WHERE _is_cur_flag IS TRUE) OVER (PARTITION BY _bk) AS _cur_flag_cnt_for_bk
      FROM _norm
    ),
    _eval AS (
      SELECT
        _bk,
        _vfrom,
        _vto,
        _is_cur_flag,
        _is_open,
        (_vfrom IS NULL OR _same_start_cnt > 1) AS _err_null_dup_start,
        ${invertedCond} AS _err_inverted,
        ${overlapCond} AS _err_overlap,
        ${gapCond} AS _err_gap,
        (_open_cnt_for_bk > 1 OR _cur_flag_cnt_for_bk > 1) AS _err_multi_current,
        ${
          isCurrentColumn
            ? `((_is_cur_flag IS TRUE AND NOT _is_open) OR ((_is_cur_flag IS FALSE OR _is_cur_flag IS NULL) AND _is_open))`
            : 'FALSE'
        } AS _err_flag_mismatch
      FROM _win
    )
  `;

  // 1) Agregação única de todas as 6 checagens
  const aggRes = await engine.executeQuery(`
    ${baseCte}
    SELECT
      COUNT(*) AS total_rows,
      COUNT(DISTINCT _bk) AS distinct_entities,
      COUNT(*) FILTER (WHERE _is_open) AS active_records,

      COUNT(*) FILTER (WHERE _err_inverted) AS inv_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_inverted) AS inv_bks,

      COUNT(*) FILTER (WHERE _err_overlap) AS ovl_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_overlap) AS ovl_bks,

      COUNT(*) FILTER (WHERE _err_gap) AS gap_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_gap) AS gap_bks,

      COUNT(*) FILTER (WHERE _err_multi_current) AS mul_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_multi_current) AS mul_bks,

      COUNT(*) FILTER (WHERE _err_flag_mismatch) AS flg_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_flag_mismatch) AS flg_bks,

      COUNT(*) FILTER (WHERE _err_null_dup_start) AS nds_rows,
      COUNT(DISTINCT _bk) FILTER (WHERE _err_null_dup_start) AS nds_bks
    FROM _eval;
  `);

  const row = aggRes.rows[0] ?? {};
  const totalRows = toSafeNumber(row.total_rows);
  const distinctEntityCount = toSafeNumber(row.distinct_entities);
  const activeRecordCount = toSafeNumber(row.active_records);

  const buildInvestigation = (whereExpr: string, comment: string) =>
    `-- ${comment}\n${baseCte.trim()}\nSELECT _bk AS business_key, _vfrom AS valid_from, _vto AS valid_to, _is_cur_flag AS is_current\nFROM _eval\nWHERE ${whereExpr}\nORDER BY _bk, _vfrom\nLIMIT 200;`;

  const checks: Scd2CheckResult[] = [
    {
      code: 'OVERLAPPING_VERSIONS',
      title: 'Sobreposição de Vigências (Overlaps)',
      severity: toSafeNumber(row.ovl_rows) > 0 ? 'fail' : 'pass',
      violationCount: toSafeNumber(row.ovl_rows),
      affectedEntityCount: toSafeNumber(row.ovl_bks),
      detail:
        toSafeNumber(row.ovl_rows) > 0
          ? `${toSafeNumber(row.ovl_rows)} transição(ões) sobrepostas em ${toSafeNumber(row.ovl_bks)} entidade(s) — causa duplicação em JOINs point-in-time.`
          : 'Nenhuma sobreposição detectada entre versões consecutivas.',
      investigationSql: buildInvestigation(
        '_err_overlap',
        `Sobreposições de vigência SCD Tipo 2 em ${tableName}`
      ),
    },
    {
      code: 'MULTIPLE_CURRENT_RECORDS',
      title: 'Múltiplos Registros Vigentes por Chave',
      severity: toSafeNumber(row.mul_rows) > 0 ? 'fail' : 'pass',
      violationCount: toSafeNumber(row.mul_rows),
      affectedEntityCount: toSafeNumber(row.mul_bks),
      detail:
        toSafeNumber(row.mul_rows) > 0
          ? `${toSafeNumber(row.mul_bks)} entidade(s) possuem mais de 1 versão aberta/corrente simultaneamente.`
          : 'Cada entidade possui no máximo 1 registro vigente.',
      investigationSql: buildInvestigation(
        '_err_multi_current',
        `Entidades com múltiplos registros vigentes em ${tableName}`
      ),
    },
    {
      code: 'INVERTED_INTERVAL',
      title: 'Intervalos Invertidos (valid_to < valid_from)',
      severity: toSafeNumber(row.inv_rows) > 0 ? 'fail' : 'pass',
      violationCount: toSafeNumber(row.inv_rows),
      affectedEntityCount: toSafeNumber(row.inv_bks),
      detail:
        toSafeNumber(row.inv_rows) > 0
          ? `${toSafeNumber(row.inv_rows)} registro(s) encerram antes ou no mesmo instante em que iniciam.`
          : 'Todos os intervalos possuem valid_to posterior a valid_from.',
      investigationSql: buildInvestigation(
        '_err_inverted',
        `Intervalos invertidos (valid_to <= valid_from) em ${tableName}`
      ),
    },
    {
      code: 'TIMELINE_GAP',
      title: 'Lacunas na Linha do Tempo (Gaps)',
      severity: toSafeNumber(row.gap_rows) > 0 ? 'warn' : 'pass',
      violationCount: toSafeNumber(row.gap_rows),
      affectedEntityCount: toSafeNumber(row.gap_bks),
      detail:
        toSafeNumber(row.gap_rows) > 0
          ? `${toSafeNumber(row.gap_rows)} lacuna(s) temporal(is) entre versões consecutivas em ${toSafeNumber(row.gap_bks)} entidade(s).`
          : 'Histórico contínuo sem buracos entre versões.',
      investigationSql: buildInvestigation(
        '_err_gap',
        `Lacunas temporais entre versões consecutivas em ${tableName}`
      ),
    },
    {
      code: 'NULL_OR_DUPLICATE_START',
      title: 'valid_from Nulo ou Duplicado por Chave',
      severity: toSafeNumber(row.nds_rows) > 0 ? 'fail' : 'pass',
      violationCount: toSafeNumber(row.nds_rows),
      affectedEntityCount: toSafeNumber(row.nds_bks),
      detail:
        toSafeNumber(row.nds_rows) > 0
          ? `${toSafeNumber(row.nds_rows)} linha(s) com valid_from nulo ou duplicado na mesma chave de negócio.`
          : 'Todos os pares (business_key, valid_from) são válidos e únicos.',
      investigationSql: buildInvestigation(
        '_err_null_dup_start',
        `valid_from nulo ou duplicado em ${tableName}`
      ),
    },
    {
      code: 'CURRENT_FLAG_MISMATCH',
      title: 'Consistência de is_current vs. valid_to',
      severity: !isCurrentColumn
        ? 'pass'
        : toSafeNumber(row.flg_rows) > 0
          ? 'fail'
          : 'pass',
      violationCount: toSafeNumber(row.flg_rows),
      affectedEntityCount: toSafeNumber(row.flg_bks),
      detail: !isCurrentColumn
        ? 'Nenhuma coluna is_current configurada (checagem opcional ignorada).'
        : toSafeNumber(row.flg_rows) > 0
          ? `${toSafeNumber(row.flg_rows)} linha(s) em ${toSafeNumber(row.flg_bks)} entidade(s) têm flag "${isCurrentColumn}" divergente do status aberto de "${validToColumn}".`
          : `Flag "${isCurrentColumn}" 100% alinhada com "${validToColumn}".`,
      investigationSql: buildInvestigation(
        '_err_flag_mismatch',
        `Divergência entre ${isCurrentColumn ?? 'is_current'} e ${validToColumn} em ${tableName}`
      ),
    },
  ];

  // 2) Busca mini-timeline das até 8 primeiras entidades com alguma violação
  const brokenEntitySamples: Scd2EntityTimelineSample[] = [];
  const anyIssue = checks.some((c) => c.violationCount > 0);
  if (anyIssue) {
    const timelineRes = await engine.executeQuery(`
      ${baseCte},
      _broken_bks AS (
        SELECT DISTINCT _bk
        FROM _eval
        WHERE _err_inverted OR _err_overlap OR _err_gap OR _err_multi_current OR _err_flag_mismatch OR _err_null_dup_start
        ORDER BY _bk
        LIMIT 8
      )
      SELECT
        e._bk AS bk,
        strftime(e._vfrom, '%Y-%m-%d %H:%M') AS vfrom_str,
        strftime(e._vto, '%Y-%m-%d %H:%M') AS vto_str,
        e._is_cur_flag AS is_cur_flag,
        e._is_open AS is_open,
        e._err_inverted AS e_inv,
        e._err_overlap AS e_ovl,
        e._err_gap AS e_gap,
        e._err_multi_current AS e_mul,
        e._err_flag_mismatch AS e_flg,
        e._err_null_dup_start AS e_nds
      FROM _eval e
      INNER JOIN _broken_bks b ON e._bk = b._bk
      ORDER BY e._bk ASC, e._vfrom ASC NULLS FIRST, e._vto ASC NULLS LAST;
    `);

    const byEntity = new Map<string, Scd2TimelineVersion[]>();
    for (const r of timelineRes.rows) {
      const bk = String(r.bk ?? '');
      const issues: Scd2CheckCode[] = [];
      if (r.e_inv) issues.push('INVERTED_INTERVAL');
      if (r.e_ovl) issues.push('OVERLAPPING_VERSIONS');
      if (r.e_gap) issues.push('TIMELINE_GAP');
      if (r.e_mul) issues.push('MULTIPLE_CURRENT_RECORDS');
      if (r.e_flg) issues.push('CURRENT_FLAG_MISMATCH');
      if (r.e_nds) issues.push('NULL_OR_DUPLICATE_START');

      const v: Scd2TimelineVersion = {
        validFrom: r.vfrom_str ? String(r.vfrom_str) : null,
        validTo: r.vto_str ? String(r.vto_str) : null,
        isCurrentFlag:
          r.is_cur_flag === null || r.is_cur_flag === undefined ? null : Boolean(r.is_cur_flag),
        isOpenEnded: Boolean(r.is_open),
        issues,
      };
      const existing = byEntity.get(bk);
      if (existing) existing.push(v);
      else byEntity.set(bk, [v]);
    }

    for (const [bk, versions] of byEntity.entries()) {
      const entityIssues = Array.from(new Set(versions.flatMap((v) => v.issues)));
      brokenEntitySamples.push({
        businessKeyDisplay: bk,
        versionCount: versions.length,
        issues: entityIssues,
        versions,
      });
    }
  }

  const failedChecksCount = checks.filter((c) => c.severity === 'fail').length;
  const warnedChecksCount = checks.filter((c) => c.severity === 'warn').length;

  const dbtSingularTests = generateScd2DbtSingularTests(
    tableName,
    businessKeyColumns,
    validFromColumn,
    validToColumn,
    intervalConvention,
    openEndMode
  );

  return {
    tableName,
    config: {
      businessKeyColumns,
      validFromColumn,
      validToColumn,
      isCurrentColumn,
      intervalConvention,
      openEndMode,
    },
    totalRows,
    distinctEntityCount,
    activeRecordCount,
    checks,
    failedChecksCount,
    warnedChecksCount,
    brokenEntitySamples,
    dbtSingularTests,
    overallStatus: failedChecksCount > 0 ? 'fail' : warnedChecksCount > 0 ? 'warn' : 'pass',
    executionTimeMs: performance.now() - startedAt,
  };
}
