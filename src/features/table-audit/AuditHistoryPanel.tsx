import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronDown,
  ChevronRight,
  History,
  Minus,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  clearAuditSnapshotsForTable,
  listAuditSnapshotsForTable,
  type AuditSnapshotRecord,
} from '@/core/storage';
import { Badge, Button } from '@/shared/ui';

interface AuditHistoryPanelProps {
  tableName: string;
}

function ScoreSparkline({ snapshots }: { snapshots: AuditSnapshotRecord[] }) {
  const width = 220;
  const height = 44;
  const padX = 8;
  const padY = 8;

  if (snapshots.length === 0) return null;

  const points = snapshots.map((snap, idx) => {
    const x =
      snapshots.length === 1
        ? width / 2
        : padX + (idx / (snapshots.length - 1)) * (width - padX * 2);
    const clamped = Math.max(0, Math.min(100, snap.healthScore));
    const y = padY + (1 - clamped / 100) * (height - padY * 2);
    return { x, y, snap };
  });

  const latest = snapshots[snapshots.length - 1];
  const strokeColor =
    latest.healthScore >= 85
      ? 'var(--color-ok)'
      : latest.healthScore >= 55
        ? 'var(--color-warn)'
        : 'var(--color-danger)';

  const pathD = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-visible"
      aria-label="Tendência do Health Score ao longo do tempo"
    >
      <line
        x1={padX}
        y1={height / 2}
        x2={width - padX}
        y2={height / 2}
        stroke="var(--color-border-subtle)"
        strokeDasharray="2 3"
      />
      <line
        x1={padX}
        y1={height - padY}
        x2={width - padX}
        y2={height - padY}
        stroke="var(--color-border-strong)"
        strokeDasharray="2 2"
      />
      {points.length > 1 && (
        <path
          d={pathD}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {points.map((p, idx) => (
        <circle
          key={p.snap.id ?? idx}
          cx={p.x}
          cy={p.y}
          r={idx === points.length - 1 ? 3.8 : 2.6}
          fill={idx === points.length - 1 ? strokeColor : 'var(--color-surface)'}
          stroke={strokeColor}
          strokeWidth="1.8"
        >
          <title>
            {`${new Date(p.snap.recordedAt).toLocaleString('pt-BR')} · Score ${p.snap.healthScore}/100 · ${p.snap.failCount} crítico(s)`}
          </title>
        </circle>
      ))}
    </svg>
  );
}

export function AuditHistoryPanel({ tableName }: AuditHistoryPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const snapshots = useLiveQuery(
    () => listAuditSnapshotsForTable(tableName),
    [tableName],
    [] as AuditSnapshotRecord[]
  );

  if (!snapshots || snapshots.length === 0) return null;

  const latest = snapshots[snapshots.length - 1];
  const previous = snapshots.length >= 2 ? snapshots[snapshots.length - 2] : null;
  const scoreDelta = previous ? latest.healthScore - previous.healthScore : 0;
  const failDelta = previous ? latest.failCount - previous.failCount : 0;
  const rowDelta = previous ? latest.rowCount - previous.rowCount : 0;
  const schemaChanged = previous ? latest.schemaHash !== previous.schemaHash : false;

  return (
    <div className="rounded-xl border border-border-subtle bg-surface p-3.5 space-y-2.5 studio-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-primary hover:opacity-85 cursor-pointer"
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-ink-muted" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-ink-muted" />
            )}
            <History className="w-3.5 h-3.5 text-ink-secondary" />
            <span>Histórico de Saúde</span>
            <Badge tone="neutral">{snapshots.length} exec.</Badge>
          </button>

          {previous ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
              <Badge tone={scoreDelta > 0 ? 'green' : scoreDelta < 0 ? 'red' : 'neutral'}>
                {scoreDelta > 0 ? (
                  <TrendingUp className="w-3 h-3 inline mr-1" />
                ) : scoreDelta < 0 ? (
                  <TrendingDown className="w-3 h-3 inline mr-1" />
                ) : (
                  <Minus className="w-3 h-3 inline mr-1" />
                )}
                {scoreDelta > 0
                  ? `+${scoreDelta} pts`
                  : scoreDelta < 0
                    ? `${scoreDelta} pts`
                    : 'Score estável'}
              </Badge>

              {failDelta !== 0 && (
                <Badge tone={failDelta < 0 ? 'green' : 'red'}>
                  {failDelta > 0 ? `+${failDelta}` : failDelta} crítico(s)
                </Badge>
              )}

              {rowDelta !== 0 && (
                <Badge tone="neutral">
                  {rowDelta > 0
                    ? `+${rowDelta.toLocaleString('pt-BR')}`
                    : rowDelta.toLocaleString('pt-BR')}{' '}
                  linhas
                </Badge>
              )}

              {schemaChanged && <Badge tone="amber">Schema alterado</Badge>}
            </div>
          ) : (
            <span className="text-[11px] text-ink-muted">
              Execute o Raio-X novamente após limpar ou atualizar os dados para acompanhar a
              evolução.
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <ScoreSparkline snapshots={snapshots.slice(-16)} />
          {expanded && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="w-3 h-3 text-danger" />}
              onClick={() => void clearAuditSnapshotsForTable(tableName)}
              title="Limpar histórico de snapshots desta tabela"
            >
              Limpar
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
          <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
            <thead className="bg-elevated/60 border-b border-border-subtle text-[10px] uppercase text-ink-muted">
              <tr>
                <th className="px-2.5 py-1.5">Data / Hora</th>
                <th className="px-2.5 py-1.5 text-right">Score</th>
                <th className="px-2.5 py-1.5 text-right">Linhas</th>
                <th className="px-2.5 py-1.5 text-right">Críticos</th>
                <th className="px-2.5 py-1.5 text-right">Alertas</th>
                <th className="px-2.5 py-1.5 text-right">PII</th>
                <th className="px-2.5 py-1.5 text-right">PKs</th>
                <th className="px-2.5 py-1.5">Schema</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {[...snapshots].reverse().map((s, idx) => (
                <tr key={s.id ?? idx} className="hover:bg-elevated/40">
                  <td className="px-2.5 py-1.5 text-ink-secondary whitespace-nowrap">
                    {new Date(s.recordedAt).toLocaleString('pt-BR')}
                  </td>
                  <td className="px-2.5 py-1.5 text-right font-semibold text-ink-primary">
                    {s.healthScore}/100
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-ink-secondary">
                    {s.rowCount.toLocaleString('pt-BR')}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-danger">{s.failCount}</td>
                  <td className="px-2.5 py-1.5 text-right text-warn">{s.warnCount}</td>
                  <td className="px-2.5 py-1.5 text-right text-ink-secondary">{s.piiCount}</td>
                  <td className="px-2.5 py-1.5 text-right text-ink-secondary">
                    {s.confirmedPkCount}
                  </td>
                  <td className="px-2.5 py-1.5 text-ink-muted">{s.schemaHash.slice(0, 8)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
