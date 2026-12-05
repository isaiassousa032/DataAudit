import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Code2, KeyRound, Play, XCircle } from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import { testGrainHypothesis } from '@/core/audit';
import { formatCellDisplay, getDataEngine } from '@/core/engine';
import type { ManualGrainTestResult, TableAuditReport } from '@/core/types';
import { Badge, Button } from '@/shared/ui';

export function GrainDiscoveryTab({ report }: { report: TableAuditReport }) {
  const openInvestigationSql = useAuditStore((s) => s.openInvestigationSql);
  const [selectedCols, setSelectedCols] = useState<string[]>(() => {
    const firstConfirmed = report.grainDiscovery.confirmedKeys[0]?.columns;
    if (firstConfirmed && firstConfirmed.length > 0) return firstConfirmed;
    const firstNear = report.grainDiscovery.nearMissKeys[0]?.columns;
    if (firstNear && firstNear.length > 0) return firstNear;
    return report.profiling.columns[0] ? [report.profiling.columns[0].columnName] : [];
  });
  const [testing, setTesting] = useState(false);
  const [manualResult, setManualResult] = useState<ManualGrainTestResult | null>(null);

  const toggleColumn = (colName: string) => {
    setSelectedCols((prev) =>
      prev.includes(colName) ? prev.filter((c) => c !== colName) : [...prev, colName]
    );
  };

  const runManualTest = async (colsOverride?: string[]) => {
    const cols = colsOverride ?? selectedCols;
    if (cols.length === 0) return;
    if (colsOverride) setSelectedCols(colsOverride);
    setTesting(true);
    try {
      const res = await testGrainHypothesis(getDataEngine(), report.tableName, cols);
      setManualResult(res);
    } finally {
      setTesting(false);
    }
  };

  const { confirmedKeys, nearMissKeys, testedCombinationsCount } = report.grainDiscovery;

  return (
    <div className="h-full overflow-y-auto p-4 space-y-5">
      {/* Seção 1: Auto-Descoberta */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <KeyRound className="w-4 h-4 text-ok" />
            Auto-Descoberta de Grão & Chaves Candidatas
          </div>
          <Badge tone="neutral">
            {testedCombinationsCount} combinação(ões) testada(s) em{' '}
            {report.grainDiscovery.executionTimeMs.toFixed(1)} ms
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
          <div className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2">
            <div className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-ok" />
              Chaves Primárias Confirmadas ({confirmedKeys.length})
            </div>
            {confirmedKeys.length === 0 ? (
              <p className="text-xs text-danger">
                Nenhuma coluna simples ou composta (2–3 colunas) garantiu 100% de unicidade sem
                nulos.
              </p>
            ) : (
              <div className="space-y-1.5">
                {confirmedKeys.map((k) => (
                  <div
                    key={k.columns.join('+')}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-surface border border-border-subtle"
                  >
                    <div className="flex items-center gap-2 font-mono text-xs text-ink-primary">
                      <Badge tone="green">{k.kind === 'single' ? 'PK SIMPLES' : 'PK COMPOSTA'}</Badge>
                      <span>({k.columns.join(', ')})</span>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void runManualTest(k.columns)}
                    >
                      Validar
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2">
            <div className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-warn" />
              Quase-PKs / Chaves com Duplicatas ({nearMissKeys.length})
            </div>
            {nearMissKeys.length === 0 ? (
              <p className="text-xs text-ink-muted">
                Nenhuma coluna de alta cardinalidade com duplicatas parciais detectada.
              </p>
            ) : (
              <div className="space-y-1.5">
                {nearMissKeys.map((k) => (
                  <div
                    key={k.columns.join('+')}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-surface border border-border-subtle"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-ink-primary truncate">
                        ({k.columns.join(', ')})
                      </div>
                      <div className="font-mono text-[10px] text-ink-muted">
                        {k.duplicateGroupCount.toLocaleString('pt-BR')} grupo(s) duplicado(s) ·{' '}
                        {(k.distinctRatio * 100).toFixed(1)}% distinto
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void runManualTest(k.columns)}
                    >
                      Inspecionar
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Seção 2: Validador Manual de Hipótese */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-ink-primary">
              Validador Manual de Hipótese de Grão
            </div>
            <p className="text-xs text-ink-muted mt-0.5">
              Marque 1 ou mais colunas para provar unicidade, ausência de NULL e minimalidade
              (superchave vs. chave mínima).
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            icon={<Play className="w-3.5 h-3.5" />}
            onClick={() => void runManualTest()}
            disabled={testing || selectedCols.length === 0}
          >
            {testing ? 'Testando no DuckDB...' : `Testar Grão (${selectedCols.length})`}
          </Button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {report.profiling.columns.map((col) => {
            const active = selectedCols.includes(col.columnName);
            return (
              <button
                key={col.columnName}
                type="button"
                onClick={() => toggleColumn(col.columnName)}
                className={`px-2.5 py-1 rounded-md border font-mono text-xs transition-colors cursor-pointer ${
                  active
                    ? 'bg-btn-primary border-transparent text-btn-primary-ink font-semibold'
                    : 'bg-elevated border-border-subtle text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {col.columnName}
              </button>
            );
          })}
        </div>

        {manualResult && (
          <div className="space-y-3 pt-3 border-t border-border-subtle">
            <div className="p-3 rounded-lg border border-border-subtle bg-elevated text-xs flex flex-wrap items-center justify-between gap-2 text-ink-primary">
              <div className="flex items-center gap-2 font-medium">
                {manualResult.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-danger shrink-0" />
                )}
                <span>{manualResult.summaryMessage}</span>
              </div>
              {manualResult.investigationSql && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Code2 className="w-3 h-3" />}
                  onClick={() => openInvestigationSql(manualResult.investigationSql)}
                >
                  Query de duplicatas
                </Button>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Badge tone={manualResult.uniquenessPassed ? 'green' : 'red'}>
                Unicidade: {manualResult.uniquenessPassed ? '0 duplicatas' : `${manualResult.duplicateGroupCount} grupos`}
              </Badge>
              <Badge tone={manualResult.nullCheckPassed ? 'green' : 'red'}>
                Nulos na chave: {manualResult.nullKeyRowCount}
              </Badge>
              <Badge tone={manualResult.minimalityPassed ? 'green' : 'amber'}>
                Minimalidade:{' '}
                {manualResult.minimalityPassed
                  ? 'Mínima'
                  : `Redundantes: ${manualResult.redundantColumns.join(', ')}`}
              </Badge>
            </div>

            {manualResult.conflictingSampleRows.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-warn flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Amostra de Linhas Conflitantes (1ª chave duplicada)
                </div>
                <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                  <table className="w-full text-left border-collapse font-mono text-[11px]">
                    <thead>
                      <tr className="bg-elevated border-b border-border-strong text-ink-secondary">
                        {Object.keys(manualResult.conflictingSampleRows[0]).map((col) => (
                          <th key={col} className="py-1.5 px-2.5 whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle/60">
                      {manualResult.conflictingSampleRows.map((row, idx) => (
                        <tr key={idx} className="hover:bg-elevated/40">
                          {Object.keys(manualResult.conflictingSampleRows[0]).map((col) => (
                            <td
                              key={col}
                              className={`py-1.5 px-2.5 whitespace-nowrap ${
                                manualResult.selectedColumns.includes(col)
                                  ? 'text-warn font-semibold'
                                  : 'text-ink-primary'
                              }`}
                            >
                              {formatCellDisplay(row[col])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
