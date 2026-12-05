import { CheckCircle2, Code2, Sparkles } from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import type { StringHygieneKind, TableAuditReport } from '@/core/types';
import { Badge, Button } from '@/shared/ui';

const KIND_LABELS: Record<StringHygieneKind, { title: string; badge: string }> = {
  disguised_nulls: { title: 'Nulos Disfarçados', badge: 'NULL DISFARÇADO' },
  leading_trailing_space: { title: 'Espaços Sobrando / Duplos', badge: 'WHITESPACE' },
  case_accent_drift: { title: 'Drift de Caixa & Acentuação', badge: 'CASE / ACENTO' },
  leading_zero_risk: { title: 'Risco de Perda de Zeros à Esquerda', badge: 'ZEROS À ESQUERDA' },
};

export function StringHygieneTab({ report }: { report: TableAuditReport }) {
  const openInvestigationSql = useAuditStore((s) => s.openInvestigationSql);
  const findings = report.stringHygiene;

  if (findings.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2">
        <CheckCircle2 className="w-8 h-8 text-ok" />
        <h3 className="text-sm font-semibold text-ink-primary">Higiene de Strings Aprovada</h3>
        <p className="text-xs text-ink-secondary max-w-md">
          Nenhum nulo disfarçado, espaço sobrando, drift de caixa/acento ou risco de perda de zeros
          à esquerda foi encontrado em{' '}
          <code className="font-mono px-1.5 py-0.5 rounded bg-elevated text-ink-primary">
            {report.tableName}
          </code>
          .
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs text-ink-secondary flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-ink-secondary" />
          <span>
            Foram detectados <strong className="text-ink-primary">{findings.length}</strong>{' '}
            problema(s) de higiene em{' '}
            <code className="font-mono px-1.5 py-0.5 rounded bg-elevated text-ink-primary">
              {report.tableName}
            </code>
            .
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {findings.map((finding, idx) => {
          const meta = KIND_LABELS[finding.kind];
          return (
            <div
              key={`${finding.columnName}:${finding.kind}:${idx}`}
              className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-ink-primary">
                      {finding.columnName}
                    </span>
                    <Badge tone={finding.severity === 'fail' ? 'red' : 'amber'}>
                      {meta.badge}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-ink-muted mt-0.5">{meta.title}</div>
                </div>
                <Badge tone="neutral">
                  {finding.affectedRowCount.toLocaleString('pt-BR')} linha(s) (
                  {(finding.affectedRatio * 100).toFixed(1)}%)
                </Badge>
              </div>

              <p className="text-xs text-ink-secondary leading-relaxed">{finding.detail}</p>

              {finding.examples.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                    Exemplos encontrados
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {finding.examples.map((ex, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-inset border border-border-subtle font-mono text-[11px] text-ink-primary"
                      >
                        <span>{ex.rawValue}</span>
                        {ex.normalizedHint && (
                          <span className="text-ink-secondary">→ {ex.normalizedHint}</span>
                        )}
                        <span className="text-ink-muted">({ex.count})</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-border-subtle flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-ink-muted flex-1 min-w-44">
                  {finding.recommendation}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Code2 className="w-3 h-3" />}
                  onClick={() => openInvestigationSql(finding.investigationSql)}
                >
                  Investigar no SQL
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
