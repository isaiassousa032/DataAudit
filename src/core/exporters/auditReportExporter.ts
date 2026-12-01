import type {
  AuditExportOptions,
  DqContractExecutionSummary,
  JoinStepAnalysis,
  SqlLintReport,
  TableAuditReport,
} from '@/core/types';

export interface AuditReportExportInput {
  tableReport?: TableAuditReport;
  dqSummary?: DqContractExecutionSummary;
  joinAnalysis?: JoinStepAnalysis;
  sqlLint?: SqlLintReport;
  options: AuditExportOptions;
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/**
 * Gera um Relatório de Auditoria em Markdown pronto para PRs, Slack, Jira ou Confluence.
 * Quando `options.redactRowSamples = true` (padrão de privacidade LGPD), garante que
 * NENHUMA amostra de linha bruta ou valor PII cru seja incluído no texto exportado!
 */
export function exportAuditReportToMarkdown(input: AuditReportExportInput): string {
  const { tableReport, dqSummary, joinAnalysis, sqlLint, options } = input;
  const redact = options.redactRowSamples;
  const title =
    options.title ??
    (tableReport
      ? `Relatório de Auditoria DataAudit — \`${tableReport.tableName}\``
      : dqSummary
        ? `Relatório de Contrato DQ — \`${dqSummary.targetTable}\``
        : 'Relatório de Auditoria DataAudit');

  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`- **Gerado em:** ${new Date().toISOString()}`);
  lines.push(
    `- **Modo de Privacidade:** ${
      redact ? 'Metadata-Only (amostras de linhas brutas ocultadas — LGPD Safe)' : 'Completo (com amostras de linhas)'
    }`
  );
  lines.push('');

  if (redact) {
    lines.push(
      '> **Privacidade Ativa (Metadata-Only):** Nenhuma linha bruta de dados reais ou valor sensível foi incluído neste relatório.'
    );
    lines.push('');
  }

