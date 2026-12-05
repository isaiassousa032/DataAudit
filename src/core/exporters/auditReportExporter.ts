import type {
  AuditExportOptions,
  BatchDiffReport,
  DbtProjectAuditReport,
  DbtProjectGraph,
  DqContractExecutionSummary,
  JoinStepAnalysis,
  LayerReconciliationReport,
  Scd2AuditReport,
  SchemaDriftReport,
  SchemaModelGraph,
  SchemaModelLintReport,
  SqlLintReport,
  TableAuditReport,
  TemporalCompletenessReport,
} from '@/core/types';

export interface AuditCliMeta {
  command: string;
  status: 'pass' | 'warn' | 'fail';
  exitCode: number;
  failOn: 'fail' | 'warn' | 'never';
  executionTimeMs?: number;
  gateReasons?: string[];
}

export interface AuditReportExportInput {
  tableReport?: TableAuditReport;
  dqSummary?: DqContractExecutionSummary;
  joinAnalysis?: JoinStepAnalysis;
  sqlLint?: SqlLintReport;
  schemaDrift?: SchemaDriftReport;
  batchDiff?: BatchDiffReport;
  reconciliation?: LayerReconciliationReport;
  temporalReport?: TemporalCompletenessReport;
  scd2Report?: Scd2AuditReport;
  schemaModel?: SchemaModelGraph;
  schemaModelLint?: SchemaModelLintReport;
  dbtProject?: DbtProjectGraph;
  dbtAudit?: DbtProjectAuditReport;
  cliMeta?: AuditCliMeta;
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
  const {
    tableReport,
    dqSummary,
    joinAnalysis,
    sqlLint,
    schemaDrift,
    batchDiff,
    reconciliation,
    temporalReport,
    scd2Report,
    schemaModel,
    schemaModelLint,
    dbtProject,
    dbtAudit,
    options,
  } = input;
  const redact = options.redactRowSamples;
  const title =
    options.title ??
    (tableReport
      ? `Relatório de Auditoria DataAudit — \`${tableReport.tableName}\``
      : dqSummary
        ? `Relatório de Contrato DQ — \`${dqSummary.targetTable}\``
        : schemaDrift
          ? `Relatório de Schema Drift & Diff — \`${schemaDrift.sourceTable}\` → \`${schemaDrift.targetTable}\``
          : reconciliation
            ? `Relatório de Reconciliação de Camadas — DataAudit`
            : temporalReport
              ? `Relatório de Completude Temporal — \`${temporalReport.tableName}\``
              : scd2Report
                ? `Relatório de Integridade SCD Tipo 2 — \`${scd2Report.tableName}\``
                : schemaModelLint
                  ? `Relatório de Modelagem ER / Star Schema — DataAudit`
                  : dbtAudit
                    ? `Relatório de Auditoria Projeto dbt — \`${dbtProject?.projectName ?? 'dbt'}\``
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
        const isPiiCol = piiColNames.has(deg.columnName.toLowerCase());
        const safeDetail =
          redact && isPiiCol && deg.dominantValue
            ? deg.detail.replaceAll(deg.dominantValue, '[REDACTED_PII]')
            : deg.detail;
        lines.push(`- **[${deg.severity.toUpperCase()}] \`${deg.columnName}\`** (${deg.kind}): ${safeDetail}`);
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

  if (schemaDrift) {
    lines.push('## 5. Auditoria de Schema Drift');
    lines.push('');
    lines.push(
      `- **Comparação:** \`${schemaDrift.sourceTable}\` (${schemaDrift.sourceColumnCount} cols) → \`${schemaDrift.targetTable}\` (${schemaDrift.targetColumnCount} cols)`
    );
    lines.push(
      `- **Status:** ${schemaDrift.isBreaking ? '**BREAKING DRIFT DETECTADO**' : schemaDrift.hasAnyDrift ? 'Drift não-breaking detectado' : 'Schemas idênticos'} (Adicionadas: ${schemaDrift.counts.added} · Removidas: ${schemaDrift.counts.removed} · Widened: ${schemaDrift.counts.typeWidened} · Narrowed: ${schemaDrift.counts.typeNarrowed} · Incompatíveis: ${schemaDrift.counts.typeIncompatible})`
    );
    lines.push('');
    lines.push('| Coluna | Mudança | Origem | Destino | Breaking | Detalhe |');
    lines.push('|---|---|---|---|---|---|');
    for (const col of schemaDrift.columns) {
      lines.push(
        `| \`${col.columnName}\` | \`${col.kind}\` | ${col.sourceType ? `\`${col.sourceType}\`` : '—'} | ${col.targetType ? `\`${col.targetType}\`` : '—'} | ${col.isBreaking ? 'SIM' : 'Não'} | ${col.detail} |`
      );
    }
    lines.push('');
  }

  if (batchDiff) {
    lines.push('## 6. Batch Diff (`EXCEPT ALL` & Chave)');
    lines.push('');
    lines.push(
      `- **Volume:** \`${batchDiff.sourceTable}\` (${batchDiff.sourceRowCount.toLocaleString('pt-BR')} linhas) vs \`${batchDiff.targetTable}\` (${batchDiff.targetRowCount.toLocaleString('pt-BR')} linhas)`
    );
    lines.push(
      `- **\`A EXCEPT ALL B\` (somente/alteradas na origem):** ${batchDiff.onlyInSourceCount.toLocaleString('pt-BR')} linha(s)`
    );
    lines.push(
      `- **\`B EXCEPT ALL A\` (somente/alteradas no destino):** ${batchDiff.onlyInTargetCount.toLocaleString('pt-BR')} linha(s)`
    );
    if (batchDiff.keyDiff) {
      const kd = batchDiff.keyDiff;
      lines.push(
        `- **Diff por Chave (\`${kd.keyColumns.join(', ')}\`):** +${kd.insertedCount.toLocaleString('pt-BR')} inserida(s) · -${kd.removedCount.toLocaleString('pt-BR')} removida(s) · ~${kd.modifiedCount.toLocaleString('pt-BR')} modificada(s) · =${kd.unchangedCount.toLocaleString('pt-BR')} inalterada(s)`
      );
      if (kd.columnChangeStats.length > 0) {
        lines.push('');
        lines.push('### Colunas com Mais Alterações');
        lines.push('| Coluna | Linhas Alteradas | % das Correspondências |');
        lines.push('|---|---:|---:|');
        for (const stat of kd.columnChangeStats) {
          lines.push(
            `| \`${stat.columnName}\` | ${stat.changedRowCount.toLocaleString('pt-BR')} | ${formatPct(stat.changedRatio)} |`
          );
        }
      }
      if (!redact && kd.modifiedSamples.length > 0) {
        lines.push('');
        lines.push('### Amostra de Registros Modificados (Antes → Depois)');
        lines.push('```json');
        lines.push(JSON.stringify(kd.modifiedSamples.slice(0, 5), null, 2));
        lines.push('```');
      }
    }
    lines.push('');
  }

  if (reconciliation) {
    lines.push('## 7. Reconciliação de Camadas');
    lines.push('');
    lines.push(`- **Status Geral:** **${reconciliation.overallStatus.toUpperCase()}**`);
    lines.push(
      `- **Estágios:** ${reconciliation.stages.map((s) => `${s.stageName} (\`${s.tableName}\`: ${s.rowCount.toLocaleString('pt-BR')} linhas)`).join(' → ')}`
    );
    lines.push('');
    for (const tr of reconciliation.transitions) {
      lines.push(`### ${tr.fromStage} → ${tr.toStage}`);
      lines.push(
        `- **Delta de Volume:** ${tr.rowDelta >= 0 ? '+' : ''}${tr.rowDelta.toLocaleString('pt-BR')} linhas (${tr.rowDeltaPct}%) — **${tr.rowStatus.toUpperCase()}**`
      );
      if (tr.metricDeltas.length > 0) {
        lines.push('');
        lines.push('| Métrica | Origem | Destino | Delta (Δ) | Delta (%) | Status |');
        lines.push('|---|---:|---:|---:|---:|---|');
        for (const md of tr.metricDeltas) {
          lines.push(
            `| ${md.label} | ${md.sourceValue ?? '—'} | ${md.targetValue ?? '—'} | ${md.deltaAbs !== null ? (md.deltaAbs >= 0 ? `+${md.deltaAbs}` : md.deltaAbs) : '—'} | ${md.deltaPct !== null ? `${md.deltaPct}%` : '—'} | **${md.status.toUpperCase()}** |`
          );
        }
      }
      lines.push('');
    }
  }

