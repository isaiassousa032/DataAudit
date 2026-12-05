import type {
  BatchDiffReport,
  DbtProjectAuditReport,
  DbtProjectGraph,
  DqContractExecutionSummary,
  JoinStepAnalysis,
  Scd2AuditReport,
  SchemaDriftReport,
  SqlLintReport,
  TableAuditReport,
  TemporalCompletenessReport,
} from '@/core/types';
import {
  formatInt,
  formatPct,
  formatSeverityBadge,
  renderHeader,
  renderScoreBar,
  renderSimpleTable,
  truncateText,
  type TerminalTheme,
} from './terminalUi';

function appendGateReasons(lines: string[], gateReasons: string[] | undefined, theme: TerminalTheme): void {
  if (!gateReasons || gateReasons.length === 0) return;
  lines.push(theme.bold(theme.red('Quality Gate Violado')));
  for (const reason of gateReasons) {
    lines.push(`  • ${theme.red(reason)}`);
  }
  lines.push('');
}

export function renderXrayTerminal(
  report: TableAuditReport,
  displayLabel: string,
  redact: boolean,
  theme: TerminalTheme,
  gateReasons?: string[]
): string {
  const lines: string[] = [];
  const piiColNames = new Set(report.piiScan.findings.map((f) => f.columnName.toLowerCase()));
  const sampleNote = report.samplingApplied.isSampled
    ? ` · Amostrado (${formatInt(report.samplingApplied.sampleSize ?? 0)} linhas)`
    : ' · Scan completo';

  lines.push(
    renderHeader(
      `Raio-X da Tabela — ${report.tableName}`,
      `Fonte: ${displayLabel} · ${formatInt(report.profiling.rowCount)} linhas × ${report.profiling.columnCount} colunas${sampleNote} · ${report.totalExecutionMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  lines.push(`Saúde Geral:  ${renderScoreBar(report.healthScore, theme)}`);
  lines.push(
    `Achados:      ${theme.red(`${report.counts.fail} crítico(s)`)} · ${theme.yellow(`${report.counts.warn} alerta(s)`)} · ${theme.cyan(`${report.counts.info} info`)}`
  );

  const pkText =
    report.grainDiscovery.confirmedKeys.length > 0
      ? report.grainDiscovery.confirmedKeys
          .slice(0, 3)
          .map((k) => `(${k.columns.join(', ')})`)
          .join(', ')
      : report.grainDiscovery.nearMissKeys.length > 0
        ? `Nenhuma confirmada · quase-PK: (${report.grainDiscovery.nearMissKeys[0].columns.join(', ')}) [${report.grainDiscovery.nearMissKeys[0].duplicateGroupCount} dup]`
        : 'Nenhuma confirmada';

  lines.push(`Grão / PK:    ${pkText}`);
  lines.push(
    `PII / LGPD:   ${
      report.piiScan.findings.length > 0
        ? theme.yellow(`${report.piiScan.findings.length} coluna(s) sensível(is) detectada(s)`)
        : theme.green('Nenhuma coluna PII detectada')
    }`
  );
  lines.push('');

  if (report.highlights.length > 0) {
    lines.push(theme.bold('Destaques Executivos'));
    const rows = report.highlights.slice(0, 20).map((h) => {
      let detail = h.detail;
      if (redact && h.targetColumn && piiColNames.has(h.targetColumn.toLowerCase())) {
        const deg = report.degenerateColumns.find(
          (d) => d.columnName.toLowerCase() === h.targetColumn?.toLowerCase()
        );
        if (deg?.dominantValue) {
          detail = detail.replaceAll(deg.dominantValue, '[REDACTED_PII]');
        }
      }
      return [
        formatSeverityBadge(h.severity, theme),
        h.category,
        h.title,
        truncateText(detail, 76),
      ];
    });
    lines.push(
      renderSimpleTable(
        [
          { header: 'Sev' },
          { header: 'Cat' },
          { header: 'Achado', maxWidth: 38 },
          { header: 'Detalhe', maxWidth: 76 },
        ],
        rows,
        theme
      )
    );
    if (report.highlights.length > 20) {
      lines.push(theme.dim(`... +${report.highlights.length - 20} destaque(s) adicional(is)`));
    }
    lines.push('');
  }

  if (report.outliers.length > 0) {
    lines.push(theme.bold('Outliers Numéricos (IQR / P01–P99)'));
    const rows = report.outliers.map((o) => [
      o.columnName,
      `${formatInt(o.outlierCount)} (${formatPct(o.outlierRatio)})`,
      formatInt(o.negativeCount),
      String(o.p01),
      String(o.p50),
      String(o.p99),
      `[${o.lowerFence}, ${o.upperFence}]`,
    ]);
    lines.push(
      renderSimpleTable(
        [
          { header: 'Coluna' },
          { header: 'Outliers', align: 'right' },
          { header: 'Negativos', align: 'right' },
          { header: 'P01', align: 'right' },
          { header: 'Mediana', align: 'right' },
          { header: 'P99', align: 'right' },
          { header: 'Cerca Tukey' },
        ],
        rows,
        theme
      )
    );
    lines.push('');
  }

  if (report.stringHygiene.length > 0) {
    lines.push(theme.bold('Higiene de Strings & Zeros à Esquerda'));
    const rows = report.stringHygiene.map((h) => {
      const isPii = piiColNames.has(h.columnName.toLowerCase());
      const sampleCol =
        redact || isPii
          ? theme.dim('(ocultado)')
          : h.examples
              .slice(0, 2)
              .map((e) => `${JSON.stringify(e.rawValue)} (${e.count})`)
              .join(', ') || '—';
      return [
        formatSeverityBadge(h.severity, theme),
        h.columnName,
        h.kind,
        `${formatInt(h.affectedRowCount)} (${formatPct(h.affectedRatio)})`,
        sampleCol,
      ];
    });
    lines.push(
      renderSimpleTable(
        [
          { header: 'Sev' },
          { header: 'Coluna' },
          { header: 'Tipo' },
          { header: 'Afetadas', align: 'right' },
          { header: 'Amostra', maxWidth: 36 },
        ],
        rows,
        theme
      )
    );
    lines.push('');
  }

  if (report.piiScan.findings.length > 0) {
    lines.push(theme.bold('Scanner PII / LGPD'));
    const rows = report.piiScan.findings.map((f) => [
      f.columnName,
      f.piiType.toUpperCase(),
      f.lgpdCategory,
      formatPct(f.matchRatio),
      redact ? theme.dim('(ocultado)') : (f.redactedSample ?? '***'),
      f.recommendedMasking,
    ]);
    lines.push(
      renderSimpleTable(
        [
          { header: 'Coluna' },
          { header: 'Tipo PII' },
          { header: 'Categoria LGPD' },
          { header: 'Match %', align: 'right' },
          { header: 'Amostra' },
          { header: 'Mascaramento' },
        ],
        rows,
        theme
      )
    );
    lines.push('');
  }

  appendGateReasons(lines, gateReasons, theme);
  return lines.join('\n');
}

export function renderDiffTerminal(
  drift: SchemaDriftReport,
  batchDiff: BatchDiffReport | undefined,
  displayA: string,
  displayB: string,
  redact: boolean,
  theme: TerminalTheme
): string {
  const lines: string[] = [];
  const elapsed = (drift.executionTimeMs + (batchDiff?.executionTimeMs ?? 0)).toFixed(0);

  lines.push(
    renderHeader(
      `Schema Drift & Batch Diff`,
      `Origem: ${displayA} (${drift.sourceColumnCount} cols) → Destino: ${displayB} (${drift.targetColumnCount} cols) · ${elapsed} ms`,
      redact,
      theme
    )
  );

  const driftStatus = drift.isBreaking
    ? theme.red('BREAKING DRIFT DETECTADO')
    : drift.hasAnyDrift
      ? theme.yellow('Drift não-breaking detectado')
      : theme.green('Schemas idênticos');

  lines.push(`Schema Drift: ${driftStatus}`);
  lines.push(
    `Resumo Cols:  +${drift.counts.added} adicionadas · -${drift.counts.removed} removidas · ${drift.counts.typeWidened} widened · ${drift.counts.typeNarrowed} narrowed · ${drift.counts.typeIncompatible} incompatíveis`
  );
  lines.push('');

  const changedCols = drift.columns.filter((c) => c.kind !== 'unchanged' || c.reordered);
  if (changedCols.length > 0) {
    lines.push(theme.bold('Mudanças de Schema'));
    const rows = changedCols.map((c) => [
      formatSeverityBadge(c.severity, theme),
      c.columnName,
      c.kind,
      c.sourceType ?? '—',
      c.targetType ?? '—',
      c.isBreaking ? theme.red('SIM') : 'Não',
    ]);
    lines.push(
      renderSimpleTable(
        [
          { header: 'Sev' },
          { header: 'Coluna' },
          { header: 'Mudança' },
          { header: 'Origem' },
          { header: 'Destino' },
          { header: 'Breaking' },
        ],
        rows,
        theme
      )
    );
    lines.push('');
  }

  if (batchDiff) {
    lines.push(theme.bold('Batch Diff (EXCEPT ALL)'));
    lines.push(
      `Volume:            ${formatInt(batchDiff.sourceRowCount)} (origem) vs ${formatInt(batchDiff.targetRowCount)} (destino)`
    );
    lines.push(
      `A EXCEPT ALL B:    ${
        batchDiff.onlyInSourceCount > 0
          ? theme.yellow(`${formatInt(batchDiff.onlyInSourceCount)} linha(s) somente/alteradas na origem`)
          : theme.green('0 linhas')
      }`
    );
    lines.push(
      `B EXCEPT ALL A:    ${
        batchDiff.onlyInTargetCount > 0
          ? theme.yellow(`${formatInt(batchDiff.onlyInTargetCount)} linha(s) somente/alteradas no destino`)
          : theme.green('0 linhas')
      }`
    );

    if (batchDiff.keyDiff) {
      const kd = batchDiff.keyDiff;
      lines.push('');
      lines.push(theme.bold(`Diff por Chave (${kd.keyColumns.join(', ')})`));
      lines.push(
        `${theme.green(`+${formatInt(kd.insertedCount)} inserida(s)`)} · ${theme.red(`-${formatInt(kd.removedCount)} removida(s)`)} · ${theme.yellow(`~${formatInt(kd.modifiedCount)} modificada(s)`)} · ${theme.dim(`=${formatInt(kd.unchangedCount)} inalterada(s)`)}`
      );
      if (kd.sourceHasDuplicateKeys || kd.targetHasDuplicateKeys) {
        lines.push(
          theme.yellow(
            `Aviso: chaves duplicadas detectadas (origem: ${kd.sourceDuplicateKeyGroups} grupo(s), destino: ${kd.targetDuplicateKeyGroups} grupo(s)).`
          )
        );
      }

      if (kd.columnChangeStats.length > 0) {
        lines.push('');
        lines.push(theme.bold('Colunas com Mais Alterações'));
        lines.push(
          renderSimpleTable(
            [
              { header: 'Coluna' },
              { header: 'Linhas Alteradas', align: 'right' },
              { header: '% Corresp.', align: 'right' },
            ],
            kd.columnChangeStats.map((s) => [
              s.columnName,
              formatInt(s.changedRowCount),
              formatPct(s.changedRatio),
            ]),
            theme
          )
        );
      }

      if (!redact && kd.modifiedSamples.length > 0) {
        lines.push('');
        lines.push(theme.bold('Amostra de Registros Modificados (Antes → Depois)'));
        for (const sample of kd.modifiedSamples.slice(0, 5)) {
          const keyStr = Object.entries(sample.keyValues)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(', ');
          const diffStr = sample.changes
            .slice(0, 4)
            .map((ch) => `${ch.columnName}: ${String(ch.before)} → ${String(ch.after)}`)
            .join(' | ');
          lines.push(`  • ${theme.cyan(keyStr)}: ${diffStr}`);
        }
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function renderTemporalTerminal(
  report: TemporalCompletenessReport,
  displayLabel: string,
  redact: boolean,
  theme: TerminalTheme,
  gateReasons?: string[]
): string {
  const lines: string[] = [];
  lines.push(
    renderHeader(
      `Completude Temporal — ${report.tableName}.${report.dateColumn}`,
      `Fonte: ${displayLabel} · Granularidade: ${report.granularity}${report.granularityAutoInferred ? ' (auto)' : ''} · ${report.executionTimeMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  lines.push(`Status:        ${formatSeverityBadge(report.overallStatus, theme)}`);
  lines.push(
    `Cobertura:     ${theme.bold(`${report.coveragePct}%`)} (${formatInt(report.presentBucketCount)}/${formatInt(report.expectedBucketCount)} períodos · ${formatInt(report.missingBucketCount)} buraco(s))`
  );
  lines.push(
    `Intervalo:     ${report.minValidDate ?? '—'} → ${report.maxValidDate ?? '—'}`
  );
  lines.push(
    `Freshness Lag: ${
      report.freshnessLagDays !== null
        ? `${report.freshnessLagDays} dia(s) (${formatInt(report.freshnessLagHours ?? 0)} h)`
        : '—'
    }`
  );
  lines.push(
    `Anomalias:     ${formatInt(report.futureDateCount)} futura(s) · ${formatInt(report.sentinelTotalCount)} sentinela(s) · ${formatInt(report.nullDateCount)} nula(s) · ${formatInt(report.unparseableDateCount)} inválidas · ${report.volumeAnomalies.length} de volume`
  );
  lines.push('');

  if (report.gaps.length > 0) {
    lines.push(theme.bold('Lacunas Temporais (Gaps)'));
    lines.push(
      renderSimpleTable(
        [
          { header: 'Início' },
          { header: 'Fim' },
          { header: 'Períodos Ausentes', align: 'right' },
        ],
        report.gaps
          .slice(0, 20)
          .map((g) => [g.startBucket, g.endBucket, formatInt(g.missingBucketCount)]),
        theme
      )
    );
    lines.push('');
  }

  if (report.sentinelDates.length > 0) {
    lines.push(theme.bold('Datas Sentinela / Epoch'));
    lines.push(
      renderSimpleTable(
        [
          { header: 'Data' },
          { header: 'Linhas', align: 'right' },
          { header: 'Motivo' },
        ],
        report.sentinelDates.map((s) => [s.dateLabel, formatInt(s.rowCount), s.reason]),
        theme
      )
    );
    lines.push('');
  }

  if (report.volumeAnomalies.length > 0) {
    lines.push(
      theme.bold(`Anomalias de Volume (mediana = ${report.medianBucketVolume} linhas/período)`)
    );
    lines.push(
      renderSimpleTable(
        [
          { header: 'Período' },
          { header: 'Tipo' },
          { header: 'Linhas', align: 'right' },
          { header: 'Razão vs Mediana', align: 'right' },
        ],
        report.volumeAnomalies
          .slice(0, 15)
          .map((v) => [
            v.bucketLabel,
            v.kind === 'volume_drop' ? theme.yellow('Queda') : theme.cyan('Pico'),
            formatInt(v.rowCount),
            `${v.ratioToMedian}×`,
          ]),
        theme
      )
    );
    lines.push('');
  }

  if (report.groupCoverages.length > 0) {
    lines.push(theme.bold(`Cobertura por Grupo (${report.groupByColumn})`));
    lines.push(
      renderSimpleTable(
        [
          { header: 'Grupo' },
          { header: 'Linhas', align: 'right' },
          { header: 'Presentes', align: 'right' },
          { header: 'Ausentes', align: 'right' },
          { header: 'Cobertura', align: 'right' },
        ],
        report.groupCoverages.map((g) => [
          g.groupValue,
          formatInt(g.rowCount),
          `${g.presentBuckets}/${g.expectedBuckets}`,
          formatInt(g.missingBuckets),
          `${g.coveragePct}%`,
        ]),
        theme
      )
    );
    lines.push('');
  }

  appendGateReasons(lines, gateReasons, theme);
  return lines.join('\n');
}

export function renderScd2Terminal(
  report: Scd2AuditReport,
  displayLabel: string,
  redact: boolean,
  theme: TerminalTheme
): string {
  const lines: string[] = [];
  lines.push(
    renderHeader(
      `Integridade SCD Tipo 2 — ${report.tableName}`,
      `Fonte: ${displayLabel} · Chave: (${report.config.businessKeyColumns.join(', ')}) · Vigência: ${report.config.validFromColumn} → ${report.config.validToColumn} · ${report.executionTimeMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  lines.push(`Status:       ${formatSeverityBadge(report.overallStatus, theme)}`);
  lines.push(
    `Resumo:       ${formatInt(report.totalRows)} versões · ${formatInt(report.distinctEntityCount)} entidades · ${formatInt(report.activeRecordCount)} vigentes · convenção=${report.config.intervalConvention} · openEnd=${report.config.openEndMode}`
  );
  lines.push('');

  lines.push(theme.bold('Checagens Determinísticas (LEAD/LAG)'));
  lines.push(
    renderSimpleTable(
      [
        { header: 'Status' },
        { header: 'Checagem' },
        { header: 'Violações', align: 'right' },
        { header: 'Entidades', align: 'right' },
        { header: 'Detalhe', maxWidth: 64 },
      ],
      report.checks.map((c) => [
        formatSeverityBadge(c.severity, theme),
        c.title,
        formatInt(c.violationCount),
        formatInt(c.affectedEntityCount),
        truncateText(c.detail, 64),
      ]),
      theme
    )
  );
  lines.push('');

  if (!redact && report.brokenEntitySamples.length > 0) {
    lines.push(theme.bold('Amostra de Entidades Quebradas (Timeline)'));
    for (const ent of report.brokenEntitySamples.slice(0, 5)) {
      lines.push(
        `  • ${theme.cyan(ent.businessKeyDisplay)} (${ent.versionCount} versões · ${ent.issues.join(', ')})`
      );
      for (const v of ent.versions.slice(0, 4)) {
        lines.push(
          `      [${v.validFrom ?? 'NULL'} → ${v.validTo ?? 'OPEN'}]${v.issues.length > 0 ? ` ${theme.red(v.issues.join(', '))}` : ''}`
        );
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function renderCheckTerminal(
  summary: DqContractExecutionSummary,
  displayLabel: string,
  redact: boolean,
  theme: TerminalTheme
): string {
  const lines: string[] = [];
  lines.push(
    renderHeader(
      `Contrato de Data Quality — ${summary.targetTable}`,
      `Fonte: ${displayLabel} · ${summary.totalRules} regra(s) · ${summary.totalExecutionMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  lines.push(
    `Status Geral: ${formatSeverityBadge(summary.overallStatus, theme)} (${theme.green(`${summary.passedCount} pass`)} · ${theme.yellow(`${summary.warnedCount} warn`)} · ${theme.red(`${summary.failedCount} fail`)} · ${theme.red(`${summary.errorCount} error`)})`
  );
  lines.push('');

  lines.push(
    renderSimpleTable(
      [
        { header: 'Status' },
        { header: 'Regra', maxWidth: 38 },
        { header: 'Tipo' },
        { header: 'Coluna' },
        { header: 'Falhas', align: 'right' },
        { header: 'Tempo', align: 'right' },
      ],
      summary.results.map((r) => [
        formatSeverityBadge(r.status, theme),
        r.ruleName,
        r.ruleType,
        r.columnName ?? '—',
        formatInt(r.failingRowCount),
        `${r.executionTimeMs.toFixed(1)} ms`,
      ]),
      theme
    )
  );
  lines.push('');

  const errored = summary.results.filter((r) => r.status === 'error' && r.errorMessage);
  if (errored.length > 0) {
    lines.push(theme.bold(theme.red('Erros de Execução em Regras')));
    for (const r of errored) {
      lines.push(`  • ${r.ruleName}: ${r.errorMessage}`);
    }
    lines.push('');
  }

  if (!redact) {
    const failing = summary.results.filter(
      (r) => r.failingRowCount > 0 && r.sampleFailingRows.length > 0
    );
    if (failing.length > 0) {
      lines.push(theme.bold('Amostra de Linhas Reprovadas'));
      for (const r of failing.slice(0, 5)) {
        lines.push(`  • ${theme.yellow(r.ruleName)} (${formatInt(r.failingRowCount)} falha(s)):`);
        for (const row of r.sampleFailingRows.slice(0, 3)) {
          lines.push(`      ${truncateText(JSON.stringify(row), 110)}`);
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

const DBT_SEV_ORDER: Record<'fail' | 'warn' | 'info', number> = {
  fail: 0,
  warn: 1,
  info: 2,
};

export function renderDbtTerminal(
  graph: DbtProjectGraph,
  audit: DbtProjectAuditReport,
  layerFilter: string,
  redact: boolean,
  theme: TerminalTheme,
  gateReasons?: string[]
): string {
  const lines: string[] = [];
  const manifestTag = graph.loadedFromManifest ? ' · manifest.json detectado' : '';
  lines.push(
    renderHeader(
      `Auditoria de Projeto dbt — ${graph.projectName}`,
      `Raiz: ${graph.rootLabel}${manifestTag} · ${audit.executionTimeMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  lines.push(`Score dbt:    ${renderScoreBar(audit.score, theme)}`);
  lines.push(
    `Inventário:   ${graph.stats.totalModels} modelos · ${graph.stats.totalSources} sources · ${graph.stats.totalSnapshots} snapshots · ${graph.stats.totalSeeds} seeds · ${graph.stats.totalExposures} exposures`
  );
  lines.push(
    `Governança:   ${graph.stats.documentedModels}/${graph.stats.totalModels} documentados · ${graph.stats.testedModels}/${graph.stats.totalModels} testados`
  );
  lines.push(
    `Achados:      ${theme.red(`${audit.counts.fail} crítico(s)`)} · ${theme.yellow(`${audit.counts.warn} alerta(s)`)} · ${theme.cyan(`${audit.counts.info} info`)}${
      layerFilter !== 'all' ? ` (filtro camada=${layerFilter})` : ''
    }`
  );
  lines.push('');

  if (audit.findings.length === 0) {
    lines.push(theme.green('Nenhum anti-pattern detectado pelas 8 regras de projeto dbt.'));
    lines.push('');
    appendGateReasons(lines, gateReasons, theme);
    return lines.join('\n');
  }

  const sortedFindings = [...audit.findings].sort(
    (a, b) => DBT_SEV_ORDER[a.severity] - DBT_SEV_ORDER[b.severity]
  );

  lines.push(theme.bold('Achados de Auditoria dbt'));
  lines.push(
    renderSimpleTable(
      [
        { header: 'Sev' },
        { header: 'Regra' },
        { header: 'Diagnóstico', maxWidth: 46 },
        { header: 'Recomendação', maxWidth: 58 },
      ],
      sortedFindings.map((f) => [
        formatSeverityBadge(f.severity, theme),
        f.ruleId,
        truncateText(f.title, 46),
        truncateText(f.recommendation, 58),
      ]),
      theme
    )
  );
  lines.push('');
  appendGateReasons(lines, gateReasons, theme);

  return lines.join('\n');
}

export function renderLintTerminal(
  sqlLint: SqlLintReport,
  joinAnalysis: JoinStepAnalysis | undefined,
  targetLabel: string,
  redact: boolean,
  theme: TerminalTheme
): string {
  const lines: string[] = [];
  const modeTag =
    sqlLint.runtimeChecksExecuted > 0 || joinAnalysis
      ? `Runtime DuckDB (${sqlLint.runtimeChecksExecuted} check(s) NOT IN)`
      : 'Estático (sem DuckDB)';

  lines.push(
    renderHeader(
      `Linter SQL${joinAnalysis ? ' & Explosão de JOINs' : ''}`,
      `Alvo: ${targetLabel} · Modo: ${modeTag} · ${sqlLint.executionTimeMs.toFixed(0)} ms`,
      redact,
      theme
    )
  );

  if (sqlLint.findings.length === 0) {
    lines.push(theme.green('Nenhum anti-pattern SQL detectado pelas 6 regras do DataAudit.'));
  } else {
    lines.push(theme.bold(`Anti-Patterns SQL (${sqlLint.findings.length})`));
    lines.push(
      renderSimpleTable(
        [
          { header: 'Sev' },
          { header: 'Linha', align: 'right' },
          { header: 'Regra' },
          { header: 'Diagnóstico', maxWidth: 44 },
          { header: 'Correção Sugerida', maxWidth: 54 },
        ],
        sqlLint.findings.map((f) => [
          formatSeverityBadge(f.severity, theme),
          f.lineNumber ? String(f.lineNumber) : '—',
          f.ruleId,
          truncateText(f.runtimeEvidence ? `${f.title} (${f.runtimeEvidence})` : f.title, 44),
          truncateText(f.suggestedFix, 54),
        ]),
        theme
      )
    );
  }
  lines.push('');

  if (joinAnalysis) {
    lines.push(theme.bold('Cascata de Explosão de JOINs'));
    lines.push(
      `Tabela Base:  ${joinAnalysis.baseTable} (${formatInt(joinAnalysis.baseRowCount)} linhas) → Final: ${formatInt(joinAnalysis.finalRowCount)} linhas (${joinAnalysis.overallExpansionFactor}×)`
    );
    lines.push(
      `Diagnóstico:  Fan-out: ${joinAnalysis.hasFanout ? theme.red('SIM') : theme.green('Não')} · Chasm Trap: ${joinAnalysis.hasPotentialChasmTrap ? theme.red('SIM') : theme.green('Não')}`
    );
    lines.push('');
    lines.push(
      renderSimpleTable(
        [
          { header: '#', align: 'right' },
          { header: 'Operação', maxWidth: 34 },
          { header: 'Antes', align: 'right' },
          { header: 'Depois', align: 'right' },
          { header: 'Delta', align: 'right' },
          { header: 'Sev' },
        ],
        joinAnalysis.steps.map((s) => [
          String(s.stepIndex),
          truncateText(s.label, 34),
          formatInt(s.rowCountBefore),
          formatInt(s.rowCountAfter),
          `${s.rowDelta >= 0 ? '+' : ''}${formatInt(s.rowDelta)} (${s.deltaPercent}%)`,
          formatSeverityBadge(s.severity, theme),
        ]),
        theme
      )
    );
    lines.push('');
  }

  return lines.join('\n');
}
