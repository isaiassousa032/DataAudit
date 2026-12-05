import dagre from '@dagrejs/dagre';
import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import { computeDbtLineage } from '@/core/audit';
import type {
  DbtProjectAuditFinding,
  DbtProjectGraph,
  DbtProjectNode,
} from '@/core/types';

export type DbtLayoutDirection = 'LR' | 'TB';

export type DbtLineageRole = 'selected' | 'upstream' | 'downstream' | 'none';

export interface DbtFlowNodeData extends Record<string, unknown> {
  dbtNode: DbtProjectNode;
  direction: DbtLayoutDirection;
  lineageRole: DbtLineageRole;
  isHighlightedByFinding: boolean;
  highlightSeverity: 'fail' | 'warn' | 'info' | null;
  dimmed: boolean;
  findingCount: number;
  maxFindingSeverity: 'fail' | 'warn' | 'info' | null;
}

export const DBT_NODE_WIDTH = 224;
export const DBT_NODE_HEIGHT = 76;

function severityRank(sev: 'fail' | 'warn' | 'info' | null): number {
  if (sev === 'fail') return 3;
  if (sev === 'warn') return 2;
  if (sev === 'info') return 1;
  return 0;
}

export interface BuildDbtFlowParams {
  graph: DbtProjectGraph;
  findings: DbtProjectAuditFinding[];
  selectedNodeId: string | null;
  selectedFinding: DbtProjectAuditFinding | null;
  direction: DbtLayoutDirection;
}

export function buildDbtFlowElements({
  graph,
  findings,
  selectedNodeId,
  selectedFinding,
  direction,
}: BuildDbtFlowParams): {
  nodes: Node<DbtFlowNodeData>[];
  edges: Edge[];
} {
  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));
  dagreGraph.setGraph({
    rankdir: direction,
    nodesep: direction === 'LR' ? 42 : 48,
    ranksep: direction === 'LR' ? 92 : 74,
    marginx: 32,
    marginy: 32,
  });

  const findingCountByNode = new Map<string, number>();
  const maxSeverityByNode = new Map<string, 'fail' | 'warn' | 'info'>();
  for (const f of findings) {
    for (const id of f.affectedNodeIds) {
      findingCountByNode.set(id, (findingCountByNode.get(id) ?? 0) + 1);
      const prev = maxSeverityByNode.get(id) ?? null;
      if (severityRank(f.severity) > severityRank(prev)) {
        maxSeverityByNode.set(id, f.severity);
      }
    }
  }

  for (const n of graph.nodes) {
    dagreGraph.setNode(n.id, { width: DBT_NODE_WIDTH, height: DBT_NODE_HEIGHT });
  }
  const idSet = new Set(graph.nodes.map((n) => n.id));
  for (const e of graph.edges) {
    if (idSet.has(e.source) && idSet.has(e.target)) {
      dagreGraph.setEdge(e.source, e.target);
    }
  }

  dagre.layout(dagreGraph);

  const lineage = selectedNodeId ? computeDbtLineage(graph, selectedNodeId) : null;
  const findingSet = new Set(selectedFinding?.affectedNodeIds ?? []);
  const hasFocusFilter = Boolean(lineage || (selectedFinding && findingSet.size > 0));
  const isHorizontal = direction === 'LR';

  const nodes: Node<DbtFlowNodeData>[] = graph.nodes.map((dbtNode) => {
    const pos = dagreGraph.node(dbtNode.id);
    let lineageRole: DbtLineageRole = 'none';
    if (selectedNodeId === dbtNode.id) lineageRole = 'selected';
    else if (lineage?.upstream.has(dbtNode.id)) lineageRole = 'upstream';
    else if (lineage?.downstream.has(dbtNode.id)) lineageRole = 'downstream';

    const isHighlightedByFinding = findingSet.has(dbtNode.id);
    const isRelevant = lineageRole !== 'none' || isHighlightedByFinding;

    return {
      id: dbtNode.id,
      type: 'dbtNode',
      position: {
        x: (pos?.x ?? 0) - DBT_NODE_WIDTH / 2,
        y: (pos?.y ?? 0) - DBT_NODE_HEIGHT / 2,
      },
      sourcePosition: isHorizontal ? Position.Right : Position.Bottom,
      targetPosition: isHorizontal ? Position.Left : Position.Top,
      data: {
        dbtNode,
        direction,
        lineageRole,
        isHighlightedByFinding,
        highlightSeverity: isHighlightedByFinding ? (selectedFinding?.severity ?? null) : null,
        dimmed: hasFocusFilter && !isRelevant,
        findingCount: findingCountByNode.get(dbtNode.id) ?? 0,
        maxFindingSeverity: maxSeverityByNode.get(dbtNode.id) ?? null,
      },
    };
  });

  const edges: Edge[] = graph.edges
    .filter((e) => idSet.has(e.source) && idSet.has(e.target))
    .map((e) => {
      const inLineage = Boolean(lineage?.edgeIds.has(e.id));
      const inFinding =
        findingSet.size > 1 && findingSet.has(e.source) && findingSet.has(e.target);

      let strokeColor = 'var(--color-ink-muted)';
      let strokeWidth = 1.4;
      let opacity = hasFocusFilter ? 0.22 : 0.8;

      if (inFinding) {
        strokeColor =
          selectedFinding?.severity === 'fail' ? 'var(--color-danger)' : 'var(--color-warn)';
        strokeWidth = 2.2;
        opacity = 1;
      } else if (inLineage) {
        strokeColor = 'var(--color-info)';
        strokeWidth = 2.1;
        opacity = 1;
      }

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'smoothstep',
        animated: inLineage || inFinding,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 13,
          height: 13,
          color: strokeColor,
        },
        style: {
          stroke: strokeColor,
          strokeWidth,
          opacity,
        },
      };
    });

  return { nodes, edges };
}
