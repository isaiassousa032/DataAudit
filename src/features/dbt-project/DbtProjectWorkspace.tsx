import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FolderGit2,
  FolderOpen,
  GitMerge,
  Info,
  LayoutGrid,
  Loader2,
  Maximize2,
  Sparkles,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  auditDbtProject,
  computeDbtLineage,
  createDemoDbtProjectFiles,
  parseDbtProjectFiles,
  sanitizeDbtSqlForLinter,
} from '@/core/audit';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
} from '@/core/exporters';
import type {
  DbtProjectAuditFinding,
  DbtProjectAuditReport,
  DbtProjectFileEntry,
  DbtProjectGraph,
} from '@/core/types';
import { Badge, Button } from '@/shared/ui';
import {
  buildDbtFlowElements,
  type DbtFlowNodeData,
  type DbtLayoutDirection,
} from './dbtDagreLayout';
import { DbtNodeCard } from './DbtNodeCard';

type InspectorTab = 'audit' | 'model' | 'schema_yml' | 'export';
type FindingFilter = 'all' | 'fail' | 'warn';

const NODE_TYPES = {
  dbtNode: DbtNodeCard,
};

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function DbtProjectInner() {
  const { preferences, openInvestigationSql, openSqlInJoinAudit, openAiWithPrompt } =
    useAuditStore();
  const { fitView } = useReactFlow();
  const webDirInputRef = useRef<HTMLInputElement | null>(null);

  const [graph, setGraph] = useState<DbtProjectGraph | null>(null);
  const [auditReport, setAuditReport] = useState<DbtProjectAuditReport | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [direction, setDirection] = useState<DbtLayoutDirection>('LR');
  const [activeTab, setActiveTab] = useState<InspectorTab>('audit');
  const [findingFilter, setFindingFilter] = useState<FindingFilter>('all');
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedYaml, setCopiedYaml] = useState(false);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<DbtFlowNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const selectedFinding = useMemo<DbtProjectAuditFinding | null>(
    () => auditReport?.findings.find((f) => f.id === selectedFindingId) ?? null,
    [auditReport, selectedFindingId]
  );

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId]
  );

  const selectedLineage = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    return computeDbtLineage(graph, selectedNodeId);
  }, [graph, selectedNodeId]);

  const applyCanvas = useCallback(
    (
      nextGraph: DbtProjectGraph,
      nextFindings: DbtProjectAuditFinding[],
      nextNodeId: string | null,
      nextFinding: DbtProjectAuditFinding | null,
      nextDirection: DbtLayoutDirection,
      shouldFit: boolean
    ) => {
      const built = buildDbtFlowElements({
        graph: nextGraph,
        findings: nextFindings,
        selectedNodeId: nextNodeId,
        selectedFinding: nextFinding,
        direction: nextDirection,
      });
      setNodes(built.nodes);
      setEdges(built.edges);
      if (shouldFit && built.nodes.length > 0) {
        setTimeout(() => {
          void fitView({ duration: 260, padding: 0.22 });
        }, 60);
      }
    },
    [fitView, setEdges, setNodes]
  );

  const analyzeFiles = useCallback(
    async (files: DbtProjectFileEntry[], label: string) => {
      setLoading(true);
      setStatusMessage(null);
      try {
        const parsed = parseDbtProjectFiles(files, label);
        const report = await auditDbtProject(parsed);
        setGraph(parsed);
        setAuditReport(report);
        setSelectedNodeId(null);
        setSelectedFindingId(null);
        applyCanvas(parsed, report.findings, null, null, direction, true);
        setActiveTab('audit');
        setStatusMessage(
          `Projeto "${parsed.projectName}" carregado (${parsed.stats.totalModels} modelos, ${parsed.stats.totalSources} sources, ${parsed.edges.length} dependências).`
        );
      } catch (err) {
        setStatusMessage(
          err instanceof Error ? `Falha ao analisar projeto dbt: ${err.message}` : 'Erro no parser dbt.'
        );
      } finally {
        setLoading(false);
      }
    },
    [applyCanvas, direction]
  );

  useEffect(() => {
    if (!graph) return;
    applyCanvas(
      graph,
      auditReport?.findings ?? [],
      selectedNodeId,
      selectedFinding,
      direction,
      false
    );
  }, [applyCanvas, auditReport, direction, graph, selectedFinding, selectedNodeId]);

  const handleLoadDemo = useCallback(async () => {
    await analyzeFiles(createDemoDbtProjectFiles(), 'dataaudit_ecommerce');
  }, [analyzeFiles]);

  const handleOpenFolder = useCallback(async () => {
    const bridge = window.dataAuditBridge;
    if (bridge?.pickDirectory && bridge?.scanDbtProjectFolder) {
      setLoading(true);
      try {
        const dirPath = await bridge.pickDirectory('Selecionar pasta raiz do projeto dbt');
        if (!dirPath) {
          setLoading(false);
          return;
        }
        const scan = await bridge.scanDbtProjectFolder(dirPath);
        await analyzeFiles(scan.files, scan.projectName);
      } catch (err) {
        setStatusMessage(
          err instanceof Error ? `Erro ao ler pasta dbt: ${err.message}` : 'Erro ao ler pasta dbt.'
        );
        setLoading(false);
      }
    } else {
      webDirInputRef.current?.click();
    }
  }, [analyzeFiles]);

  const handleWebFolderPicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const fileList = e.target.files;
      if (!fileList || fileList.length === 0) return;
      setLoading(true);
      try {
        const entries: DbtProjectFileEntry[] = [];
        let rootName = 'projeto_dbt';
        for (const file of Array.from(fileList)) {
          const rel = (
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
          ).replace(/\\/g, '/');
          if (entries.length === 0 && rel.includes('/')) {
            rootName = rel.split('/')[0];
          }
          const lower = rel.toLowerCase();
          if (
            lower.includes('/.git/') ||
            lower.includes('/node_modules/') ||
            lower.includes('/dbt_packages/') ||
            lower.includes('/.venv/') ||
            lower.includes('/target/compiled/') ||
            lower.includes('/target/run/')
          ) {
            continue;
          }
          const isAllowed =
            /(^|\/)dbt_project\.ya?ml$/i.test(lower) ||
            /(^|\/)target\/manifest\.json$/i.test(lower) ||
            /\.(sql|ya?ml|csv)$/i.test(lower);
          if (!isAllowed || file.size > 15 * 1024 * 1024) continue;
          const content = await file.text();
          entries.push({ relativePath: rel, content });
          if (entries.length >= 600) break;
        }
        await analyzeFiles(entries, rootName);
      } catch (err) {
        setStatusMessage(
          err instanceof Error ? `Falha ao ler pasta selecionada: ${err.message}` : 'Erro ao ler pasta.'
        );
        setLoading(false);
      } finally {
        e.target.value = '';
      }
    },
    [analyzeFiles]
  );

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node<DbtFlowNodeData>) => {
      const nextId = selectedNodeId === node.id ? null : node.id;
      setSelectedNodeId(nextId);
      setSelectedFindingId(null);
      if (nextId) {
        setActiveTab('model');
      }
    },
    [selectedNodeId]
  );

  const handleFocusFinding = useCallback(
    (finding: DbtProjectAuditFinding) => {
      const nextId = selectedFindingId === finding.id ? null : finding.id;
      setSelectedFindingId(nextId);
      setSelectedNodeId(null);
      if (nextId && finding.affectedNodeIds.length > 0) {
        setTimeout(() => {
          void fitView({
            nodes: finding.affectedNodeIds.map((id) => ({ id })),
            duration: 300,
            padding: 0.35,
          });
        }, 40);
      }
    },
    [fitView, selectedFindingId]
  );

  const handleToggleDirection = useCallback(() => {
    const nextDir: DbtLayoutDirection = direction === 'LR' ? 'TB' : 'LR';
    setDirection(nextDir);
    if (graph) {
      applyCanvas(
        graph,
        auditReport?.findings ?? [],
        selectedNodeId,
        selectedFinding,
        nextDir,
        true
      );
    }
  }, [applyCanvas, auditReport, direction, graph, selectedFinding, selectedNodeId]);

  const handleAutoLayout = useCallback(() => {
    if (!graph) return;
    applyCanvas(
      graph,
      auditReport?.findings ?? [],
      selectedNodeId,
      selectedFinding,
      direction,
      true
    );
  }, [applyCanvas, auditReport, direction, graph, selectedFinding, selectedNodeId]);

  const handleCopyYaml = useCallback(async () => {
    if (!auditReport) return;
    await navigator.clipboard.writeText(auditReport.missingSchemaYaml);
    setCopiedYaml(true);
    setTimeout(() => setCopiedYaml(false), 1800);
  }, [auditReport]);

  const handleExportReport = useCallback(
    (format: 'md' | 'json') => {
      if (!graph || !auditReport) return;
      const payload = {
        dbtProject: graph,
        dbtAudit: auditReport,
        options: {
          redactRowSamples: preferences.redactSamplesInExports,
          title: `Auditoria de Projeto dbt — ${graph.projectName}`,
        },
      };
      if (format === 'md') {
        triggerDownload(
          `dataaudit_dbt_${graph.projectName}.md`,
          exportAuditReportToMarkdown(payload),
          'text/markdown;charset=utf-8'
        );
      } else {
        triggerDownload(
          `dataaudit_dbt_${graph.projectName}.json`,
          exportAuditReportToJson(payload),
          'application/json;charset=utf-8'
        );
      }
    },
    [auditReport, graph, preferences.redactSamplesInExports]
  );

  const filteredFindings = useMemo(() => {
    const all = auditReport?.findings ?? [];
    if (findingFilter === 'fail') return all.filter((f) => f.severity === 'fail');
    if (findingFilter === 'warn') return all.filter((f) => f.severity === 'warn');
    return all;
  }, [auditReport, findingFilter]);

  const scoreTone: 'green' | 'amber' | 'red' = !auditReport
    ? 'green'
    : auditReport.score >= 85
      ? 'green'
      : auditReport.score >= 55
        ? 'amber'
        : 'red';

  const nodeMap = useMemo(
    () => new Map((graph?.nodes ?? []).map((n) => [n.id, n])),
    [graph]
  );

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Input oculto para fallback Web (webkitdirectory) */}
      <input
        ref={webDirInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => void handleWebFolderPicked(e)}
      />

      {/* Header Toolbar */}
      <div className="px-4 py-3 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
            <FolderGit2 className="w-4 h-4 text-ink-secondary shrink-0" />
            Projetos dbt (DAG &amp; Auditoria)
          </h1>
          <p className="text-[11px] text-ink-muted mt-0.5 truncate">
            Leitor local de projetos dbt: grafo de lineage upstream/downstream, 8 regras de
            auditoria e gerador de schema.yml.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="primary"
            icon={
              loading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )
            }
            disabled={loading}
            onClick={() => void handleLoadDemo()}
          >
            Projeto Demo dbt
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen className="w-3.5 h-3.5" />}
            disabled={loading}
            onClick={() => void handleOpenFolder()}
          >
            Abrir Pasta dbt
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<LayoutGrid className="w-3.5 h-3.5" />}
            disabled={!graph}
            onClick={handleAutoLayout}
          >
            Auto-Layout
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Download className="w-3.5 h-3.5" />}
            disabled={!auditReport}
            onClick={() => handleExportReport('md')}
            title="Exportar relatório Markdown"
          >
            MD
          </Button>
        </div>
      </div>

      {/* Feedback strip */}
      {statusMessage && (
        <div className="px-4 py-1.5 bg-elevated/70 border-b border-border-subtle text-[11px] text-ink-secondary flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-[10px] font-mono text-ink-muted hover:text-ink-primary cursor-pointer"
          >
            Ocultar
          </button>
        </div>
      )}

      {/* Main Split: DAG Canvas + Right Inspector */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left: Interactive dbt DAG */}
        <div className="flex-1 min-h-[340px] flex flex-col bg-inset overflow-hidden">
          {graph && graph.nodes.length > 0 && (
            <div className="px-3 py-1.5 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono min-w-0">
                <span className="text-ink-primary font-semibold truncate">{graph.projectName}</span>
                <span className="text-ink-muted">·</span>
                <span className="text-ink-secondary tabular-nums">
                  {graph.stats.totalModels} modelos · {graph.stats.totalSources} sources
                </span>
                {graph.loadedFromManifest && (
                  <Badge tone="cyan" className="text-[10px] py-0">
                    manifest.json
                  </Badge>
                )}
                {auditReport && (
                  <Badge tone={scoreTone} className="text-[10px] py-0">
                    Score {auditReport.score}/100
                  </Badge>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {(selectedNodeId || selectedFindingId) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(null);
                      setSelectedFindingId(null);
                    }}
                    className="h-6 px-2 rounded text-[10px] font-mono text-info hover:bg-elevated cursor-pointer"
                  >
                    Limpar foco
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleToggleDirection}
                  className="h-6 px-2 rounded border border-border-subtle bg-elevated/70 hover:bg-elevated text-[11px] font-mono text-ink-secondary hover:text-ink-primary inline-flex items-center gap-1 cursor-pointer"
                  title="Alternar direção do DAG (LR / TB)"
                >
                  {direction === 'LR' ? (
                    <>
                      <ArrowLeftRight className="w-3 h-3" /> LR
                    </>
                  ) : (
                    <>
                      <ArrowDownUp className="w-3 h-3" /> TB
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void fitView({ duration: 260, padding: 0.22 })}
                  className="h-6 px-2 rounded border border-border-subtle bg-elevated/70 hover:bg-elevated text-[11px] font-mono text-ink-secondary hover:text-ink-primary inline-flex items-center gap-1 cursor-pointer"
                  title="Enquadrar DAG completo"
                >
                  <Maximize2 className="w-3 h-3" /> Fit
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0 relative">
            {!graph || graph.nodes.length === 0 ? (
              <div className="h-full w-full flex items-center justify-center p-6">
                <div className="max-w-md w-full rounded-xl border border-border-subtle bg-surface p-6 text-center space-y-4 studio-card">
                  <div className="w-10 h-10 rounded-xl bg-elevated border border-border-subtle mx-auto flex items-center justify-center">
                    <FolderGit2 className="w-5 h-5 text-ink-secondary" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-sm font-semibold text-ink-primary">
                      Nenhum projeto dbt carregado
                    </h2>
                    <p className="text-xs text-ink-muted leading-relaxed">
                      Selecione uma pasta local contendo{' '}
                      <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                        dbt_project.yml
                      </code>{' '}
                      e modelos{' '}
                      <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                        .sql
                      </code>{' '}
                      (sem precisar ter o CLI dbt instalado), ou carregue o Projeto Demo.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Sparkles className="w-3.5 h-3.5" />}
                      disabled={loading}
                      onClick={() => void handleLoadDemo()}
                    >
                      Carregar Projeto Demo dbt
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<FolderOpen className="w-3.5 h-3.5" />}
                      disabled={loading}
                      onClick={() => void handleOpenFolder()}
                    >
                      Abrir Pasta Local
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onNodeClick={handleNodeClick}
                className={preferences.theme}
                fitView
                fitViewOptions={{ padding: 0.22 }}
                minZoom={0.18}
                maxZoom={1.8}
                proOptions={{ hideAttribution: true }}
              >
                <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
                <Controls showInteractive={false} />
                <MiniMap pannable zoomable style={{ width: 140, height: 96 }} />
              </ReactFlow>
            )}
          </div>
        </div>

        {/* Right: Inspector Panel */}
        <aside className="w-full lg:w-[356px] xl:w-[396px] shrink-0 border-t lg:border-t-0 lg:border-l border-border-subtle bg-surface flex flex-col min-h-0">
          {/* Tabs */}
          <div className="px-2 pt-2 border-b border-border-subtle flex items-center gap-1 shrink-0 overflow-x-auto">
            {(
              [
                { id: 'audit', label: `Auditoria (${auditReport?.findings.length ?? 0})` },
                { id: 'model', label: 'Modelo & Lineage' },
                { id: 'schema_yml', label: 'schema.yml' },
                { id: 'export', label: 'Resumo' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-2.5 py-2 text-[11px] font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                  activeTab === tab.id
                    ? 'border-ink-primary text-ink-primary'
                    : 'border-transparent text-ink-muted hover:text-ink-primary'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
            {/* TAB 1: AUDITORIA (8 REGRAS) */}
            {activeTab === 'audit' && (
              <>
                {auditReport ? (
                  <>
                    <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Saúde do Projeto dbt
                        </span>
                        <div className="text-lg font-bold font-mono text-ink-primary tabular-nums">
                          {auditReport.score}
                          <span className="text-xs font-normal text-ink-muted">/100</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={auditReport.counts.fail > 0 ? 'red' : 'neutral'}>
                          {auditReport.counts.fail} crítico
                        </Badge>
                        <Badge tone={auditReport.counts.warn > 0 ? 'amber' : 'neutral'}>
                          {auditReport.counts.warn} alerta
                        </Badge>
                        <Badge tone={auditReport.counts.info > 0 ? 'cyan' : 'neutral'}>
                          {auditReport.counts.info} info
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-border-subtle">
                        <div className="flex items-center gap-1">
                          {(
                            [
                              ['all', 'Todos'],
                              ['fail', 'Críticos'],
                              ['warn', 'Alertas'],
                            ] as const
                          ).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setFindingFilter(key)}
                              className={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer border transition-colors ${
                                findingFilter === key
                                  ? 'bg-elevated border-border-strong text-ink-primary'
                                  : 'border-transparent text-ink-muted hover:text-ink-primary'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {selectedFindingId && (
                          <button
                            type="button"
                            onClick={() => setSelectedFindingId(null)}
                            className="text-[10px] font-mono text-ink-muted hover:text-ink-primary cursor-pointer"
                          >
                            Limpar foco
                          </button>
                        )}
                      </div>
                    </div>

                    {filteredFindings.length === 0 ? (
                      <div className="rounded-xl border border-border-subtle bg-canvas p-5 text-center space-y-1.5">
                        <CheckCircle2 className="w-5 h-5 text-ok mx-auto" />
                        <div className="text-xs font-semibold text-ink-primary">
                          Nenhum achado neste filtro
                        </div>
                        <p className="text-[11px] text-ink-muted">
                          O projeto atende às regras selecionadas de governança, DAG e qualidade SQL.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {filteredFindings.map((finding) => {
                          const isFocused = selectedFindingId === finding.id;
                          const tone =
                            finding.severity === 'fail'
                              ? 'red'
                              : finding.severity === 'warn'
                                ? 'amber'
                                : 'cyan';
                          return (
                            <div
                              key={finding.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => handleFocusFinding(finding)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleFocusFinding(finding);
                                }
                              }}
                              className={`w-full text-left rounded-xl border p-3 space-y-1.5 transition-all cursor-pointer ${
                                isFocused
                                  ? 'bg-elevated border-ink-primary shadow-[var(--da-shadow-card)]'
                                  : 'bg-canvas border-border-subtle hover:border-border-strong'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {finding.severity === 'fail' ? (
                                    <AlertCircle className="w-3.5 h-3.5 text-danger shrink-0" />
                                  ) : finding.severity === 'warn' ? (
                                    <AlertTriangle className="w-3.5 h-3.5 text-warn shrink-0" />
                                  ) : (
                                    <Info className="w-3.5 h-3.5 text-info shrink-0" />
                                  )}
                                  <span className="text-xs font-semibold text-ink-primary leading-snug">
                                    {finding.title}
                                  </span>
                                </div>
                                <Badge tone={tone} className="text-[9px] py-0 shrink-0">
                                  {finding.severity.toUpperCase()}
                                </Badge>
                              </div>
                              <div className="text-[11px] text-ink-secondary leading-relaxed">
                                {finding.detail}
                              </div>
                              <div className="text-[11px] text-ink-muted leading-relaxed pt-1 border-t border-border-subtle/70">
                                <strong className="text-ink-secondary font-medium">Ação:</strong>{' '}
                                {finding.recommendation}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                                <div className="flex flex-wrap gap-1">
                                  {finding.affectedNodeIds.map((id) => (
                                    <code
                                      key={id}
                                      className="px-1.5 py-0.5 rounded bg-elevated border border-border-subtle font-mono text-[10px] text-ink-primary"
                                    >
                                      {nodeMap.get(id)?.name ?? id}
                                    </code>
                                  ))}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[9px] text-ink-muted">
                                    {finding.ruleId}
                                  </span>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    className="h-6 px-2 text-[10px]"
                                    icon={<Bot className="w-3 h-3" />}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const affectedNames = finding.affectedNodeIds
                                        .map((id) => nodeMap.get(id)?.name ?? id)
                                        .join(', ');
                                      openAiWithPrompt(
                                        `Na auditoria do projeto dbt "${graph?.projectName ?? 'dbt'}" (regra ${finding.ruleId} · ${finding.severity.toUpperCase()}): "${finding.title}". Modelos afetados: ${affectedNames || 'projeto'}. Detalhe: ${finding.detail}. Como corrigir seguindo as boas práticas do dbt (schema.yml, ref/source, camadas staging/intermediate/marts)?`,
                                        { autoSend: true }
                                      );
                                    }}
                                  >
                                    IA
                                  </Button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-border-subtle bg-canvas p-5 text-center space-y-1.5">
                    <div className="text-xs font-medium text-ink-primary">
                      Aguardando projeto dbt
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      Clique em <strong>Projeto Demo dbt</strong> ou <strong>Abrir Pasta dbt</strong>{' '}
                      para inspecionar o DAG e auditar os modelos.
                    </p>
                  </div>
                )}
              </>
            )}

            {/* TAB 2: INSPETOR DE MODELO & LINEAGE */}
            {activeTab === 'model' && (
              <>
                {selectedNode && selectedLineage ? (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold text-ink-primary truncate">
                            {selectedNode.name}
                          </div>
                          {selectedNode.relativePath && (
                            <div className="font-mono text-[10px] text-ink-muted truncate mt-0.5">
                              {selectedNode.relativePath}
                            </div>
                          )}
                        </div>
                        <Badge tone="neutral" className="text-[10px] py-0 shrink-0">
                          {selectedNode.layer.toUpperCase()} · {selectedNode.materialization}
                        </Badge>
                      </div>

                      {selectedNode.description && (
                        <p className="text-[11px] text-ink-secondary leading-relaxed">
                          {selectedNode.description}
                        </p>
                      )}

                      {selectedNode.uniqueKey && (
                        <div className="text-[11px] font-mono text-ink-secondary">
                          unique_key:{' '}
                          <code className="px-1 rounded bg-elevated text-ink-primary">
                            {selectedNode.uniqueKey}
                          </code>
                        </div>
                      )}

                      {selectedNode.rawSql && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border-subtle">
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Code2 className="w-3.5 h-3.5" />}
                            onClick={() =>
                              openInvestigationSql(sanitizeDbtSqlForLinter(selectedNode.rawSql!))
                            }
                          >
                            SQL Workbench
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<GitMerge className="w-3.5 h-3.5" />}
                            onClick={() =>
                              openSqlInJoinAudit(sanitizeDbtSqlForLinter(selectedNode.rawSql!))
                            }
                          >
                            JOINs &amp; Linter
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* Lineage Upstream & Downstream */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-xl border border-border-subtle bg-canvas p-2.5 space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Upstream ({selectedLineage.upstream.size})
                        </div>
                        {selectedLineage.upstream.size === 0 ? (
                          <div className="text-[11px] text-ink-muted">Nenhum ancestral</div>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {Array.from(selectedLineage.upstream).map((id) => (
                              <button
                                key={id}
                                type="button"
                                onClick={() => setSelectedNodeId(id)}
                                className="px-1.5 py-0.5 rounded bg-elevated hover:bg-border-subtle border border-border-subtle font-mono text-[10px] text-ink-primary cursor-pointer"
                              >
                                {nodeMap.get(id)?.name ?? id}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="rounded-xl border border-border-subtle bg-canvas p-2.5 space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Downstream ({selectedLineage.downstream.size})
                        </div>
                        {selectedLineage.downstream.size === 0 ? (
                          <div className="text-[11px] text-ink-muted">Sem dependentes</div>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {Array.from(selectedLineage.downstream).map((id) => (
                              <button
                                key={id}
                                type="button"
                                onClick={() => setSelectedNodeId(id)}
                                className="px-1.5 py-0.5 rounded bg-elevated hover:bg-border-subtle border border-border-subtle font-mono text-[10px] text-ink-primary cursor-pointer"
                              >
                                {nodeMap.get(id)?.name ?? id}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Testes / Colunas documentadas */}
                    {selectedNode.columns.length > 0 && (
                      <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Colunas &amp; Testes YAML ({selectedNode.columns.length})
                        </div>
                        <div className="space-y-1.5">
                          {selectedNode.columns.map((col) => (
                            <div
                              key={col.name}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="font-mono text-ink-primary truncate">
                                {col.name}
                              </span>
                              <div className="flex flex-wrap gap-1">
                                {col.tests.length > 0 ? (
                                  col.tests.map((t, idx) => (
                                    <Badge key={idx} tone="green" className="text-[9px] py-0">
                                      {t}
                                    </Badge>
                                  ))
                                ) : (
                                  <span className="text-[10px] text-ink-muted">sem testes</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* SQL Bruto do Modelo */}
                    {selectedNode.rawSql && (
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Código SQL / Jinja
                        </div>
                        <pre className="rounded-xl border border-border-subtle bg-inset p-3 font-mono text-[11px] text-ink-primary overflow-x-auto max-h-[260px] leading-relaxed">
                          {selectedNode.rawSql}
                        </pre>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-border-subtle bg-canvas p-5 text-center space-y-1.5">
                    <div className="text-xs font-medium text-ink-primary">
                      Clique em qualquer nó no DAG
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      Ao selecionar um modelo, source ou snapshot, o DataAudit destaca sua cadeia
                      completa de <strong>Upstream</strong> e <strong>Downstream</strong> e exibe o
                      SQL e testes YAML aqui.
                    </p>
                  </div>
                )}
              </>
            )}

            {/* TAB 3: GERAR SCHEMA.YML FALTANTE */}
            {activeTab === 'schema_yml' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink-primary">
                    Esqueleto schema.yml (Modelos sem Doc)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        copiedYaml ? (
                          <Check className="w-3.5 h-3.5 text-ok" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )
                      }
                      disabled={!auditReport}
                      onClick={() => void handleCopyYaml()}
                    >
                      {copiedYaml ? 'Copiado' : 'Copiar'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={!auditReport}
                      onClick={() =>
                        auditReport &&
                        triggerDownload(
                          'schema_missing_models.yml',
                          auditReport.missingSchemaYaml,
                          'text/yaml;charset=utf-8'
                        )
                      }
                    >
                      .yml
                    </Button>
                  </div>
                </div>
                <pre className="rounded-xl border border-border-subtle bg-inset p-3 font-mono text-[11px] text-ink-primary overflow-x-auto max-h-[420px] leading-relaxed">
                  {auditReport?.missingSchemaYaml ?? '# Carregue um projeto dbt para gerar o YAML.'}
                </pre>
              </div>
            )}

            {/* TAB 4: RESUMO & EXPORTAÇÃO */}
            {activeTab === 'export' && (
              <div className="space-y-3">
                {graph && (
                  <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                    <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                      <div className="text-[10px] text-ink-muted">Modelos</div>
                      <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
                        {graph.stats.totalModels}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                      <div className="text-[10px] text-ink-muted">Documentados</div>
                      <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
                        {graph.stats.documentedModels}/{graph.stats.totalModels}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                      <div className="text-[10px] text-ink-muted">Com Testes YAML</div>
                      <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
                        {graph.stats.testedModels}/{graph.stats.totalModels}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                      <div className="text-[10px] text-ink-muted">Sources / Snapshots</div>
                      <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
                        {graph.stats.totalSources} / {graph.stats.totalSnapshots}
                      </div>
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2">
                  <div className="text-xs font-semibold text-ink-primary">
                    Exportar Auditoria dbt (PR / Documentação)
                  </div>
                  <p className="text-[11px] text-ink-muted leading-relaxed">
                    Exporta o score, cobertura de documentação/testes e todos os achados das 8
                    regras em Markdown ou JSON estruturado (100% metadata-only).
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={!auditReport}
                      onClick={() => handleExportReport('md')}
                    >
                      Exportar Markdown
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={!auditReport}
                      onClick={() => handleExportReport('json')}
                    >
                      Exportar JSON
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function DbtProjectWorkspace() {
  return (
    <ReactFlowProvider>
      <DbtProjectInner />
    </ReactFlowProvider>
  );
}
