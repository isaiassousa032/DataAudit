import { useEffect, useState } from 'react';
import { AlertTriangle, BarChart3, Code2, KeyRound } from 'lucide-react';
import { SplitWorkspace } from '@/app/layout/SplitWorkspace';
import { useAuditStore } from '@/app/store/useAuditStore';
import { fetchColumnDistribution } from '@/core/audit';
import { getDataEngine } from '@/core/engine';
import type {
  ColumnProfile,
  NumericHistogramBucket,
  TableAuditReport,
  ValueFrequency,
} from '@/core/types';
import { Badge, Button } from '@/shared/ui';

export function ProfilingOutliersTab({ report }: { report: TableAuditReport }) {
  const openInvestigationSql = useAuditStore((s) => s.openInvestigationSql);
  const [selectedCol, setSelectedCol] = useState<string | null>(
    report.profiling.columns[0]?.columnName ?? null
  );
  const [distLoading, setDistLoading] = useState(false);
  const [distribution, setDistribution] = useState<{
    topValues: ValueFrequency[];
    histogram?: NumericHistogramBucket[];
  } | null>(null);

  const degenerateByCol = new Map(report.degenerateColumns.map((d) => [d.columnName, d]));
  const outlierByCol = new Map(report.outliers.map((o) => [o.columnName, o]));

  const activeColProfile: ColumnProfile | undefined =
    report.profiling.columns.find((c) => c.columnName === selectedCol) ??
    report.profiling.columns[0];

  useEffect(() => {
    if (!activeColProfile) {
      setDistribution(null);
      return;
    }
    let cancelled = false;
    setDistLoading(true);
    void fetchColumnDistribution(
      getDataEngine(),
      report.tableName,
      activeColProfile.columnName,
      activeColProfile.logicalType,
      report.profiling.rowCount
    )
      .then((res) => {
        if (!cancelled) {
          setDistribution(res);
          setDistLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDistribution(null);
          setDistLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [report.tableName, report.profiling.rowCount, activeColProfile]);

  const activeDegenerate = activeColProfile
    ? degenerateByCol.get(activeColProfile.columnName)
    : undefined;
  const activeOutlier = activeColProfile
    ? outlierByCol.get(activeColProfile.columnName)
    : undefined;

  const leftPanel = (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {report.degenerateColumns.length > 0 && (
        <div className="p-3 border-b border-border-subtle bg-surface/60 space-y-2 shrink-0">
          <div className="text-[11px] font-semibold text-ink-primary flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-warn" />
            Colunas Degeneradas Detectadas ({report.degenerateColumns.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {report.degenerateColumns.map((deg) => (
              <button
                key={`${deg.columnName}:${deg.kind}`}
                type="button"
                onClick={() => setSelectedCol(deg.columnName)}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-border-subtle bg-elevated hover:border-border-strong text-xs font-mono cursor-pointer transition-colors"
              >
                <Badge tone={deg.severity === 'fail' ? 'red' : 'amber'}>
                  {deg.kind === 'all_null'
                    ? '100% NULL'
                    : deg.kind === 'constant_value'
                      ? 'CONSTANTE'
                      : `${(deg.dominantRatio * 100).toFixed(0)}%`}
                </Badge>
                <span className="text-ink-primary">{deg.columnName}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-elevated border-b border-border-strong font-mono text-[11px] text-ink-secondary">
            <tr>
              <th className="py-2 px-3">Coluna</th>
              <th className="py-2 px-2">Tipo</th>
              <th className="py-2 px-2 text-right">Nulos %</th>
              <th className="py-2 px-2 text-right">Distintos</th>
              <th className="py-2 px-2">Min / Max</th>
              <th className="py-2 px-2">Diagnóstico</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle/60 font-mono">
            {report.profiling.columns.map((col) => {
              const isSelected = activeColProfile?.columnName === col.columnName;
              const deg = degenerateByCol.get(col.columnName);
              const out = outlierByCol.get(col.columnName);
              return (
                <tr
                  key={col.columnName}
                  onClick={() => setSelectedCol(col.columnName)}
                  className={`cursor-pointer transition-colors ${
                    isSelected ? 'bg-elevated' : 'hover:bg-elevated/50'
                  }`}
                >
                  <td className="py-2 px-3 font-semibold text-ink-primary">
                    <div className="flex items-center gap-1.5">
                      <span>{col.columnName}</span>
                      {col.isUniqueCandidate && (
                        <span title="Candidata exata a Chave Primária">
                          <KeyRound className="w-3 h-3 text-ok shrink-0" />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-[11px] text-ink-secondary">{col.duckdbType}</td>
                  <td className="py-2 px-2 text-right tabular-nums">
                    <span
                      className={
                        col.nullPercentage === 100
                          ? 'text-danger font-semibold'
                          : col.nullPercentage > 20
                            ? 'text-warn'
                            : 'text-ink-secondary'
                      }
                    >
                      {col.nullPercentage.toFixed(1)}%
                    </span>
                  </td>
                  <td className="py-2 px-2 text-right tabular-nums text-ink-primary">
                    {col.distinctCount.toLocaleString('pt-BR')}
                  </td>
                  <td
                    className="py-2 px-2 text-[11px] text-ink-muted max-w-56 truncate"
                    title={`${col.minValue === null ? '—' : col.minValue === '' ? '(vazio "")' : String(col.minValue)} → ${col.maxValue === null ? '—' : col.maxValue === '' ? '(vazio "")' : String(col.maxValue)}`}
                  >
                    {col.minValue === null ? (
                      '—'
                    ) : col.minValue === '' ? (
                      <span className="italic">(vazio &ldquo;&rdquo;)</span>
                    ) : (
                      String(col.minValue)
                    )}{' '}
                    →{' '}
                    {col.maxValue === null ? (
                      '—'
                    ) : col.maxValue === '' ? (
                      <span className="italic">(vazio &ldquo;&rdquo;)</span>
                    ) : (
                      String(col.maxValue)
                    )}
                  </td>
                  <td className="py-2 px-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {deg && (
                        <Badge tone={deg.severity === 'fail' ? 'red' : 'amber'}>
                          {deg.kind === 'all_null'
                            ? '100% nula'
                            : deg.kind === 'constant_value'
                              ? 'constante'
                              : 'concentrada'}
                        </Badge>
                      )}
                      {out && (
                        <Badge tone="amber">
                          {out.outlierCount} outlier{out.outlierCount === 1 ? '' : 's'}
                        </Badge>
                      )}
                      {!deg && !out && <Badge tone="green">ok</Badge>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  const rightPanel = (
    <div className="h-full overflow-y-auto bg-surface p-4 space-y-4 border-l border-border-subtle">
      {!activeColProfile ? (
        <div className="text-xs text-ink-muted text-center py-10">
          Selecione uma coluna à esquerda para inspecionar distribuição e outliers.
        </div>
      ) : (
        <>
          <div className="border-b border-border-subtle pb-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-mono text-sm font-semibold text-ink-primary truncate">
                {activeColProfile.columnName}
              </h3>
              <Badge tone="neutral">{activeColProfile.duckdbType}</Badge>
            </div>
            <div className="grid grid-cols-3 gap-2 mt-3 font-mono text-[11px] tabular-nums">
              <div className="p-2 rounded bg-canvas border border-border-subtle">
                <div className="text-[10px] text-ink-muted">Nulos</div>
                <div className="text-ink-primary font-semibold">
                  {activeColProfile.nullCount.toLocaleString('pt-BR')} (
                  {activeColProfile.nullPercentage.toFixed(1)}%)
                </div>
              </div>
              <div className="p-2 rounded bg-canvas border border-border-subtle">
                <div className="text-[10px] text-ink-muted">Distintos</div>
                <div className="text-ink-primary font-semibold">
                  {activeColProfile.distinctCount.toLocaleString('pt-BR')}
                </div>
              </div>
              <div className="p-2 rounded bg-canvas border border-border-subtle">
                <div className="text-[10px] text-ink-muted">Cardinalidade</div>
                <div className="text-ink-primary font-semibold">
                  {(activeColProfile.distinctRatio * 100).toFixed(1)}%
                </div>
              </div>
            </div>
          </div>

          {activeDegenerate && (
            <div className="p-3 rounded-lg border border-border-subtle bg-canvas space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-primary">Coluna Degenerada</span>
                <Badge tone={activeDegenerate.severity === 'fail' ? 'red' : 'amber'}>
                  {activeDegenerate.kind === 'all_null'
                    ? '100% NULL'
                    : activeDegenerate.kind === 'constant_value'
                      ? 'Constante'
                      : 'Concentrada'}
                </Badge>
              </div>
              <p className="text-ink-secondary">{activeDegenerate.detail}</p>
              <Button
                size="sm"
                variant="secondary"
                icon={<Code2 className="w-3 h-3" />}
                onClick={() => openInvestigationSql(activeDegenerate.investigationSql)}
              >
                Investigar no SQL Workbench
              </Button>
            </div>
          )}

          {activeOutlier && (
            <div className="p-3 rounded-lg border border-border-subtle bg-canvas space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-ink-primary">
                  Análise de Outliers (IQR / P01–P99)
                </span>
                <Badge tone="amber">{activeOutlier.outlierCount} fora da cerca</Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                <div>
                  <span className="text-ink-muted block">P01 / Q25</span>
                  <span className="text-ink-primary">
                    {activeOutlier.p01} / {activeOutlier.q25}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted block">Mediana (P50)</span>
                  <span className="text-ink-primary font-semibold">{activeOutlier.p50}</span>
                </div>
                <div>
                  <span className="text-ink-muted block">Q75 / P99</span>
                  <span className="text-ink-primary">
                    {activeOutlier.q75} / {activeOutlier.p99}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-secondary">
                <span>
                  Cerca Tukey 1.5×IQR:{' '}
                  <span className="text-ink-primary">
                    [{activeOutlier.lowerFence}, {activeOutlier.upperFence}]
                  </span>
                </span>
                {activeOutlier.negativeCount > 0 && (
                  <Badge tone="red">
                    {activeOutlier.negativeCount} negativo(s)
                  </Badge>
                )}
              </div>
              <Button
                size="sm"
                variant="secondary"
                icon={<Code2 className="w-3 h-3" />}
                onClick={() => openInvestigationSql(activeOutlier.investigationSql)}
              >
                Ver linhas outliers no SQL
              </Button>
            </div>
          )}

          {/* Top Values */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-ink-secondary flex items-center gap-1.5">
              <BarChart3 className="w-3.5 h-3.5 text-ink-muted" />
              Top Valores (Frequência)
            </div>
            {distLoading ? (
              <div className="text-[11px] font-mono text-ink-muted py-4">Carregando distribuição...</div>
            ) : !distribution || distribution.topValues.length === 0 ? (
              <div className="text-[11px] text-ink-muted">Sem valores para exibir.</div>
            ) : (
              <div className="space-y-1.5">
                {distribution.topValues.map((item, idx) => (
                  <div key={`${item.value ?? 'NULL'}_${idx}`} className="space-y-0.5 text-[11px] font-mono">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`truncate ${item.value === null ? 'text-ink-muted italic' : 'text-ink-primary'}`}
                        title={item.value ?? 'NULL'}
                      >
                        {item.value === null ? 'NULL' : item.value === '' ? '(string vazia)' : item.value}
                      </span>
                      <span className="text-ink-secondary tabular-nums shrink-0">
                        {item.count.toLocaleString('pt-BR')} ({item.percentage}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-elevated overflow-hidden">
                      <div
                        className="h-full bg-accent/80 rounded"
                        style={{ width: `${Math.max(2, Math.min(100, item.percentage))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Histograma numérico */}
          {distribution?.histogram && distribution.histogram.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-border-subtle">
              <div className="text-xs font-semibold text-ink-secondary">
                Histograma Numérico (8 faixas)
              </div>
              <div className="flex items-end gap-1.5 h-24 pt-2 px-1 bg-canvas rounded border border-border-subtle">
                {(() => {
                  const maxCnt = Math.max(...distribution.histogram!.map((b) => b.count), 1);
                  return distribution.histogram!.map((bucket, idx) => {
                    const pct = Math.max(8, Math.round((bucket.count / maxCnt) * 100));
                    return (
                      <div
                        key={idx}
                        className="flex-1 h-full flex flex-col justify-end items-center group"
                        title={`[${bucket.min} .. ${bucket.max}]: ${bucket.count.toLocaleString('pt-BR')} linhas`}
                      >
                        <div
                          className="w-full rounded-t bg-accent/75 group-hover:bg-accent transition-colors"
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <SplitWorkspace
      direction="horizontal"
      autoSaveId="dataaudit:xray:profiling:h"
      defaultSizes={[62, 38]}
      minSizes={[35, 25]}
      first={leftPanel}
      second={rightPanel}
    />
  );
}
