import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { DbtNodeLayer } from '@/core/types';
import type { DbtFlowNodeData } from './dbtDagreLayout';

const LAYER_META: Record<DbtNodeLayer, { label: string; dotClass: string }> = {
  source: { label: 'SRC', dotClass: 'bg-warn' },
  seed: { label: 'SEED', dotClass: 'bg-ink-muted' },
  staging: { label: 'STG', dotClass: 'bg-info' },
  intermediate: { label: 'INT', dotClass: 'bg-accent-violet' },
  mart: { label: 'MART', dotClass: 'bg-ok' },
  snapshot: { label: 'SNAP', dotClass: 'bg-pink' },
  exposure: { label: 'EXP', dotClass: 'bg-ink-secondary' },
  other: { label: 'MDL', dotClass: 'bg-ink-muted' },
};

const SEVERITY_ACCENT: Record<'fail' | 'warn' | 'info', string> = {
  fail: 'bg-danger',
  warn: 'bg-warn',
  info: 'bg-info',
};

type DbtFlowNode = Node<DbtFlowNodeData, 'dbtNode'>;

export const DbtNodeCard = memo(function DbtNodeCard({ data }: NodeProps<DbtFlowNode>) {
  const {
    dbtNode,
    direction,
    lineageRole,
    isHighlightedByFinding,
    highlightSeverity,
    dimmed,
    findingCount,
    maxFindingSeverity,
  } = data;

  const layerMeta = LAYER_META[dbtNode.layer];
  const isHorizontal = direction === 'LR';
  const topBar =
    isHighlightedByFinding && highlightSeverity
      ? SEVERITY_ACCENT[highlightSeverity]
      : maxFindingSeverity
        ? SEVERITY_ACCENT[maxFindingSeverity]
        : null;

  const borderRing =
    lineageRole === 'selected' || isHighlightedByFinding
      ? 'border-ink-primary ring-2 ring-ink-primary/40'
      : lineageRole === 'upstream' || lineageRole === 'downstream'
        ? 'border-info ring-1 ring-info/40'
        : 'border-border-subtle hover:border-border-strong';

  return (
    <div
      className={`w-[224px] rounded-xl border bg-surface studio-card overflow-hidden transition-all ${borderRing} ${
        dimmed ? 'opacity-30' : 'opacity-100'
      }`}
    >
      {topBar && <div className={`h-0.5 w-full ${topBar}`} />}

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

      <div className="px-2.5 py-2 space-y-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="font-mono text-[11px] font-semibold text-ink-primary truncate"
            title={dbtNode.name}
          >
            {dbtNode.name}
          </span>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-subtle bg-elevated font-mono text-[9px] font-semibold text-ink-primary shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${layerMeta.dotClass}`} />
            {layerMeta.label}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-ink-muted">
          <span className="truncate">{dbtNode.materialization}</span>
          <div className="flex items-center gap-2 shrink-0 tabular-nums">
            {dbtNode.modelTests.length > 0 && (
              <span title={`${dbtNode.modelTests.length} teste(s) dbt`}>
                {dbtNode.modelTests.length}t
              </span>
            )}
            {findingCount > 0 && (
              <span
                className="inline-flex items-center gap-1 text-ink-primary"
                title={`${findingCount} achado(s) na auditoria`}
              >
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
      </div>
    </div>
  );
});