  if (temporalReport) {
    lines.push('## 8. Auditoria de Completude Temporal');
    lines.push('');
    lines.push(
      `- **Tabela / Coluna:** \`${temporalReport.tableName}\`.\`${temporalReport.dateColumn}\` (granularidade: \`${temporalReport.granularity}\`)`
    );
    lines.push(
      `- **Status:** **${temporalReport.overallStatus.toUpperCase()}** · Cobertura: **${temporalReport.coveragePct}%** (${temporalReport.presentBucketCount}/${temporalReport.expectedBucketCount} períodos, ${temporalReport.missingBucketCount} buraco(s))`
    );
    lines.push(
      `- **Anomalias de Data:** ${temporalReport.futureDateCount} futura(s) · ${temporalReport.sentinelTotalCount} sentinela(s) · ${temporalReport.nullDateCount} nula(s) · ${temporalReport.volumeAnomalies.length} anomalia(s) de volume`
    );
    if (temporalReport.gaps.length > 0) {
      lines.push('');
      lines.push('### Lacunas Temporais (Gaps)');
      lines.push('| Início | Fim | Períodos Ausentes |');
      lines.push('|---|---|---:|');
      for (const g of temporalReport.gaps.slice(0, 20)) {
        lines.push(`| \`${g.startBucket}\` | \`${g.endBucket}\` | ${g.missingBucketCount} |`);
      }
    }
    lines.push('');
  }

