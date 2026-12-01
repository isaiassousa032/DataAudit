import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import { executeAndAuditMaskedView } from '@/core/audit';
import { formatCellDisplay, getDataEngine } from '@/core/engine';
import type { MaskingAuditReport, TableAuditReport } from '@/core/types';
import { Badge, Button } from '@/shared/ui';

export function PiiLgpdTab({ report }: { report: TableAuditReport }) {
  const { openInvestigationSql, refreshCatalog } = useAuditStore();
  const [viewSql, setViewSql] = useState(report.piiScan.suggestedMaskedViewSql);
  const [auditing, setAuditing] = useState(false);
  const [auditReport, setAuditReport] = useState<MaskingAuditReport | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setViewSql(report.piiScan.suggestedMaskedViewSql);
    setAuditReport(null);
  }, [report.tableName, report.piiScan.suggestedMaskedViewSql]);

  const handleRunMaskAudit = async () => {
    setAuditing(true);
    try {
      const res = await executeAndAuditMaskedView(getDataEngine(), {
        sourceTableName: report.tableName,
        targetViewName: report.piiScan.suggestedViewName,
        viewSql,
        piiFindings: report.piiScan.findings,
      });
      setAuditReport(res);
      if (res.executed) {
        await refreshCatalog();
      }
    } finally {
      setAuditing(false);
    }
  };

  const handleCopySql = async () => {
    await navigator.clipboard.writeText(viewSql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const findings = report.piiScan.findings;

  return (
    <div className="h-full overflow-y-auto p-4 space-y-5">
      {/* Lista de Colunas PII */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            {findings.length > 0 ? (
              <ShieldAlert className="w-4 h-4 text-danger" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-ok" />
            )}
            Scanner Automático de PII / LGPD ({findings.length} coluna(s))
          </div>
          <Badge tone={findings.length > 0 ? 'red' : 'green'}>
            {findings.length > 0 ? 'Contém dados sensíveis' : 'Nenhum PII detectado'}
          </Badge>
        </div>

        {findings.length === 0 ? (
          <p className="text-xs text-ink-secondary">
            Nenhum padrão de CPF, CNPJ, e-mail, telefone BR, CEP, cartão de crédito, IP ou campo
            pessoal foi detectado em <code className="font-mono text-info">{report.tableName}</code>.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="bg-elevated border-b border-border-strong text-[11px] text-ink-secondary">
                  <th className="py-2 px-3">Coluna</th>
                  <th className="py-2 px-2">Tipo PII</th>
                  <th className="py-2 px-2">Categoria LGPD</th>
                  <th className="py-2 px-2">Detecção</th>
                  <th className="py-2 px-2 text-right">Match %</th>
                  <th className="py-2 px-2">Amostra Redigida</th>
                  <th className="py-2 px-2">Mascaramento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle/60">
                {findings.map((f) => (
                  <tr key={`${f.columnName}:${f.piiType}`} className="hover:bg-elevated/40">
                    <td className="py-2 px-3 font-semibold text-ink-primary">{f.columnName}</td>
                    <td className="py-2 px-2">
                      <Badge tone="red">{f.piiType.toUpperCase()}</Badge>
                    </td>
                    <td className="py-2 px-2 text-ink-secondary">{f.lgpdCategory}</td>
                    <td className="py-2 px-2 text-[11px] text-ink-muted">{f.detectionSource}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-ink-primary">
                      {(f.matchRatio * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 px-2 text-warn">{f.redactedSample ?? '***'}</td>
                    <td className="py-2 px-2">
                      <Badge tone="cyan">{f.recommendedMasking}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Gerador & Auditor de VIEW Mascarada */}
      {findings.length > 0 && (
        <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-ink-primary">
                Gerador & Auditor de VIEW Mascarada ({report.piiScan.suggestedViewName})
              </div>
              <p className="text-xs text-ink-muted mt-0.5">
                Cria a view diretamente no DuckDB e audita preservação de linhas + 0 vazamentos de
                PII bruto via regex.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                icon={copied ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
                onClick={() => void handleCopySql()}
              >
                {copied ? 'Copiado' : 'Copiar DDL'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<Code2 className="w-3 h-3" />}
                onClick={() => openInvestigationSql(viewSql)}
              >
                Abrir no SQL
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                onClick={() => void handleRunMaskAudit()}
                disabled={auditing}
              >
                {auditing ? 'Auditando View...' : 'Criar & Auditar View no DuckDB'}
              </Button>
            </div>
          </div>

          <textarea
            value={viewSql}
            onChange={(e) => setViewSql(e.target.value)}
            rows={Math.min(16, Math.max(6, viewSql.split('\n').length + 1))}
            spellCheck={false}
            className="w-full p-3 rounded-lg bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-info leading-relaxed"
          />

          {auditReport && (
            <div className="space-y-3 pt-2 border-t border-border-subtle">
              <div
                className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                  auditReport.passed
                    ? 'bg-ok/10 border-ok/35 text-ok'
                    : 'bg-danger/10 border-danger/35 text-danger'
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  {auditReport.passed ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {auditReport.errorMessage ??
                      (auditReport.passed
                        ? `VIEW "${auditReport.viewName}" aprovada! ${auditReport.rowCountActual.toLocaleString('pt-BR')} linhas preservadas e 0 vazamentos residuais de PII.`
                        : `Auditoria reprovada na VIEW "${auditReport.viewName}" — verifique vazamentos ou perda de linhas abaixo.`)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge tone={auditReport.rowCountMatched ? 'green' : 'red'}>
                    Linhas: {auditReport.rowCountActual}/{auditReport.rowCountExpected}
                  </Badge>
                  <Badge
                    tone={
                      auditReport.leaks.every((l) => l.leakedRowCount === 0) ? 'green' : 'red'
                    }
                  >
                    Vazamentos:{' '}
                    {auditReport.leaks.reduce((acc, l) => acc + l.leakedRowCount, 0)}
                  </Badge>
                </div>
              </div>

              {auditReport.previewRows.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                  <table className="w-full text-left border-collapse font-mono text-[11px]">
                    <thead>
                      <tr className="bg-elevated border-b border-border-strong text-ink-secondary">
                        {Object.keys(auditReport.previewRows[0]).map((col) => (
                          <th key={col} className="py-1.5 px-2.5 whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle/60">
                      {auditReport.previewRows.slice(0, 6).map((row, idx) => (
                        <tr key={idx}>
                          {Object.keys(auditReport.previewRows[0]).map((col) => (
                            <td
                              key={col}
                              className="py-1.5 px-2.5 whitespace-nowrap max-w-48 truncate text-ink-primary"
                              title={formatCellDisplay(row[col])}
                            >
                              {formatCellDisplay(row[col])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