  if (tableReport) {
    const piiColNames = new Set(tableReport.piiScan.findings.map((f) => f.columnName.toLowerCase()));

    lines.push('## 1. Raio-X da Tabela');
    lines.push('');
    lines.push('| Métrica | Valor |');
    lines.push('|---|---|');
    lines.push(`| Tabela | \`${tableReport.tableName}\` |`);
    lines.push(`| Saúde Geral | **${tableReport.healthScore}/100** |`);
    lines.push(`| Linhas × Colunas | ${tableReport.profiling.rowCount.toLocaleString('pt-BR')} × ${tableReport.profiling.columnCount} |`);
    lines.push(`| Críticos / Alertas | ${tableReport.counts.fail} crítico(s) · ${tableReport.counts.warn} alerta(s) |`);
    lines.push(`| Chaves Primárias Confirmadas | ${tableReport.grainDiscovery.confirmedKeys.map((k) => `\`(${k.columns.join(', ')})\``).join(', ') || 'Nenhuma confirmada'} |`);
    lines.push(`| Colunas PII / LGPD | ${tableReport.piiScan.findings.length} |`);
    lines.push('');

    if (tableReport.degenerateColumns.length > 0) {
      lines.push('### Colunas Degeneradas');
      for (const deg of tableReport.degenerateColumns) {
        lines.push(`- **[${deg.severity.toUpperCase()}] \`${deg.columnName}\`** (${deg.kind}): ${deg.detail}`);
      }
      lines.push('');
    }

    if (tableReport.outliers.length > 0) {
      lines.push('### Outliers Numéricos (IQR / P01–P99)');
      lines.push('| Coluna | Outliers | Negativos | P01 | Q25 | Mediana | Q75 | P99 | Cerca Tukey |');
      lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|');
      for (const out of tableReport.outliers) {
        lines.push(
          `| \`${out.columnName}\` | ${out.outlierCount} (${formatPct(out.outlierRatio)}) | ${out.negativeCount} | ${out.p01} | ${out.q25} | ${out.p50} | ${out.q75} | ${out.p99} | [${out.lowerFence}, ${out.upperFence}] |`
        );
      }
      lines.push('');
    }

    if (tableReport.stringHygiene.length > 0) {
      lines.push('### Higiene de Strings & Zeros à Esquerda');
      for (const hyg of tableReport.stringHygiene) {
        const isPiiCol = piiColNames.has(hyg.columnName.toLowerCase());
        const examplesSuffix =
          redact || isPiiCol
            ? ''
            : hyg.examples.length > 0
              ? ` · Exemplos: ${hyg.examples.map((e) => `\`${e.rawValue}\` (${e.count})`).join(', ')}`
              : '';
        lines.push(
          `- **[${hyg.severity.toUpperCase()}] \`${hyg.columnName}\`** (\`${hyg.kind}\` — ${hyg.affectedRowCount} linhas / ${formatPct(hyg.affectedRatio)}): ${hyg.detail}${examplesSuffix}`
        );
      }
      lines.push('');
    }

    if (tableReport.piiScan.findings.length > 0) {
      lines.push('### Scanner PII / LGPD');
      lines.push('| Coluna | Tipo PII | Categoria LGPD | Match % | Amostra Redigida | Mascaramento |');
      lines.push('|---|---|---|---:|---|---|');
      for (const f of tableReport.piiScan.findings) {
        lines.push(
          `| \`${f.columnName}\` | \`${f.piiType.toUpperCase()}\` | ${f.lgpdCategory} | ${formatPct(f.matchRatio)} | ${redact ? '*(ocultado)*' : `\`${f.redactedSample ?? '***'}\``} | \`${f.recommendedMasking}\` |`
        );
      }
      lines.push('');
    }
  }

  if (dqSummary) {
    lines.push('## 2. Contrato de Data Quality');
    lines.push('');
    lines.push(
      `- **Status Geral:** \`${dqSummary.overallStatus.toUpperCase()}\` (${dqSummary.passedCount} pass · ${dqSummary.warnedCount} warn · ${dqSummary.failedCount} fail · ${dqSummary.errorCount} error)`
    );
    lines.push('');
    lines.push('| Regra | Tipo | Coluna | Status | Linhas Reprovadas | Tempo |');
    lines.push('|---|---|---|---|---:|---:|');
    for (const r of dqSummary.results) {
      lines.push(
        `| ${r.ruleName} | \`${r.ruleType}\` | ${r.columnName ? `\`${r.columnName}\`` : '—'} | **${r.status.toUpperCase()}** | ${r.failingRowCount.toLocaleString('pt-BR')} | ${r.executionTimeMs.toFixed(1)} ms |`
      );
    }
    lines.push('');

    if (!redact) {
      const failingWithSamples = dqSummary.results.filter(
        (r) => r.failingRowCount > 0 && r.sampleFailingRows.length > 0
      );
      if (failingWithSamples.length > 0) {
        lines.push('### Amostras de Linhas Reprovadas');
        for (const r of failingWithSamples) {
          lines.push(`#### ${r.ruleName} (${r.failingRowCount} falhas)`);
          lines.push('```json');
          lines.push(JSON.stringify(r.sampleFailingRows.slice(0, 5), null, 2));
          lines.push('```');
        }
        lines.push('');
      }
    }
  }

  if (joinAnalysis) {
    lines.push('## 3. Auditoria de Explosão de JOINs');
    lines.push('');
    lines.push(
      `- **Tabela Base:** \`${joinAnalysis.baseTable}\` (${joinAnalysis.baseRowCount.toLocaleString('pt-BR')} linhas) → **Final:** ${joinAnalysis.finalRowCount.toLocaleString('pt-BR')} linhas (**${joinAnalysis.overallExpansionFactor}×**)`
    );
    lines.push(
      `- **Fan-out:** ${joinAnalysis.hasFanout ? 'SIM' : 'Não'} · **Chasm Trap:** ${joinAnalysis.hasPotentialChasmTrap ? 'SIM' : 'Não'}`
    );
    lines.push('');
    lines.push('| Etapa | Operação | Antes | Depois | Delta | Severidade |');
    lines.push('|---:|---|---:|---:|---:|---|');
    for (const s of joinAnalysis.steps) {
      lines.push(
        `| ${s.stepIndex} | \`${s.label}\` | ${s.rowCountBefore.toLocaleString('pt-BR')} | ${s.rowCountAfter.toLocaleString('pt-BR')} | ${s.rowDelta >= 0 ? '+' : ''}${s.rowDelta.toLocaleString('pt-BR')} (${s.deltaPercent}%) | ${s.severity.toUpperCase()} |`
      );
    }
    lines.push('');
  }

  if (sqlLint) {
    lines.push('## 4. Linter de Anti-Patterns SQL');
    lines.push('');
    if (sqlLint.findings.length === 0) {
      lines.push('- Nenhum anti-pattern SQL detectado.');
    } else {
      for (const f of sqlLint.findings) {
        lines.push(
          `- **[${f.severity.toUpperCase()}] ${f.title}** (\`${f.ruleId}\`): ${f.explanation}${
            f.runtimeEvidence ? ` _(${f.runtimeEvidence})_` : ''
          }`
        );
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Exporta o relatório estruturado em JSON aplicando redação estrita quando `redactRowSamples = true`.
 */
export function exportAuditReportToJson(input: AuditReportExportInput): string {
  const { tableReport, dqSummary, joinAnalysis, sqlLint, options } = input;
  const redact = options.redactRowSamples;

  const sanitizedTableReport = tableReport
    ? {
        ...tableReport,
        profiling: {
          ...tableReport.profiling,
          sampleRows: redact ? [] : tableReport.profiling.sampleRows,
          columns: tableReport.profiling.columns.map((c) => {
            const isPii = tableReport.piiScan.findings.some(
              (p) => p.columnName.toLowerCase() === c.columnName.toLowerCase()
            );
            if (!redact || !isPii) return c;
            return {
              ...c,
              minValue: '[REDACTED_PII]',
              maxValue: '[REDACTED_PII]',
            };
          }),
        },
        stringHygiene: tableReport.stringHygiene.map((h) => ({
          ...h,
          examples: redact ? [] : h.examples,
        })),
        piiScan: {
          ...tableReport.piiScan,
          findings: tableReport.piiScan.findings.map((f) => ({
            ...f,
            redactedSample: redact ? '[REDACTED]' : f.redactedSample,
          })),
        },
      }
    : undefined;

  const sanitizedDqSummary = dqSummary
    ? {
        ...dqSummary,
        results: dqSummary.results.map((r) => ({
          ...r,
          sampleFailingRows: redact ? [] : r.sampleFailingRows,
        })),
      }
    : undefined;

  const sanitizedJoin = joinAnalysis
    ? {
        ...joinAnalysis,
        steps: joinAnalysis.steps.map((s) => ({
          ...s,
          duplicateSamples: redact ? undefined : s.duplicateSamples,
        })),
      }
    : undefined;

  return JSON.stringify(
    {
      generator: 'DataAudit v0.1',
      generatedAt: new Date().toISOString(),
      privacyMode: redact ? 'metadata_only_redacted' : 'full_with_samples',
      tableReport: sanitizedTableReport,
      dqSummary: sanitizedDqSummary,
      joinAnalysis: sanitizedJoin,
      sqlLint,
    },
    null,
    2
  );
}
