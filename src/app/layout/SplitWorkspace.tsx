import type { ReactNode } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';

export interface SplitWorkspaceProps {
  direction?: 'horizontal' | 'vertical';
  autoSaveId?: string;
  defaultSizes?: [number, number];
  minSizes?: [number, number];
  first: ReactNode;
  second: ReactNode;
  className?: string;
}

export function ResizeHandle({
  direction = 'horizontal',
}: {
  direction?: 'horizontal' | 'vertical';
}) {
  const isHorizontal = direction === 'horizontal';
  return (
    <PanelResizeHandle
      className={
        isHorizontal
          ? 'w-1 bg-border-subtle hover:bg-border-strong data-[resize-handle-active]:bg-ink-muted transition-colors cursor-col-resize'
          : 'h-1 bg-border-subtle hover:bg-border-strong data-[resize-handle-active]:bg-ink-muted transition-colors cursor-row-resize'
      }
    />
  );
}

export function SplitWorkspace({
  direction = 'horizontal',
  autoSaveId,
  defaultSizes = [26, 74],
  minSizes = [16, 30],
  first,
  second,
  className = '',
}: SplitWorkspaceProps) {
  return (
    <PanelGroup
      direction={direction}
      autoSaveId={autoSaveId}
      className={`h-full w-full ${className}`}
    >
      <Panel defaultSize={defaultSizes[0]} minSize={minSizes[0]} className="min-w-0 min-h-0">
        {first}
      </Panel>
      <ResizeHandle direction={direction} />
      <Panel defaultSize={defaultSizes[1]} minSize={minSizes[1]} className="min-w-0 min-h-0">
        {second}
      </Panel>
    </PanelGroup>
  );
}