  if (scd2Report) {
    lines.push('## 9. Auditoria de Integridade SCD Tipo 2');
    lines.push('');
    lines.push(
      `- **Tabela:** \`${scd2Report.tableName}\` · Chave: \`(${scd2Report.config.businessKeyColumns.join(', ')})\` · Vigência: \`${scd2Report.config.validFromColumn}\` → \`${scd2Report.config.validToColumn}\``
    );
    lines.push(
      `- **Status:** **${scd2Report.overallStatus.toUpperCase()}** (${scd2Report.totalRows.toLocaleString('pt-BR')} versões · ${scd2Report.distinctEntityCount.toLocaleString('pt-BR')} entidades · ${scd2Report.activeRecordCount.toLocaleString('pt-BR')} ativas)`
    );
    lines.push('');
    lines.push('| Checagem | Status | Violações | Entidades Afetadas | Detalhe |');
    lines.push('|---|---|---:|---:|---|');
    for (const c of scd2Report.checks) {
      lines.push(
        `| ${c.title} | **${c.severity.toUpperCase()}** | ${c.violationCount} | ${c.affectedEntityCount} | ${c.detail} |`
      );
    }
    lines.push('');
  }

  if (schemaModelLint) {
    lines.push('## 10. Auditoria de Modelagem ER / Star Schema');
    lines.push('');
    if (schemaModel) {
      lines.push(
        `- **Origem:** \`${schemaModel.sourceMode.toUpperCase()}\` · **Entidades:** ${schemaModel.tables.length} tabela(s) · **Relacionamentos:** ${schemaModel.relationships.length} FK(s)`
      );
    }
    lines.push(
      `- **Score de Modelagem:** **${schemaModelLint.score}/100** (${schemaModelLint.counts.fail} crítico(s) · ${schemaModelLint.counts.warn} alerta(s) · ${schemaModelLint.counts.info} informativo(s))`
    );
    lines.push('');
    if (schemaModelLint.findings.length === 0) {
      lines.push('- Nenhum anti-pattern estrutural detectado pelo Linter ER / Star Schema.');
    } else {
      lines.push('| Severidade | Regra | Diagnóstico | Tabelas | Recomendação |');
      lines.push('|---|---|---|---|---|');
      for (const f of schemaModelLint.findings) {
        lines.push(
          `| **${f.severity.toUpperCase()}** | \`${f.ruleId}\` | ${f.title} | ${f.affectedTables.map((t) => `\`${t}\``).join(', ')} | ${f.recommendation} |`
        );
      }
    }
    if (schemaModelLint.runtimeFkChecks && schemaModelLint.runtimeFkChecks.length > 0) {
      lines.push('');
      lines.push('### Validação Runtime de Integridade Referencial (DuckDB)');
      lines.push('| Relacionamento | Status | Chaves Órfãs | FK Não-Nulas | Taxa Órfã |');
      lines.push('|---|---|---:|---:|---:|');
      for (const fk of schemaModelLint.runtimeFkChecks) {
        lines.push(
          `| \`${fk.fromTable}.${fk.fromColumn}\` → \`${fk.toTable}.${fk.toColumn}\` | **${fk.status.toUpperCase()}** | ${fk.orphanRowCount.toLocaleString('pt-BR')} | ${fk.totalNonNullFkRows.toLocaleString('pt-BR')} | ${formatPct(fk.orphanRatio)} |`
        );
      }
    }
    lines.push('');
  }

  if (dbtAudit) {
    lines.push('## 11. Auditoria de Projeto dbt');
    lines.push('');
    if (dbtProject) {
      lines.push(
        `- **Projeto:** \`${dbtProject.projectName}\` · **Modelos:** ${dbtProject.stats.totalModels} · **Sources:** ${dbtProject.stats.totalSources} · **Snapshots:** ${dbtProject.stats.totalSnapshots} · **Documentados:** ${dbtProject.stats.documentedModels}/${dbtProject.stats.totalModels}`
      );
    }
    lines.push(
      `- **Score do Projeto dbt:** **${dbtAudit.score}/100** (${dbtAudit.counts.fail} crítico(s) · ${dbtAudit.counts.warn} alerta(s) · ${dbtAudit.counts.info} informativo(s))`
    );
    lines.push('');
    if (dbtAudit.findings.length === 0) {
      lines.push('- Nenhum achado detectado pelas 8 regras de auditoria de projeto dbt.');
    } else {
      lines.push('| Severidade | Regra | Diagnóstico | Recomendação |');
      lines.push('|---|---|---|---|');
      for (const f of dbtAudit.findings) {
        lines.push(
          `| **${f.severity.toUpperCase()}** | \`${f.ruleId}\` | ${f.title} | ${f.recommendation} |`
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
  const {
    tableReport,
    dqSummary,
    joinAnalysis,
    sqlLint,
    schemaDrift,
    batchDiff,
    reconciliation,
    temporalReport,
    scd2Report,
    schemaModel,
    schemaModelLint,
    dbtProject,
    dbtAudit,
    cliMeta,
    options,
  } = input;
  const redact = options.redactRowSamples;

  const piiColNames = new Set(
    (tableReport?.piiScan.findings ?? []).map((p) => p.columnName.toLowerCase())
  );

  const sanitizedTableReport = tableReport
    ? {
        ...tableReport,
        profiling: {
          ...tableReport.profiling,
          sampleRows: redact ? [] : tableReport.profiling.sampleRows,
          columns: tableReport.profiling.columns.map((c) => {
            const isPii = piiColNames.has(c.columnName.toLowerCase());
            if (!redact || !isPii) return c;
            return {
              ...c,
              minValue: '[REDACTED_PII]',
              maxValue: '[REDACTED_PII]',
            };
          }),
        },
        degenerateColumns: tableReport.degenerateColumns.map((deg) => {
          const isPii = piiColNames.has(deg.columnName.toLowerCase());
          if (!redact || !isPii) return deg;
          return {
            ...deg,
            dominantValue: deg.dominantValue ? '[REDACTED_PII]' : null,
            detail: deg.dominantValue
              ? deg.detail.replaceAll(deg.dominantValue, '[REDACTED_PII]')
              : deg.detail,
          };
        }),
        highlights: tableReport.highlights.map((h) => {
          if (!redact || !h.targetColumn) return h;
          const isPii = piiColNames.has(h.targetColumn.toLowerCase());
          if (!isPii) return h;
          const deg = tableReport.degenerateColumns.find(
            (d) => d.columnName.toLowerCase() === h.targetColumn?.toLowerCase()
          );
          if (!deg?.dominantValue) return h;
          return {
            ...h,
            detail: h.detail.replaceAll(deg.dominantValue, '[REDACTED_PII]'),
          };
        }),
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

  const sanitizedBatchDiff = batchDiff
    ? {
        ...batchDiff,
        onlyInSourceSamples: redact ? [] : batchDiff.onlyInSourceSamples,
        onlyInTargetSamples: redact ? [] : batchDiff.onlyInTargetSamples,
        keyDiff: batchDiff.keyDiff
          ? {
              ...batchDiff.keyDiff,
              insertedSamples: redact ? [] : batchDiff.keyDiff.insertedSamples,
              removedSamples: redact ? [] : batchDiff.keyDiff.removedSamples,
              modifiedSamples: redact ? [] : batchDiff.keyDiff.modifiedSamples,
            }
          : undefined,
      }
    : undefined;

  const sanitizedScd2 = scd2Report
    ? {
        ...scd2Report,
        brokenEntitySamples: redact ? [] : scd2Report.brokenEntitySamples,
      }
    : undefined;

  return JSON.stringify(
    {
      generator: 'DataAudit v0.4.0',
      generatedAt: new Date().toISOString(),
      privacyMode: redact ? 'metadata_only_redacted' : 'full_with_samples',
      ...(cliMeta ? { cli: cliMeta } : {}),
      tableReport: sanitizedTableReport,
      dqSummary: sanitizedDqSummary,
      joinAnalysis: sanitizedJoin,
      sqlLint,
      schemaDrift,
      batchDiff: sanitizedBatchDiff,
      reconciliation,
      temporalReport,
      scd2Report: sanitizedScd2,
      schemaModel,
      schemaModelLint,
      dbtProject,
      dbtAudit,
    },
    null,
    2
  );
}
