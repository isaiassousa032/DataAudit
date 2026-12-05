import { useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  Bot,
  CheckCircle2,
  Download,
  GitMerge,
  Play,
  ShieldAlert,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import { SplitWorkspace } from '@/app/layout/SplitWorkspace';
import { useAuditStore } from '@/app/store/useAuditStore';
import { analyzeJoinSteps, lintSqlQuery } from '@/core/audit';
import { formatCellDisplay, getDataEngine } from '@/core/engine';
import { exportAuditReportToMarkdown, saveExportedTextFile } from '@/core/exporters';
import type { JoinStepAnalysis, SqlLintReport } from '@/core/types';
import { SqlEditor } from '@/features/sql-workbench';
import { Badge, Button } from '@/shared/ui';

const DEMO_JOIN_PRESETS = [
  {
    id: 'chasm',
    label: 'Chasm Trap (3 tabelas)',
    sql: `SELECT
  o.order_id,
  SUM(o.order_total) AS inflated_revenue,
  SUM(p.amount) AS duplicated_payments
FROM demo_orders o
LEFT JOIN demo_payments p ON o.order_id = p.order_id
LEFT JOIN demo_shipments s ON o.order_id = s.order_id
GROUP BY o.order_id;`,
  },
  {
    id: 'antipatterns',
    label: '6 Anti-Patterns (NOT IN + NULL)',
    sql: `SELECT DISTINCT ON (o.status) *,
  SUM(o.order_total) / SUM(p.amount) AS rev_ratio,
  AVG(p.avg_ticket) AS mean_of_means
FROM demo_orders o
LEFT JOIN demo_payments p ON o.order_id = p.order_id
WHERE p.method = 'CARD'
  AND o.order_id NOT IN (SELECT blocked_order_id FROM demo_blacklist);`,
  },
  {
    id: 'safe_cte',
    label: 'CTE Segura (Sem Fan-out)',
    sql: `WITH pay_agg AS (
  SELECT order_id, SUM(amount) AS paid_amount
  FROM demo_payments
  GROUP BY order_id
),
ship_agg AS (
  SELECT order_id, COUNT(*) AS shipment_count
  FROM demo_shipments
  GROUP BY order_id
)
SELECT
  o.order_id,
  o.order_total,
  COALESCE(p.paid_amount, 0) AS paid_amount,
  COALESCE(s.shipment_count, 0) AS shipment_count,
  o.order_total / NULLIF(p.paid_amount, 0) AS coverage_ratio
FROM demo_orders o
LEFT JOIN pay_agg p ON o.order_id = p.order_id
LEFT JOIN ship_agg s ON o.order_id = s.order_id
ORDER BY o.order_id ASC;`,
  },
];

export function JoinAuditWorkspace() {
  const {
    tables,
    preferences,
    joinAuditSql,
    setJoinAuditSql,
    workbenchSql,
    refreshCatalog,
    openInvestigationSql,
    openAiWithPrompt,
  } = useAuditStore();

  const [running, setRunning] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [joinReport, setJoinReport] = useState<JoinStepAnalysis | null>(null);
  const [lintReport, setLintReport] = useState<SqlLintReport | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeRightTab, setActiveRightTab] = useState<'both' | 'joins' | 'linter'>('both');

  const hasDemoTables = tables.some((t) => t.tableName === 'demo_orders');

  const runFullQueryAudit = async (overrideSql?: string) => {
    const sqlToAudit = (overrideSql ?? joinAuditSql).trim();
    if (!sqlToAudit || running) return;

    setRunning(true);
    setErrorMessage(null);
    const engine = getDataEngine();

    try {
      const lint = await lintSqlQuery(sqlToAudit, engine);
      setLintReport(lint);

      try {
        const joinRes = await analyzeJoinSteps(engine, sqlToAudit);
        setJoinReport(joinRes);
      } catch (joinErr) {
        setJoinReport(null);
        setErrorMessage(
          `Linter SQL executado, mas a análise de JOINs no DuckDB falhou: ${
            joinErr instanceof Error ? joinErr.message : String(joinErr)
          }`
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleLoadDemoScenario = async () => {
    setCreatingDemo(true);
    setErrorMessage(null);
    const engine = getDataEngine();
    try {
      await engine.executeQuery(`
        CREATE OR REPLACE TABLE demo_orders AS
        SELECT * FROM (VALUES
          (101, 250.00, 'PAID'),
          (102, 400.00, 'PAID'),
          (103, 150.00, 'PENDING'),
          (104, 620.00, 'PAID')
        ) AS t(order_id, order_total, status);

        CREATE OR REPLACE TABLE demo_payments AS
        SELECT * FROM (VALUES
          (1, 101, 150.00, 'PIX', 150.00),
          (2, 101, 100.00, 'CARD', 100.00),
          (3, 102, 400.00, 'CARD', 400.00),
          (4, 103, 75.00,  'PIX', 75.00),
          (5, 103, 75.00,  'BOLETO', 75.00),
          (6, 104, 620.00, 'CARD', 620.00)
        ) AS t(payment_id, order_id, amount, method, avg_ticket);

        CREATE OR REPLACE TABLE demo_shipments AS
        SELECT * FROM (VALUES
          (10, 101, 'CORREIOS'),
          (11, 101, 'JADLOG'),
          (12, 102, 'LOGGI'),
          (13, 102, 'LOGGI'),
          (14, 103, 'CORREIOS'),
          (15, 104, 'JADLOG')
        ) AS t(shipment_id, order_id, carrier);

        CREATE OR REPLACE TABLE demo_blacklist AS
        SELECT * FROM (VALUES (999), (NULL::INTEGER)) AS t(blocked_order_id);
      `);
      await refreshCatalog();
      const firstPreset = DEMO_JOIN_PRESETS[0].sql;
      setJoinAuditSql(firstPreset);
      await runFullQueryAudit(firstPreset);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao criar tabelas demo.');
    } finally {
      setCreatingDemo(false);
    }
  };

  const handleExportMarkdown = async () => {
    if (!joinReport && !lintReport) return;
    const md = exportAuditReportToMarkdown({
      joinAnalysis: joinReport ?? undefined,
      sqlLint: lintReport ?? undefined,
      options: {
        redactRowSamples: preferences.redactSamplesInExports,
        title: 'Auditoria de Query SQL (JOINs + Linter) — DataAudit',
      },
    });
    await saveExportedTextFile({
      defaultFileName: 'dataaudit-query-audit.md',
      content: md,
      mimeType: 'text/markdown',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
  };

  const leftPane = (
    <div className="h-full flex flex-col overflow-hidden bg-canvas border-r border-border-subtle">
      <div className="px-3 py-2 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={<Play className="w-3.5 h-3.5" />}
            onClick={() => void runFullQueryAudit()}
            disabled={running}
          >
            {running ? 'Auditando...' : 'Auditar Query (Ctrl+Enter)'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<TerminalSquare className="w-3.5 h-3.5" />}
            onClick={() => setJoinAuditSql(workbenchSql)}
            title="Trazer a consulta atual do SQL Workbench"
          >
            Trazer do Workbench
          </Button>
        </div>

        <Button
          variant="secondary"
          size="sm"
          icon={<Sparkles className="w-3.5 h-3.5 text-ink-secondary" />}
          onClick={() => void handleLoadDemoScenario()}
          disabled={creatingDemo}
        >
          {creatingDemo ? 'Criando...' : 'Cenário Demo (Fan-out & Linter)'}
        </Button>
      </div>

      {hasDemoTables && (
        <div className="px-3 py-1.5 border-b border-border-subtle bg-surface/50 flex flex-wrap items-center gap-1.5 shrink-0">
          <span className="text-[10px] font-mono uppercase text-ink-muted shrink-0">Exemplos:</span>
          {DEMO_JOIN_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setJoinAuditSql(preset.sql);
                void runFullQueryAudit(preset.sql);
              }}
              className="px-2 py-0.5 rounded-md border border-border-subtle bg-elevated hover:border-border-strong text-[11px] font-mono text-ink-secondary hover:text-ink-primary whitespace-nowrap cursor-pointer transition-colors"
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 min-h-0">
        <SqlEditor
          value={joinAuditSql}
          onChange={setJoinAuditSql}
          onExecute={() => void runFullQueryAudit()}
          schemas={tables}
          fontSize={preferences.sqlFontSize}
        />
      </div>
    </div>
  );

  const maxStepRows = joinReport
    ? Math.max(...joinReport.steps.map((s) => s.rowCountAfter), 1)
    : 1;

  const rightPane = (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      <div className="px-3 py-2 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          {(
            [
              ['both', 'Visão Completa'],
              ['joins', `JOINs (${joinReport?.steps.length ?? 0})`],
              ['linter', `Linter SQL (${lintReport?.findings.length ?? 0})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveRightTab(id)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors border ${
                activeRightTab === id
                  ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                  : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => openInvestigationSql(joinAuditSql)}
            disabled={!joinAuditSql.trim()}
          >
            Abrir no Workbench
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            onClick={() => void handleExportMarkdown()}
            disabled={!joinReport && !lintReport}
          >
            Exportar MD
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5">
        {errorMessage && (
          <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs text-ink-primary flex items-start gap-2">
            <AlertOctagon className="w-4 h-4 text-danger shrink-0 mt-0.5" />
            <div className="font-mono whitespace-pre-wrap break-words text-danger">
              {errorMessage}
            </div>
          </div>
        )}

        {!joinReport && !lintReport && !errorMessage && (
          <div className="h-full flex flex-col items-center justify-center text-center p-8 space-y-3">
            <GitMerge className="w-8 h-8 text-border-strong" />
            <div className="text-sm font-semibold text-ink-primary">
              Auditoria de JOINs & Anti-Patterns SQL
            </div>
            <p className="text-xs text-ink-secondary max-w-md">
              Cole qualquer query SQL à esquerda e clique em <strong>Auditar Query</strong> para
              rastrear explosão de linhas (<em>Fan-out</em> / <em>Chasm Trap</em>) passo a passo e
              flagrar 6 armadilhas clássicas de produção (incluindo checagem runtime de{' '}
              <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-primary">NOT IN</code>{' '}
              com{' '}
              <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-primary">NULL</code>
              ).
            </p>
          </div>
        )}

        {/* Seção 1: Linter de Anti-Patterns SQL */}
        {lintReport && (activeRightTab === 'both' || activeRightTab === 'linter') && (
          <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                <ShieldAlert className="w-4 h-4 text-ink-secondary" />
                Linter de Anti-Patterns SQL
              </div>
              <div className="flex items-center gap-1.5">
                <Badge tone={lintReport.findings.length === 0 ? 'green' : 'amber'}>
                  {lintReport.findings.length} achado(s)
                </Badge>
                {lintReport.runtimeChecksExecuted > 0 && (
                  <Badge tone="neutral">
                    {lintReport.runtimeChecksExecuted} check(s) runtime DuckDB
                  </Badge>
                )}
              </div>
            </div>

            {lintReport.findings.length === 0 ? (
              <div className="p-3 rounded-lg bg-elevated border border-border-subtle text-xs text-ink-primary flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                <span>Nenhum dos 6 anti-patterns clássicos detectado nesta consulta!</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                {lintReport.findings.map((f) => (
                  <div
                    key={f.id}
                    className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-ink-primary">
                        {f.severity === 'fail' ? (
                          <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                        )}
                        <span>{f.title}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {f.lineNumber && <Badge tone="neutral">L{f.lineNumber}</Badge>}
                        <Badge tone={f.severity === 'fail' ? 'red' : 'amber'}>{f.ruleId}</Badge>
                      </div>
                    </div>

                    <p className="text-ink-secondary leading-relaxed">{f.explanation}</p>

                    {f.runtimeEvidence && (
                      <div className="px-2.5 py-1.5 rounded bg-elevated border border-border-subtle font-mono text-[11px] text-ink-primary flex items-start gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-danger shrink-0 mt-1.5" />
                        <span>{f.runtimeEvidence}</span>
                      </div>
                    )}

                    {f.snippet && (
                      <pre className="px-2.5 py-1.5 rounded bg-inset border border-border-subtle font-mono text-[11px] text-ink-primary overflow-x-auto">
                        {f.snippet}
                      </pre>
                    )}

                    <div className="flex flex-wrap items-end justify-between gap-2 pt-0.5">
                      <div className="text-[11px] text-ink-secondary flex-1 min-w-[200px]">
                        <span className="text-ink-primary font-semibold">Correção recomendada: </span>
                        {f.suggestedFix}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Bot className="w-3 h-3" />}
                        onClick={() =>
                          openAiWithPrompt(
                            `Na auditoria de SQL (regra ${f.ruleId}: "${f.title}"), foi detectado: ${f.explanation}${f.runtimeEvidence ? ` Evidência: ${f.runtimeEvidence}` : ''}. Reescreva o trecho SQL afetado de forma segura no DuckDB e explique o impacto nos números finais.`,
                            { autoSend: true }
                          )
                        }
                      >
                        Perguntar à IA
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Seção 2: Visualizador de Explosão de JOINs */}
        {joinReport && (activeRightTab === 'both' || activeRightTab === 'joins') && (
          <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                <GitMerge className="w-4 h-4 text-ink-secondary" />
                Visualizador de Explosão de Linhas (JOIN Cascade)
              </div>
              <div className="flex items-center gap-1.5 font-mono">
                <Badge tone="neutral">
                  {joinReport.baseRowCount.toLocaleString('pt-BR')} →{' '}
                  {joinReport.finalRowCount.toLocaleString('pt-BR')} linhas (
                  {joinReport.overallExpansionFactor}×)
                </Badge>
                {joinReport.hasPotentialChasmTrap ? (
                  <Badge tone="red">CHASM TRAP</Badge>
                ) : joinReport.hasFanout ? (
                  <Badge tone="amber">FAN-OUT</Badge>
                ) : (
                  <Badge tone="green">CARDINALIDADE SEGURA</Badge>
                )}
              </div>
            </div>

            {joinReport.warnings.length > 0 && (
              <div className="p-3 rounded-lg bg-elevated border border-border-subtle space-y-2 text-xs text-ink-primary">
                <div className="space-y-1.5">
                  {joinReport.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-danger shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
                <div className="flex justify-end pt-1 border-t border-border-subtle">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Bot className="w-3 h-3" />}
                    onClick={() =>
                      openAiWithPrompt(
                        `Minha query sofreu expansão de ${joinReport.baseRowCount} para ${joinReport.finalRowCount} linhas (${joinReport.overallExpansionFactor}x)${joinReport.hasPotentialChasmTrap ? ' com Chasm Trap' : joinReport.hasFanout ? ' com Fan-out' : ''}. Alertas: ${joinReport.warnings.join(' | ')}. Como reestruturar os JOINs com CTEs pré-agregadas no DuckDB para preservar a granularidade sem inflar métricas?`,
                        { autoSend: true }
                      )
                    }
                  >
                    Perguntar à IA
                  </Button>
                </div>
              </div>
            )}

            <div className="space-y-2.5">
              {joinReport.steps.map((step, idx) => {
                const barPct = Math.max(4, Math.round((step.rowCountAfter / maxStepRows) * 100));
                const barTone =
                  step.severity === 'critical'
                    ? 'bg-danger/75'
                    : step.severity === 'warning'
                      ? 'bg-warn/75'
                      : step.severity === 'info'
                        ? 'bg-accent/70'
                        : 'bg-ok/70';

                return (
                  <div key={step.stepIndex} className="space-y-1">
                    {idx > 0 && (
                      <div className="flex justify-center">
                        <ArrowDown className="w-3.5 h-3.5 text-ink-muted" />
                      </div>
                    )}
                    <div className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <Badge
                            tone={
                              step.severity === 'critical'
                                ? 'red'
                                : step.severity === 'warning'
                                  ? 'amber'
                                  : step.joinType === 'BASE'
                                    ? 'neutral'
                                    : 'green'
                            }
                          >
                            {step.joinType}
                          </Badge>
                          <span className="text-ink-primary font-semibold truncate" title={step.label}>
                            {step.label}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 tabular-nums shrink-0">
                          <span className="text-ink-primary font-semibold">
                            {step.rowCountAfter.toLocaleString('pt-BR')} linhas
                          </span>
                          {step.stepIndex > 0 && (
                            <Badge
                              tone={
                                step.rowDelta > 0
                                  ? step.severity === 'critical'
                                    ? 'red'
                                    : 'amber'
                                  : 'neutral'
                              }
                            >
                              {step.rowDelta >= 0 ? '+' : ''}
                              {step.rowDelta.toLocaleString('pt-BR')} ({step.deltaPercent}%)
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="h-2 w-full rounded bg-elevated overflow-hidden">
                        <div className={`h-full rounded transition-all ${barTone}`} style={{ width: `${barPct}%` }} />
                      </div>

                      {step.diagnosisHint && (
                        <div className="text-[11px] text-ink-secondary">{step.diagnosisHint}</div>
                      )}

                      {step.duplicateSamples && step.duplicateSamples.length > 0 && (
                        <div className="pt-1.5 border-t border-border-subtle/60 space-y-1.5">
                          <div className="text-[10px] font-mono uppercase text-ink-muted">
                            Chaves duplicadas na tabela da direita (causa do Fan-out):
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {step.duplicateSamples.map((dup, dIdx) => (
                              <span
                                key={dIdx}
                                className="px-2 py-0.5 rounded bg-elevated border border-border-subtle font-mono text-[11px] text-ink-primary"
                              >
                                {dup.keyColumns
                                  .map((k) => `${k}=${formatCellDisplay(dup.keyValues[k])}`)
                                  .join(', ')}{' '}
                                <span className="text-warn font-semibold">({dup.occurrenceCount}×)</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <SplitWorkspace
      direction="horizontal"
      autoSaveId="dataaudit:join-audit:h"
      defaultSizes={[46, 54]}
      minSizes={[28, 34]}
      first={leftPane}
      second={rightPane}
    />
  );
}
