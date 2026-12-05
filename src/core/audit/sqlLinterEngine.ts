import type { DataEngine } from '@/core/engine/types';
import { quoteSqlIdentifier } from '@/core/engine/valueSerializer';
import type { SqlLintFinding, SqlLintReport } from '@/core/types';
import { extractJoinChain, stripSqlComments } from './joinAnalyzerEngine';

function maskStringLiteralsPreservingLines(sql: string): string {
  let out = '';
  let inSingle = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += '  ';
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += "'";
      continue;
    }
    out += inSingle ? (ch === '\n' ? '\n' : ' ') : ch;
  }
  return out;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function extractBalancedParentheses(sql: string, openIndex: number): string | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIndex; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return sql.slice(openIndex + 1, i);
      }
    }
  }
  return null;
}

function hashSql(sql: string): string {
  let h = 2166136261;
  for (let i = 0; i < sql.length; i += 1) {
    h ^= sql.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * Linter de Anti-Patterns SQL de Produção (Análise Estática + Verificação Runtime no DuckDB):
 * 1) LEFT JOIN sabotado por filtro na tabela da direita no WHERE;
 * 2) NOT IN (SELECT ...) sobre coluna que contém NULL (checado ao vivo no DuckDB!);
 * 3) Divisão (/) sem NULLIF(..., 0);
 * 4) AVG(...) aplicado sobre métrica já agregada ou razão;
 * 5) DISTINCT ON / ORDER BY + LIMIT sem desempate determinístico;
 * 6) Uso de SELECT * em modelos/consultas persistidas.
 */
