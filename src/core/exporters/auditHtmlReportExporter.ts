import type { AuditReportExportInput } from './auditReportExporter';

function esc(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function severityBadge(sev: string): string {
  const upper = sev.toUpperCase();
  const dot =
    upper === 'FAIL' || upper === 'ERROR'
      ? 'dot-danger'
      : upper === 'WARN' || upper === 'WARNING'
        ? 'dot-warn'
        : upper === 'PASS' || upper === 'OK'
          ? 'dot-ok'
          : 'dot-info';
  return `<span class="badge"><span class="dot ${dot}"></span>${esc(upper)}</span>`;
}

/**
 * Gera um Relatório de Auditoria em HTML autônomo 100% offline (visual Precision Studio Dark/Light
 * + folha de estilo `@media print` otimizada para impressão limpa em PDF A4).
 *
 * Honra estritamente `input.options.redactRowSamples` (padrão LGPD Metadata-Only: 0 linhas brutas / 0 PII).
 */
export function exportAuditReportToHtml(input: AuditReportExportInput): string {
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
  const generatedAt = new Date().toLocaleString('pt-BR');
  const title =
    options.title ??
    (tableReport
      ? `Relatório de Auditoria — ${tableReport.tableName}`
      : dqSummary
        ? `Relatório de Contrato DQ — ${dqSummary.targetTable}`
        : schemaDrift
          ? `Relatório de Diff — ${schemaDrift.sourceTable} → ${schemaDrift.targetTable}`
          : reconciliation
            ? 'Relatório de Reconciliação de Camadas'
            : temporalReport
              ? `Relatório de Completude Temporal — ${temporalReport.tableName}`
              : scd2Report
                ? `Relatório SCD Tipo 2 — ${scd2Report.tableName}`
                : schemaModelLint
                  ? 'Relatório de Modelagem ER / Star Schema'
                  : dbtAudit
                    ? `Relatório Projeto dbt — ${dbtProject?.projectName ?? 'dbt'}`
                    : 'Relatório de Auditoria DataAudit');

  const sections: string[] = [];

  // 1) Raio-X da Tabela
  if (tableReport) {
    const piiCols = new Set(tableReport.piiScan.findings.map((f) => f.columnName.toLowerCase()));
    const kpiHtml = `
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi-lbl">Score de Saúde</div><div class="kpi-val">${tableReport.healthScore}/100</div></div>
        <div class="kpi"><div class="kpi-lbl">Linhas × Colunas</div><div class="kpi-val">${tableReport.profiling.rowCount.toLocaleString('pt-BR')} × ${tableReport.profiling.columnCount}</div></div>
        <div class="kpi"><div class="kpi-lbl">Críticos / Alertas</div><div class="kpi-val">${tableReport.counts.fail} / ${tableReport.counts.warn}</div></div>
        <div class="kpi"><div class="kpi-lbl">Colunas PII</div><div class="kpi-val">${tableReport.piiScan.findings.length}</div></div>
        <div class="kpi"><div class="kpi-lbl">PKs Confirmadas</div><div class="kpi-val">${tableReport.grainDiscovery.confirmedKeys.length}</div></div>
      </div>`;

    const highlightsHtml =
      tableReport.highlights.length > 0
        ? `<h3>Diagnósticos Priorizados (${tableReport.highlights.length})</h3>
           <table>
             <thead><tr><th>Severidade</th><th>Categoria</th><th>Achado</th><th>Detalhe</th></tr></thead>
             <tbody>
               ${tableReport.highlights
                 .map(
                   (h) => `<tr>
                     <td>${severityBadge(h.severity)}</td>
                     <td><code>${esc(h.category)}</code></td>
                     <td><strong>${esc(h.title)}</strong></td>
                     <td>${esc(redact ? h.detail.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[REDACTED_PII]').replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_PII]') : h.detail)}</td>
                   </tr>`
                 )
                 .join('')}
             </tbody>
           </table>`
        : `<p class="muted">Nenhum problema crítico ou alerta detectado nesta tabela.</p>`;

    const columnsHtml = `
      <h3>Perfil das Colunas (${tableReport.profiling.columns.length})</h3>
      <table>
        <thead><tr><th>Coluna</th><th>Tipo DuckDB</th><th>Nulos (%)</th><th>Distintos</th><th>Min</th><th>Max</th><th>PII</th></tr></thead>
        <tbody>
          ${tableReport.profiling.columns
            .map((c) => {
              const isPii = piiCols.has(c.columnName.toLowerCase());
              const minVal =
                redact && (isPii || c.logicalType === 'string')
                  ? isPii
                    ? '[REDACTED_PII]'
                    : '—'
                  : c.minValue ?? '—';
              const maxVal =
                redact && (isPii || c.logicalType === 'string')
                  ? isPii
                    ? '[REDACTED_PII]'
                    : '—'
                  : c.maxValue ?? '—';
              return `<tr>
                <td><code>${esc(c.columnName)}</code></td>
                <td><code>${esc(c.duckdbType)}</code></td>
                <td class="num">${c.nullPercentage.toFixed(1)}%</td>
                <td class="num">${c.distinctCount.toLocaleString('pt-BR')}</td>
                <td class="mono">${esc(minVal)}</td>
                <td class="mono">${esc(maxVal)}</td>
                <td>${isPii ? severityBadge('FAIL') : '<span class="muted">—</span>'}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;

    const piiHtml =
      tableReport.piiScan.findings.length > 0
        ? `<h3>Scanner PII / LGPD (${tableReport.piiScan.findings.length})</h3>
           <table>
             <thead><tr><th>Coluna</th><th>Tipo PII</th><th>Categoria LGPD</th><th>Amostra</th><th>Mascaramento Recomendado</th></tr></thead>
             <tbody>
               ${tableReport.piiScan.findings
                 .map(
                   (f) => `<tr>
                     <td><code>${esc(f.columnName)}</code></td>
                     <td><strong>${esc(f.piiType.toUpperCase())}</strong></td>
                     <td>${esc(f.lgpdCategory)} (${(f.matchRatio * 100).toFixed(0)}%)</td>
                     <td><code>${esc(redact ? '[REDACTED]' : f.redactedSample ?? '—')}</code></td>
                     <td><code>${esc(f.recommendedMasking)}</code></td>
                   </tr>`
                 )
                 .join('')}
             </tbody>
           </table>`
        : '';

    sections.push(`
      <section>
        <h2>Raio-X da Tabela: <code>${esc(tableReport.tableName)}</code></h2>
        ${kpiHtml}
        ${highlightsHtml}
        ${columnsHtml}
        ${piiHtml}
      </section>`);
  }

  // 2) Contratos DQ
  if (dqSummary) {
    sections.push(`
      <section>
        <h2>Contratos de Data Quality: <code>${esc(dqSummary.targetTable)}</code></h2>
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-lbl">Regras Aprovadas</div><div class="kpi-val">${dqSummary.passedCount}/${dqSummary.totalRules}</div></div>
          <div class="kpi"><div class="kpi-lbl">Falhas</div><div class="kpi-val">${dqSummary.failedCount}</div></div>
          <div class="kpi"><div class="kpi-lbl">Alertas</div><div class="kpi-val">${dqSummary.warnedCount}</div></div>
        </div>
        <table>
          <thead><tr><th>Status</th><th>Regra</th><th>Tipo</th><th>Coluna</th><th>Linhas Violadoras</th></tr></thead>
          <tbody>
            ${dqSummary.results
              .map(
                (r) => `<tr>
                  <td>${severityBadge(r.status)}</td>
                  <td><strong>${esc(r.ruleName)}</strong></td>
                  <td><code>${esc(r.ruleType)}</code></td>
                  <td><code>${esc(r.columnName ?? '—')}</code></td>
                  <td class="num">${r.failingRowCount.toLocaleString('pt-BR')}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  // 3) JOINs & SQL Linter
  if (joinAnalysis) {
    sections.push(`
      <section>
        <h2>Análise de Explosão de JOINs</h2>
        <p>Base: <strong>${joinAnalysis.baseRowCount.toLocaleString('pt-BR')}</strong> linhas → Final: <strong>${joinAnalysis.finalRowCount.toLocaleString('pt-BR')}</strong> linhas (fator <strong>${joinAnalysis.overallExpansionFactor}×</strong>).</p>
        <table>
          <thead><tr><th>Etapa</th><th>JOIN</th><th>Operação</th><th>Antes</th><th>Depois</th><th>Delta</th><th>Severidade</th></tr></thead>
          <tbody>
            ${joinAnalysis.steps
              .map(
                (s) => `<tr>
                  <td class="num">#${s.stepIndex}</td>
                  <td><code>${esc(s.joinType)}</code></td>
                  <td><code>${esc(s.label)}</code></td>
                  <td class="num">${s.rowCountBefore.toLocaleString('pt-BR')}</td>
                  <td class="num">${s.rowCountAfter.toLocaleString('pt-BR')}</td>
                  <td class="num">${s.rowDelta >= 0 ? '+' : ''}${s.rowDelta.toLocaleString('pt-BR')} (${s.deltaPercent}%)</td>
                  <td>${severityBadge(s.severity)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  if (sqlLint && sqlLint.findings.length > 0) {
    sections.push(`
      <section>
        <h2>SQL Anti-Pattern Linter (${sqlLint.findings.length})</h2>
        <table>
          <thead><tr><th>Severidade</th><th>Regra</th><th>Título</th><th>Correção Recomendada</th></tr></thead>
          <tbody>
            ${sqlLint.findings
              .map(
                (f) => `<tr>
                  <td>${severityBadge(f.severity)}</td>
                  <td><code>${esc(f.ruleId)}</code></td>
                  <td><strong>${esc(f.title)}</strong></td>
                  <td>${esc(f.suggestedFix)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  // 4) Schema Drift / Batch Diff / Reconciliação
  if (schemaDrift) {
    const breakingCount = schemaDrift.columns.filter((c) => c.isBreaking).length;
    const nonBreakingCount = schemaDrift.columns.filter(
      (c) => !c.isBreaking && c.kind !== 'unchanged'
    ).length;
    sections.push(`
      <section>
        <h2>Schema Drift: <code>${esc(schemaDrift.sourceTable)}</code> → <code>${esc(schemaDrift.targetTable)}</code></h2>
        <p>Mudanças breaking: <strong>${breakingCount}</strong> · Não-breaking: <strong>${nonBreakingCount}</strong></p>
        <table>
          <thead><tr><th>Coluna</th><th>Tipo Origem</th><th>Tipo Destino</th><th>Classificação</th><th>Breaking</th></tr></thead>
          <tbody>
            ${schemaDrift.columns
              .map(
                (c) => `<tr>
                  <td><code>${esc(c.columnName)}</code></td>
                  <td><code>${esc(c.sourceType ?? '—')}</code></td>
                  <td><code>${esc(c.targetType ?? '—')}</code></td>
                  <td><code>${esc(c.kind)}</code></td>
                  <td>${severityBadge(c.isBreaking ? 'fail' : c.kind === 'unchanged' ? 'pass' : 'warn')}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  if (batchDiff) {
    sections.push(`
      <section>
        <h2>Batch Diff (${batchDiff.keyDiff ? `Chave: ${esc(batchDiff.keyDiff.keyColumns.join(', '))}` : 'EXCEPT ALL'})</h2>
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-lbl">Linhas Origem</div><div class="kpi-val">${batchDiff.sourceRowCount.toLocaleString('pt-BR')}</div></div>
          <div class="kpi"><div class="kpi-lbl">Linhas Destino</div><div class="kpi-val">${batchDiff.targetRowCount.toLocaleString('pt-BR')}</div></div>
          <div class="kpi"><div class="kpi-lbl">Só na Origem</div><div class="kpi-val">${batchDiff.onlyInSourceCount.toLocaleString('pt-BR')}</div></div>
          <div class="kpi"><div class="kpi-lbl">Só no Destino</div><div class="kpi-val">${batchDiff.onlyInTargetCount.toLocaleString('pt-BR')}</div></div>
        </div>
      </section>`);
  }

  if (reconciliation) {
    sections.push(`
      <section>
        <h2>Reconciliação de Camadas (${severityBadge(reconciliation.overallStatus)})</h2>
        <table>
          <thead><tr><th>Estágio</th><th>Tabela</th><th>Linhas</th></tr></thead>
          <tbody>
            ${reconciliation.stages
              .map(
                (st) => `<tr>
                  <td><strong>${esc(st.stageName)}</strong></td>
                  <td><code>${esc(st.tableName)}</code></td>
                  <td class="num">${st.rowCount.toLocaleString('pt-BR')}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  // 5) Temporal & SCD2
  if (temporalReport) {
    sections.push(`
      <section>
        <h2>Completude Temporal: <code>${esc(temporalReport.tableName)}.${esc(temporalReport.dateColumn)}</code></h2>
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-lbl">Cobertura</div><div class="kpi-val">${temporalReport.coveragePct}%</div></div>
          <div class="kpi"><div class="kpi-lbl">Gaps</div><div class="kpi-val">${temporalReport.missingBucketCount}</div></div>
          <div class="kpi"><div class="kpi-lbl">Anomalias Volume</div><div class="kpi-val">${temporalReport.volumeAnomalies.length}</div></div>
          <div class="kpi"><div class="kpi-lbl">Datas Sentinela/Futuras</div><div class="kpi-val">${temporalReport.sentinelTotalCount + temporalReport.futureDateCount}</div></div>
        </div>
      </section>`);
  }

  if (scd2Report) {
    sections.push(`
      <section>
        <h2>Integridade SCD Tipo 2: <code>${esc(scd2Report.tableName)}</code></h2>
        <p>Entidades únicas: <strong>${scd2Report.distinctEntityCount.toLocaleString('pt-BR')}</strong> · Versões totais: <strong>${scd2Report.totalRows.toLocaleString('pt-BR')}</strong> · Ativas: <strong>${scd2Report.activeRecordCount.toLocaleString('pt-BR')}</strong></p>
        <table>
          <thead><tr><th>Checagem</th><th>Severidade</th><th>Violações</th><th>Detalhe</th></tr></thead>
          <tbody>
            ${scd2Report.checks
              .map(
                (ch) => `<tr>
                  <td><strong>${esc(ch.title)}</strong></td>
                  <td>${severityBadge(ch.severity)}</td>
                  <td class="num">${ch.violationCount.toLocaleString('pt-BR')}</td>
                  <td>${esc(ch.detail)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  // 6) ER / Star Schema
  if (schemaModelLint) {
    sections.push(`
      <section>
        <h2>Modelagem ER / Star Schema (Score ${schemaModelLint.score}/100)</h2>
        ${
          schemaModel
            ? `<p>Tabelas: <strong>${schemaModel.tables.length}</strong> · Relacionamentos FK: <strong>${schemaModel.relationships.length}</strong></p>`
            : ''
        }
        <table>
          <thead><tr><th>Severidade</th><th>Regra</th><th>Título</th><th>Recomendação</th></tr></thead>
          <tbody>
            ${schemaModelLint.findings
              .map(
                (f) => `<tr>
                  <td>${severityBadge(f.severity)}</td>
                  <td><code>${esc(f.ruleId)}</code></td>
                  <td><strong>${esc(f.title)}</strong></td>
                  <td>${esc(f.recommendation)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  // 7) Projeto dbt
  if (dbtAudit) {
    const nodeNameById = new Map((dbtProject?.nodes ?? []).map((n) => [n.id, n.name]));
    sections.push(`
      <section>
        <h2>Auditoria Projeto dbt: <code>${esc(dbtProject?.projectName ?? 'dbt')}</code> (Score ${dbtAudit.score}/100)</h2>
        <table>
          <thead><tr><th>Severidade</th><th>Regra</th><th>Modelos</th><th>Título</th><th>Recomendação</th></tr></thead>
          <tbody>
            ${dbtAudit.findings
              .map(
                (f) => `<tr>
                  <td>${severityBadge(f.severity)}</td>
                  <td><code>${esc(f.ruleId)}</code></td>
                  <td><code>${esc(f.affectedNodeIds.map((id) => nodeNameById.get(id) ?? id).join(', ') || '—')}</code></td>
                  <td><strong>${esc(f.title)}</strong></td>
                  <td>${esc(f.recommendation)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>`);
  }

  return `<!doctype html>
<html lang="pt-BR" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)} — DataAudit</title>
  <style>
    :root, :root[data-theme="light"] {
      --bg: #F5F7FA; --surface: #FFFFFF; --elev: #ECEFF4; --border: #DCE2EC;
      --ink: #0F172A; --ink2: #475569; --muted: #64748B;
      --ok: #059669; --info: #0284C7; --warn: #B45309; --danger: #DC2626;
    }
    :root[data-theme="dark"] {
      --bg: #0A0C10; --surface: #111319; --elev: #1A1E27; --border: #232733;
      --ink: #F1F4F9; --ink2: #98A2B8; --muted: #667085;
      --ok: #34D399; --info: #38BDF8; --warn: #FBBF24; --danger: #F87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 28px 20px 60px; background: var(--bg); color: var(--ink);
      font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
      font-size: 13px; line-height: 1.55;
    }
    .wrap { max-width: 1020px; margin: 0 auto; }
    header {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      padding: 20px 24px; margin-bottom: 20px;
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 14px;
    }
    h1 { margin: 0 0 6px; font-size: 20px; letter-spacing: -0.02em; }
    h2 { margin: 0 0 12px; font-size: 15px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
    h3 { margin: 18px 0 8px; font-size: 13px; color: var(--ink2); text-transform: uppercase; letter-spacing: 0.04em; }
    p { margin: 6px 0 12px; color: var(--ink2); }
    .meta { font-size: 11.5px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 12px; }
    .actions { display: flex; gap: 8px; }
    .btn {
      padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--elev); color: var(--ink); font-size: 12px; font-weight: 500; cursor: pointer;
    }
    .privacy-banner {
      background: var(--surface); border: 1px solid var(--border); border-left: 3px solid var(--ok);
      border-radius: 8px; padding: 10px 14px; margin-bottom: 18px; font-size: 12px; color: var(--ink2);
    }
    section {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      padding: 18px 22px; margin-bottom: 16px; page-break-inside: avoid;
    }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .kpi { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
    .kpi-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-family: ui-monospace, Consolas, monospace; }
    .kpi-val { font-size: 17px; font-weight: 700; margin-top: 2px; font-family: ui-monospace, Consolas, monospace; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
    th, td { text-align: left; padding: 7px 9px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); background: var(--elev); }
    code, .mono { font-family: "JetBrains Mono", Consolas, ui-monospace, monospace; font-size: 11px; }
    code { background: var(--elev); padding: 1px 5px; border-radius: 4px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; font-family: ui-monospace, Consolas, monospace; }
    .muted { color: var(--muted); }
    .badge {
      display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px; border-radius: 5px;
      border: 1px solid var(--border); background: var(--elev); font-family: ui-monospace, Consolas, monospace;
      font-size: 10px; font-weight: 600; white-space: nowrap;
    }
    .dot { width: 6px; height: 6px; border-radius: 999px; display: inline-block; }
    .dot-ok { background: var(--ok); } .dot-info { background: var(--info); }
    .dot-warn { background: var(--warn); } .dot-danger { background: var(--danger); }
    footer { text-align: center; font-size: 11px; color: var(--muted); margin-top: 24px; }
    @media print {
      :root, :root[data-theme="dark"] {
        --bg: #FFFFFF; --surface: #FFFFFF; --elev: #F1F5F9; --border: #CBD5E1;
        --ink: #0F172A; --ink2: #334155; --muted: #64748B;
      }
      body { padding: 0; background: #FFFFFF; }
      .actions { display: none !important; }
      section, header { box-shadow: none; break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>${esc(title)}</h1>
        <div class="meta">
          <span><strong>DataAudit</strong> · Relatório Autônomo Offline</span>
          <span>Gerado em: ${esc(generatedAt)}</span>
          <span>Privacidade: <strong>${redact ? 'Metadata-Only (LGPD Safe)' : 'Completo (com amostras)'}</strong></span>
        </div>
      </div>
      <div class="actions">
        <button class="btn" type="button" onclick="document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'">Alternar Tema</button>
        <button class="btn" type="button" onclick="window.print()">Imprimir / PDF</button>
      </div>
    </header>

    ${
      redact
        ? `<div class="privacy-banner"><strong>Proteção LGPD Ativa (Metadata-Only):</strong> Nenhuma linha bruta de dados reais ou valor sensível (PII) foi incluído neste relatório.</div>`
        : ''
    }

    ${sections.join('\n') || '<section><p class="muted">Nenhum resultado de auditoria fornecido.</p></section>'}

    <footer>Gerado localmente pelo DataAudit — Auditoria determinística de dados sobre DuckDB.</footer>
  </div>
</body>
</html>`;
}
