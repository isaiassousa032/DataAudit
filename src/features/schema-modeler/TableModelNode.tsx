import { memo } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { KeyRound, Link2, ShieldAlert } from 'lucide-react';
import type { TableModelRole } from '@/core/types';
import type { TableModelNodeData } from './dagreLayout';

const MAX_VISIBLE_COLUMNS = 14;

const ROLE_META: Record<
  TableModelRole,
  { label: string; dotClass: string }
> = {
  fact: { label: 'FACT', dotClass: 'bg-info' },
  dimension: { label: 'DIM', dotClass: 'bg-accent-violet' },
  staging: { label: 'STG', dotClass: 'bg-warn' },
  bridge: { label: 'BRG', dotClass: 'bg-ok' },
  unknown: { label: 'TBL', dotClass: 'bg-ink-muted' },
};

const SEVERITY_ACCENT: Record<'fail' | 'warn' | 'info', string> = {
  fail: 'bg-danger',
  warn: 'bg-warn',
  info: 'bg-info',
};

type TableModelFlowNode = Node<TableModelNodeData, 'tableModel'>;

export const TableModelNode = memo(function TableModelNode({
  data,
  selected,
}: NodeProps<TableModelFlowNode>) {
  const { table, direction, isHighlighted, highlightSeverity, findingCount, maxFindingSeverity } =
    data;
  const roleMeta = ROLE_META[table.role];
  const isHorizontal = direction === 'LR';
  const visibleColumns = table.columns.slice(0, MAX_VISIBLE_COLUMNS);
  const hiddenCount = Math.max(0, table.columns.length - MAX_VISIBLE_COLUMNS);

  const topAccentClass =
    isHighlighted && highlightSeverity
      ? SEVERITY_ACCENT[highlightSeverity]
      : maxFindingSeverity
        ? SEVERITY_ACCENT[maxFindingSeverity]
        : null;

  return (
    <div
      className={`w-[244px] rounded-xl border bg-surface studio-card overflow-hidden transition-all ${
        isHighlighted
          ? 'border-ink-primary ring-2 ring-ink-primary/40'
          : selected
            ? 'border-border-strong ring-1 ring-border-strong'
            : 'border-border-subtle hover:border-border-strong'
      }`}
    >
      {/* Barra superior semântica de 2px quando há achados do Linter */}
      {topAccentClass && <div className={`h-0.5 w-full ${topAccentClass}`} />}

      <Handle
        type="target"
        position={isHorizontal ? Position.Left : Position.Top}
        className="!w-2 !h-2 !border-[1.5px]"
      />
      <Handle
        type="source"
        position={isHorizontal ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !border-[1.5px]"
      />

      {/* Cabeçalho da Entidade */}
      <div className="px-2.5 py-2 bg-elevated/70 border-b border-border-subtle flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div
            className="font-mono text-[11px] font-semibold text-ink-primary truncate"
            title={table.name}
          >
            {table.name}
          </div>
          <div className="flex items-center gap-2 mt-0.5 text-[10px] font-mono text-ink-muted tabular-nums">
            <span>{table.columns.length} cols</span>
            {table.rowCount !== undefined && (
              <span>· {table.rowCount.toLocaleString('pt-BR')} linhas</span>
            )}
            {findingCount > 0 && (
              <span className="inline-flex items-center gap-1 text-ink-secondary">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    maxFindingSeverity ? SEVERITY_ACCENT[maxFindingSeverity] : 'bg-ink-muted'
                  }`}
                />
                {findingCount}
              </span>
            )}
          </div>
        </div>

        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-subtle bg-surface font-mono text-[9px] font-semibold text-ink-primary shrink-0">
          <span className={`w-1.5 h-1.5 rounded-full ${roleMeta.dotClass}`} />
          {roleMeta.label}
        </span>
      </div>

      {/* Lista de Colunas */}
      <div className="divide-y divide-border-subtle/50 bg-surface">
        {visibleColumns.length === 0 ? (
          <div className="px-2.5 py-2 text-[10px] font-mono text-ink-muted italic">
            Sem colunas declaradas
          </div>
        ) : (
          visibleColumns.map((col) => (
            <div
              key={col.name}
              className="px-2.5 py-1 flex items-center justify-between gap-2 text-[11px] leading-tight"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {col.isPrimaryKey ? (
                  <span title="Primary Key">
                    <KeyRound className="w-3 h-3 text-warn shrink-0" />
                  </span>
                ) : col.isForeignKey ? (
                  <span title="Foreign Key">
                    <Link2 className="w-3 h-3 text-info shrink-0" />
                  </span>
                ) : col.isPiiSuspect ? (
                  <span title="Possível coluna PII / LGPD">
                    <ShieldAlert className="w-3 h-3 text-danger shrink-0" />
                  </span>
                ) : (
                  <span className="w-3 h-3 shrink-0" aria-hidden="true" />
                )}
                <span
                  className={`font-mono truncate ${
                    col.isPrimaryKey
                      ? 'text-ink-primary font-semibold'
                      : col.isPiiSuspect
                        ? 'text-danger'
                        : 'text-ink-primary'
                  }`}
                  title={col.name}
                >
                  {col.name}
                </span>
              </div>
              <span
                className="font-mono text-[10px] text-ink-muted shrink-0 max-w-[92px] truncate"
                title={col.type}
              >
                {col.type}
              </span>
            </div>
          ))
        )}

        {hiddenCount > 0 && (
          <div className="px-2.5 py-1 text-[10px] font-mono text-ink-muted text-center bg-canvas/50">
            + {hiddenCount} coluna(s) oculta(s)
          </div>
        )}
      </div>
    </div>
  );
});