export async function lintSqlQuery(
  rawSql: string,
  engine?: DataEngine
): Promise<SqlLintReport> {
  const startedAt = performance.now();
  const findings: SqlLintFinding[] = [];
  let runtimeChecksExecuted = 0;

  const noComments = stripSqlComments(rawSql);
  if (!noComments) {
    return {
      sqlHash: hashSql(''),
      findings: [],
      runtimeChecksExecuted: 0,
      executionTimeMs: 0,
    };
  }

  const maskedSql = maskStringLiteralsPreservingLines(noComments);
  const chain = extractJoinChain(noComments);

  // 1. LEFT JOIN filtrado no WHERE (degrada silenciosamente para INNER JOIN)
  if (chain && chain.whereClause) {
    const leftAliases = chain.joins
      .filter((j) => j.joinType === 'LEFT')
      .map((j) => ({
        alias: j.alias,
        table: j.targetTableName.split('.').pop() ?? j.targetTableName,
      }));

    if (leftAliases.length > 0) {
      const maskedWhere = maskStringLiteralsPreservingLines(chain.whereClause);
      for (const target of leftAliases) {
        const names = Array.from(new Set([target.alias, target.table].filter(Boolean)));
        for (const name of names) {
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const predRegex = new RegExp(
            `\\b${escaped}\\.(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\\s*(=|!=|<>|>|<|>=|<=|\\bIN\\b|\\bLIKE\\b|\\bILIKE\\b|\\bBETWEEN\\b|\\bIS\\s+NOT\\s+NULL\\b)`,
            'gi'
          );
          const match = predRegex.exec(maskedWhere);
          if (match) {
            // Verifica se não está protegido por COALESCE(alias.col, ...) ou acompanhado de OR alias.col IS NULL
            const isNullOrGuard = new RegExp(`\\b${escaped}\\.[A-Za-z0-9_"]+\\s+IS\\s+NULL\\b`, 'i');
            if (!isNullOrGuard.test(maskedWhere)) {
              findings.push({
                id: `left_join_where:${name}`,
                ruleId: 'LEFT_JOIN_FILTERED_IN_WHERE',
                severity: 'fail',
                title: `LEFT JOIN "${name}" sabotado por filtro no WHERE`,
                explanation: `Filtrar colunas da tabela da direita ("${name}") na cláusula WHERE descarta linhas com NULL do lado direito, convertendo o LEFT JOIN silenciosamente em INNER JOIN.`,
                snippet: match[0].trim(),
                suggestedFix: `Mova a condição "${match[0].trim()} ..." para a cláusula ON do LEFT JOIN (ou filtre em uma CTE antes do JOIN).`,
              });
              break;
            }
          }
        }
      }
    }
  }

  // 2. NOT IN (SELECT ...) com risco de NULL (verificado em runtime no DuckDB!)
  const notInRegex = /\bNOT\s+IN\s*\(/gi;
  let notInMatch: RegExpExecArray | null;
  while ((notInMatch = notInRegex.exec(maskedSql)) !== null) {
    const openParenIdx = notInMatch.index + notInMatch[0].length - 1;
    const innerRaw = extractBalancedParentheses(noComments, openParenIdx);
    if (!innerRaw || !/^\s*(SELECT|WITH)\b/i.test(innerRaw.trim())) {
      continue;
    }

    const line = lineNumberAt(noComments, notInMatch.index);
    const hasExplicitNotNull = /\bIS\s+NOT\s+NULL\b/i.test(innerRaw);
    let runtimeEvidence: string | undefined;
    let confirmedNulls = 0;

    if (engine) {
      try {
        const ctePrefix = chain?.ctePrefix ? `${chain.ctePrefix}\n` : '';
        const cleanSub = innerRaw.trim().replace(/;+\s*$/, '');
        const probeRes = await engine.executeQuery(
          `${ctePrefix}SELECT * FROM (${cleanSub}) AS __notin_probe LIMIT 0;`,
          { maxRows: 1, timeoutMs: 8000 }
        );
        const firstCol = probeRes.columns[0]?.name;
        if (firstCol) {
          runtimeChecksExecuted += 1;
          const nullRes = await engine.executeQuery(
            `${ctePrefix}SELECT COUNT(*) AS null_cnt FROM (${cleanSub}) AS __notin_sub WHERE ${quoteSqlIdentifier(firstCol)} IS NULL;`,
            { maxRows: 1, timeoutMs: 8000 }
          );
          confirmedNulls = Number(nullRes.rows[0]?.null_cnt ?? 0);
          if (confirmedNulls > 0) {
            runtimeEvidence = `CONFIRMADO NO DUCKDB: a subquery retorna ${confirmedNulls.toLocaleString('pt-BR')} valor(es) NULL em "${firstCol}" — o predicado NOT IN retornará 0 linhas silenciosamente!`;
          } else {
            runtimeEvidence = `Verificado no DuckDB: 0 NULLs atuais na subquery ("${firstCol}"), mas a armadilha continua latente se futuros lotes trouxerem NULL.`;
          }
        }
      } catch {
        // Se a subquery depende de correlação externa, cai para aviso estático
      }
    }

    if (confirmedNulls > 0 || !hasExplicitNotNull) {
      findings.push({
        id: `not_in_subquery:${line}`,
        ruleId: 'NOT_IN_NULLABLE_SUBQUERY',
        severity: confirmedNulls > 0 ? 'fail' : 'warn',
        title:
          confirmedNulls > 0
            ? `NOT IN com NULL confirmado na subquery (${confirmedNulls} NULLs)`
            : 'NOT IN (SELECT ...) vulnerável a valores NULL',
        explanation:
          'Na lógica SQL de 3 estados (TRUE/FALSE/UNKNOWN), se a subquery do NOT IN retornar um único NULL, toda a comparação vira UNKNOWN e a query devolve 0 linhas sem emitir erro.',
        snippet: `NOT IN (${innerRaw.trim().slice(0, 70)}${innerRaw.trim().length > 70 ? '...' : ''})`,
        lineNumber: line,
        runtimeEvidence,
        suggestedFix:
          'Reescreva usando NOT EXISTS (SELECT 1 FROM ...) ou LEFT JOIN ... WHERE right_key IS NULL (ou filtre WHERE col IS NOT NULL na subquery).',
      });
    }
  }

  // 3. Divisão sem NULLIF(..., 0)
  const divRegex = /([A-Za-z0-9_.)"]+)\s*\/\s*([A-Za-z_(][A-Za-z0-9_.\s()"]*)/g;
  let divMatch: RegExpExecArray | null;
  let divisionFlagged = false;
  while ((divMatch = divRegex.exec(maskedSql)) !== null) {
    if (divisionFlagged) break;
    const denom = divMatch[2].trim();
    // Ignora divisores protegidos com NULLIF ou CASE WHEN ou literais numéricos puros != 0
    if (/^NULLIF\s*\(/i.test(denom) || /^CASE\b/i.test(denom)) continue;
    if (/^\d+(?:\.\d+)?\b/.test(denom) && !/^0(?:\.0+)?\b/.test(denom)) continue;

    // Checa contexto próximo (ex: CASE WHEN denom = 0 THEN ... ELSE a / denom END)
    const contextBefore = maskedSql.slice(Math.max(0, divMatch.index - 80), divMatch.index);
    if (/CASE\s+WHEN[\s\S]{0,60}(?:=\s*0|>\s*0|!=\s*0|<>\s*0)/i.test(contextBefore)) {
      continue;
    }

    divisionFlagged = true;
    const line = lineNumberAt(noComments, divMatch.index);
    findings.push({
      id: `division_no_nullif:${line}`,
      ruleId: 'DIVISION_WITHOUT_NULLIF',
      severity: 'warn',
      title: 'Divisão sem proteção NULLIF(..., 0)',
      explanation:
        'Dividir diretamente por uma coluna ou agregação pode gerar Infinity, NaN ou erro de divisão por zero em produção quando o denominador zerar em algum período/segmento.',
      snippet: `${divMatch[1].trim()} / ${denom.slice(0, 40)}`,
      lineNumber: line,
      suggestedFix: `Proteja o denominador com NULLIF(..., 0): ex. ${divMatch[1].trim()} / NULLIF(${denom.split(/\s+/)[0]}, 0).`,
    });
  }

  // 4. AVG(...) sobre coluna pré-agregada ou razão ("média de médias")
  const avgRegex = /\bAVG\s*\(/gi;
  let avgMatch: RegExpExecArray | null;
  while ((avgMatch = avgRegex.exec(maskedSql)) !== null) {
    const openIdx = avgMatch.index + avgMatch[0].length - 1;
    const innerArg = extractBalancedParentheses(maskedSql, openIdx)?.trim() ?? '';
    const isPreAggName =
      /\b(avg_|media_|mean_|ticket_medio|taxa_|rate_|pct_|percent_|ratio_|margem_|margin_|ctr|cvr|roas)\w*\b/i.test(
        innerArg
      );
    const isRatioExpr = innerArg.includes('/');

    if (isPreAggName || isRatioExpr) {
      const line = lineNumberAt(noComments, avgMatch.index);
      findings.push({
        id: `avg_of_agg:${line}`,
        ruleId: 'AVG_OF_AGGREGATE_RISK',
        severity: 'warn',
        title: 'Risco de "média de médias" / média não ponderada em AVG()',
        explanation:
          'Aplicar AVG() sobre uma taxa, razão ou média pré-calculada atribui peso igual a grupos de tamanhos diferentes (Paradoxo de Simpson / distorção de ticket médio).',
        snippet: `AVG(${innerArg.slice(0, 50)})`,
        lineNumber: line,
        suggestedFix:
          'Calcule a razão ponderada a partir dos componentes aditivos: SUM(numerador) / NULLIF(SUM(denominador), 0).',
      });
    }
  }

  // 5. DISTINCT ON / ORDER BY sem critério determinístico
  const distinctOnMatch = /\bDISTINCT\s+ON\s*\(([^)]+)\)/i.exec(maskedSql);
  if (distinctOnMatch) {
    const hasOrderBy = /\bORDER\s+BY\b/i.test(maskedSql);
    const line = lineNumberAt(noComments, distinctOnMatch.index);
    if (!hasOrderBy) {
      findings.push({
        id: `nondet_distinct_on:${line}`,
        ruleId: 'NONDETERMINISTIC_ORDER_OR_DISTINCT_ON',
        severity: 'fail',
        title: 'DISTINCT ON sem ORDER BY (seleção arbitrária de linha)',
        explanation:
          'Sem ORDER BY explícito, o banco escolhe arbitrariamente qual linha manter para cada chave no DISTINCT ON — o resultado muda entre execuções.',
        snippet: distinctOnMatch[0],
        lineNumber: line,
        suggestedFix:
          'Adicione ORDER BY começando pelas colunas do DISTINCT ON seguido por um critério de desempate determinístico (ex.: updated_at DESC, id DESC).',
      });
    } else {
      const distinctCols = distinctOnMatch[1]
        .split(',')
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      const orderByMatch = /\bORDER\s+BY\s+([^;]+?)(?:\bLIMIT\b|\bOFFSET\b|$)/i.exec(maskedSql);
      const orderCols = (orderByMatch?.[1] ?? '')
        .split(',')
        .map((c) => c.trim().replace(/\s+(asc|desc|nulls\s+first|nulls\s+last)\b/gi, '').toLowerCase())
        .filter(Boolean);

      if (orderCols.length <= distinctCols.length) {
        findings.push({
          id: `nondet_distinct_on_tie:${line}`,
          ruleId: 'NONDETERMINISTIC_ORDER_OR_DISTINCT_ON',
          severity: 'warn',
          title: 'DISTINCT ON sem critério de desempate no ORDER BY',
          explanation:
            'O ORDER BY contém apenas as mesmas colunas do DISTINCT ON, deixando a escolha entre linhas duplicadas não determinística.',
          snippet: orderByMatch?.[0]?.trim().slice(0, 70),
          lineNumber: line,
          suggestedFix:
            'Inclua uma coluna de desempate no ORDER BY (ex.: created_at DESC, event_id DESC).',
        });
      }
    }
  } else {
    // Checa ROW_NUMBER() OVER (... ORDER BY single_date_or_status) ou ORDER BY single_col LIMIT N com empates no DuckDB
    const orderLimitMatch = /\bORDER\s+BY\s+([^\n;]+?)\s+LIMIT\s+\d+/i.exec(maskedSql);
    if (orderLimitMatch && !/\bSUMMARIZE\b/i.test(maskedSql)) {
      const orderTerms = orderLimitMatch[1]
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const firstTerm = orderTerms[0] ?? '';
      const isDateOrLowCardName = /\b(date|dt_|created_at|updated_at|status|city|category|region|uf|state)\b/i.test(
        firstTerm
      );
      if (orderTerms.length === 1 && isDateOrLowCardName) {
        const line = lineNumberAt(noComments, orderLimitMatch.index);
        findings.push({
          id: `nondet_order_limit:${line}`,
          ruleId: 'NONDETERMINISTIC_ORDER_OR_DISTINCT_ON',
          severity: 'warn',
          title: 'ORDER BY + LIMIT sem critério de desempate',
          explanation: `Ordenar apenas por "${firstTerm}" antes de LIMIT pode retornar linhas diferentes em caso de empate.`,
          snippet: orderLimitMatch[0].trim().slice(0, 70),
          lineNumber: line,
          suggestedFix: `Adicione uma chave única como segundo critério no ORDER BY (ex.: ORDER BY ${firstTerm}, id ASC).`,
        });
      }
    }
  }

  // 6. SELECT * em modelos/queries persistidas (ignora COUNT(*) e multiplicação)
  const selectStarRegex =
    /\bSELECT\s+(?:DISTINCT(?:\s+ON\s*\([^)]*\))?\s+)?(?:[\s\S]*?,\s*)?(?:[A-Za-z_][\w$]*\s*\.\s*)?\*(?=\s*(?:,|\bFROM\b|$))/i;
  const starMatch = selectStarRegex.exec(maskedSql);
  if (starMatch) {
    const line = lineNumberAt(noComments, starMatch.index);
    findings.push({
      id: `select_star:${line}`,
      ruleId: 'SELECT_STAR_IN_MODEL',
      severity: 'warn',
      title: 'Uso de SELECT * (contrato implícito frágil)',
      explanation:
        'SELECT * propaga automaticamente colunas novas, renomeadas ou PII não auditado para tabelas downstream e pode quebrar consumidores em caso de Schema Drift.',
      snippet: starMatch[0].trim().slice(0, 60),
      lineNumber: line,
      suggestedFix:
        'Declare explicitamente as colunas projetadas (em DuckDB você também pode usar SELECT * EXCLUDE (col_pii) em consultas exploratórias).',
    });
  }

  return {
    sqlHash: hashSql(noComments),
    findings,
    runtimeChecksExecuted,
    executionTimeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}
