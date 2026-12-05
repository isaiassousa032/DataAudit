import dagre from '@dagrejs/dagre';
import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type {
  FkRuntimeCheckResult,
  ModelTable,
  SchemaModelGraph,
  SchemaModelLintFinding,
} from '@/core/types';

export type LayoutDirection = 'LR' | 'TB';

export interface TableModelNodeData extends Record<string, unknown> {
  table: ModelTable;
  direction: LayoutDirection;
  isHighlighted: boolean;
  highlightSeverity: 'fail' | 'warn' | 'info' | null;
  findingCount: number;
  maxFindingSeverity: 'fail' | 'warn' | 'info' | null;
}

export const TABLE_NODE_WIDTH = 244;
const HEADER_HEIGHT = 48;
const ROW_HEIGHT = 23;
const MAX_VISIBLE_COLUMNS = 14;
const FOOTER_OVERFLOW_HEIGHT = 24;
const BASE_PADDING = 14;

export function estimateTableNodeHeight(colCount: number): number {
  const visible = Math.min(colCount, MAX_VISIBLE_COLUMNS);
  const extra = colCount > MAX_VISIBLE_COLUMNS ? FOOTER_OVERFLOW_HEIGHT : 0;
  return HEADER_HEIGHT + Math.max(1, visible) * ROW_HEIGHT + extra + BASE_PADDING;
}

function severityRank(sev: 'fail' | 'warn' | 'info' | null): number {
  if (sev === 'fail') return 3;
  if (sev === 'warn') return 2;
  if (sev === 'info') return 1;
  return 0;
}

export interface BuildLayoutParams {
  graph: SchemaModelGraph;
  findings: SchemaModelLintFinding[];
  runtimeFkChecks: FkRuntimeCheckResult[];
  selectedFinding: SchemaModelLintFinding | null;
  direction: LayoutDirection;
}

/**
 * Gera nós e arestas posicionados via Dagre sem sobreposição,
 * aplicando realce semântico para findings do Linter e FKs órfãs no DuckDB.
 */
export function buildSchemaFlowElements({
  graph,
  findings,
  runtimeFkChecks,
  selectedFinding,
  direction,
}: BuildLayoutParams): {
  nodes: Node<TableModelNodeData>[];
  edges: Edge[];
} {
  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));
  dagreGraph.setGraph({
    rankdir: direction,
    nodesep: direction === 'LR' ? 48 : 56,
    ranksep: direction === 'LR' ? 128 : 84,
    marginx: 36,
    marginy: 36,
  });

  const findingCountByTable = new Map<string, number>();
  const maxSeverityByTable = new Map<string, 'fail' | 'warn' | 'info'>();
  for (const f of findings) {
    for (const tbl of f.affectedTables) {
      findingCountByTable.set(tbl, (findingCountByTable.get(tbl) ?? 0) + 1);
      const prev = maxSeverityByTable.get(tbl) ?? null;
      if (severityRank(f.severity) > severityRank(prev)) {
        maxSeverityByTable.set(tbl, f.severity);
      }
    }
  }

  const fkCheckMap = new Map<string, FkRuntimeCheckResult>(
    runtimeFkChecks.map((c) => [c.relationshipId, c])
  );

  const highlightedTables = new Set(selectedFinding?.affectedTables ?? []);
  const highlightedEdges = new Set(selectedFinding?.affectedRelationshipIds ?? []);

  for (const tbl of graph.tables) {
    dagreGraph.setNode(tbl.name, {
      width: TABLE_NODE_WIDTH,
      height: estimateTableNodeHeight(tbl.columns.length),
    });
  }

  const tableNameSet = new Set(graph.tables.map((t) => t.name));
  for (const rel of graph.relationships) {
    if (tableNameSet.has(rel.fromTable) && tableNameSet.has(rel.toTable)) {
      dagreGraph.setEdge(rel.fromTable, rel.toTable);
    }
  }

  dagre.layout(dagreGraph);

  const isHorizontal = direction === 'LR';

  const nodes: Node<TableModelNodeData>[] = graph.tables.map((tbl) => {
    const pos = dagreGraph.node(tbl.name);
    const height = estimateTableNodeHeight(tbl.columns.length);
    const isHighlighted = highlightedTables.has(tbl.name);

    return {
      id: tbl.name,
      type: 'tableModel',
      position: {
        x: (pos?.x ?? 0) - TABLE_NODE_WIDTH / 2,
        y: (pos?.y ?? 0) - height / 2,
      },
      sourcePosition: isHorizontal ? Position.Right : Position.Bottom,
      targetPosition: isHorizontal ? Position.Left : Position.Top,
      data: {
        table: tbl,
        direction,
        isHighlighted,
        highlightSeverity: isHighlighted ? (selectedFinding?.severity ?? null) : null,
        findingCount: findingCountByTable.get(tbl.name) ?? 0,
        maxFindingSeverity: maxSeverityByTable.get(tbl.name) ?? null,
      },
    };
  });

  const edges: Edge[] = graph.relationships
    .filter((rel) => tableNameSet.has(rel.fromTable) && tableNameSet.has(rel.toTable))
    .map((rel) => {
      const fkCheck = fkCheckMap.get(rel.id);
      const isBrokenFk = fkCheck?.status === 'fail';
      const isVerifiedOk = fkCheck?.status === 'pass';
      const isEdgeHighlighted = highlightedEdges.has(rel.id);

      let strokeColor = 'var(--color-ink-muted)';
      let strokeWidth = 1.5;
      let labelColor = 'var(--color-ink-secondary)';

      if (isBrokenFk) {
        strokeColor = 'var(--color-danger)';
        strokeWidth = 2.25;
        labelColor = 'var(--color-danger)';
      } else if (isEdgeHighlighted) {
        strokeColor =
          selectedFinding?.severity === 'fail'
            ? 'var(--color-danger)'
            : selectedFinding?.severity === 'warn'
              ? 'var(--color-warn)'
              : 'var(--color-info)';
        strokeWidth = 2.25;
        labelColor = 'var(--color-ink-primary)';
      } else if (isVerifiedOk) {
        strokeColor = 'var(--color-ok)';
        strokeWidth = 1.75;
        labelColor = 'var(--color-ok)';
      }

      const baseLabel =
        rel.fromColumn.toLowerCase() === rel.toColumn.toLowerCase()
          ? rel.fromColumn
          : `${rel.fromColumn} → ${rel.toColumn}`;
      const label = isBrokenFk
        ? `${baseLabel} · ${fkCheck.orphanRowCount.toLocaleString('pt-BR')} órfão${fkCheck.orphanRowCount === 1 ? '' : 's'}`
        : baseLabel;

      return {
        id: rel.id,
        source: rel.fromTable,
        target: rel.toTable,
        type: 'smoothstep',
        animated: isBrokenFk || isEdgeHighlighted,
        label,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: strokeColor,
        },
        style: {
          stroke: strokeColor,
          strokeWidth,
        },
        labelStyle: {
          fontSize: 10,
          fontFamily: 'var(--font-mono)',
          fontWeight: isBrokenFk || isEdgeHighlighted ? 600 : 500,
          fill: labelColor,
        },
        labelBgStyle: {
          fill: 'var(--color-surface)',
          stroke: isBrokenFk ? 'var(--color-danger)' : 'var(--color-border-subtle)',
          strokeWidth: 1,
        },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 4,
      };
    });

  return { nodes, edges };
}
