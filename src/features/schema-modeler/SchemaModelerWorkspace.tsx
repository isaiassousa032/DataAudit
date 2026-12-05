import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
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
  Database,
  Download,
  FileCode2,
  Info,
  LayoutGrid,
  Loader2,
  Maximize2,
  Network,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  exportModelToDbml,
  extractModelFromDuckdbTables,
  lintSchemaModel,
  parseDbmlToModel,
  parseSqlDdlToModel,
  validateModelFksInDuckdb,
} from '@/core/audit';
import { getDataEngine } from '@/core/engine';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
} from '@/core/exporters';
import type {
  FkRuntimeCheckResult,
  SchemaModelGraph,
  SchemaModelLintFinding,
  SchemaModelLintReport,
} from '@/core/types';
import { Badge, Button } from '@/shared/ui';
import {
  buildSchemaFlowElements,
  type LayoutDirection,
  type TableModelNodeData,
} from './dagreLayout';
import { TableModelNode } from './TableModelNode';

type InspectorTab = 'linter' | 'import' | 'runtime' | 'export';
type ImportSubMode = 'duckdb' | 'ddl' | 'dbml';
type FindingFilter = 'all' | 'fail' | 'warn';

const NODE_TYPES = {
  tableModel: TableModelNode,
};

const SAMPLE_SQL_DDL = `-- Exemplo SQL DDL com Star Schema + Snowflake (3 níveis) + Anti-patterns
CREATE TABLE dim_department (
  department_id INTEGER PRIMARY KEY,
  department_name VARCHAR NOT NULL
);

CREATE TABLE dim_category (
  category_id INTEGER PRIMARY KEY,
  category_name VARCHAR NOT NULL,
  department_id INTEGER REFERENCES dim_department(department_id)
);

CREATE TABLE dim_product (
  product_id INTEGER PRIMARY KEY,
  sku VARCHAR NOT NULL,
  category_id INTEGER REFERENCES dim_category(category_id)
);

CREATE TABLE dim_customer (
  customer_id INTEGER PRIMARY KEY,
  segment VARCHAR NOT NULL,
  region VARCHAR
);

CREATE TABLE fct_sales (
  sale_id BIGINT PRIMARY KEY,
  customer_id INTEGER REFERENCES dim_customer(customer_id),
  product_id VARCHAR REFERENCES dim_product(product_id),
  customer_email VARCHAR,
  net_amount DECIMAL(12, 2) NOT NULL,
  quantity INTEGER NOT NULL
);

CREATE TABLE fct_returns (
  return_id BIGINT PRIMARY KEY,
  sale_id BIGINT REFERENCES fct_sales(sale_id),
  customer_id INTEGER REFERENCES dim_customer(customer_id),
  refund_amount DECIMAL(12, 2) NOT NULL
);

CREATE TABLE stg_orphan_log (
  event_ts TIMESTAMP,
  payload VARCHAR
);`;

const SAMPLE_DBML = `// Exemplo DBML compatível com dbdiagram.io (Star Schema limpo vs. alertas)
Table dim_customer {
  customer_id integer [pk]
  segment varchar [not null]
  country varchar
}

Table dim_store {
  store_id integer [pk]
  store_name varchar [not null]
  city varchar
}

Table dim_date {
  date_id integer [pk]
  calendar_date date [not null]
  fiscal_quarter varchar
}

Table fct_orders {
  order_id bigint [pk]
  customer_id integer [ref: > dim_customer.customer_id]
  store_id integer [ref: > dim_store.store_id]
  date_id integer [ref: > dim_date.date_id]
  gross_amount decimal(12,2) [not null]
  discount_amount decimal(12,2)
  units integer [not null]
}`;

function triggerTextDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function SchemaModelerInner() {
  const {
    tables,
    preferences,
    refreshCatalog,
    openInvestigationSql,
    openAiWithPrompt,
  } = useAuditStore();
  const { fitView } = useReactFlow();

  const [graph, setGraph] = useState<SchemaModelGraph>({
    sourceMode: 'duckdb',
    tables: [],
    relationships: [],
    parseWarnings: [],
  });
  const [lintReport, setLintReport] = useState<SchemaModelLintReport | null>(null);
  const [runtimeFkChecks, setRuntimeFkChecks] = useState<FkRuntimeCheckResult[]>([]);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [direction, setDirection] = useState<LayoutDirection>('LR');
  const [activeTab, setActiveTab] = useState<InspectorTab>('linter');
  const [importMode, setImportMode] = useState<ImportSubMode>('duckdb');
  const [findingFilter, setFindingFilter] = useState<FindingFilter>('all');

  const [ddlInput, setDdlInput] = useState(SAMPLE_SQL_DDL);
  const [dbmlInput, setDbmlInput] = useState(SAMPLE_DBML);

  const [demoLoading, setDemoLoading] = useState(false);
  const [fkValidating, setFkValidating] = useState(false);
  const [copiedDbml, setCopiedDbml] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<TableModelNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const selectedFinding = useMemo<SchemaModelLintFinding | null>(
    () => lintReport?.findings.find((f) => f.id === selectedFindingId) ?? null,
    [lintReport, selectedFindingId]
  );

  // Recalcula o layout Dagre quando o modelo, findings, validação FK ou direção mudam
  const applyGraphToCanvas = useCallback(
    (
      nextGraph: SchemaModelGraph,
      nextFindings: SchemaModelLintFinding[],
      nextFkChecks: FkRuntimeCheckResult[],
      nextSelectedFinding: SchemaModelLintFinding | null,
      nextDirection: LayoutDirection,
      shouldFitView: boolean
    ) => {
      const built = buildSchemaFlowElements({
        graph: nextGraph,
        findings: nextFindings,
        runtimeFkChecks: nextFkChecks,
        selectedFinding: nextSelectedFinding,
        direction: nextDirection,
      });
      setNodes(built.nodes);
      setEdges(built.edges);
      if (shouldFitView && built.nodes.length > 0) {
        setTimeout(() => {
          void fitView({ duration: 260, padding: 0.22 });
        }, 60);
      }
    },
    [fitView, setEdges, setNodes]
  );

  const loadGraphAndLint = useCallback(
    (nextGraph: SchemaModelGraph, resetFkChecks = true) => {
      const report = lintSchemaModel(nextGraph);
      const nextFks = resetFkChecks ? [] : runtimeFkChecks;
      setGraph(nextGraph);
      setLintReport(report);
      if (resetFkChecks) setRuntimeFkChecks([]);
      setSelectedFindingId(null);
      applyGraphToCanvas(nextGraph, report.findings, nextFks, null, direction, true);
    },
    [applyGraphToCanvas, direction, runtimeFkChecks]
  );

  // Inicialização automática a partir do catálogo DuckDB se houver tabelas carregadas
  useEffect(() => {
    if (graph.tables.length === 0 && tables.length > 0) {
      const extracted = extractModelFromDuckdbTables(tables);
      const report = lintSchemaModel(extracted);
      setGraph(extracted);
      setLintReport(report);
      applyGraphToCanvas(extracted, report.findings, [], null, direction, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables.length]);

  // Atualiza estilos de destaque sem perder a posição/recalcular se apenas seleção ou FK mudou
  useEffect(() => {
    if (graph.tables.length === 0) return;
    applyGraphToCanvas(
      graph,
      lintReport?.findings ?? [],
      runtimeFkChecks,
      selectedFinding,
      direction,
      false
    );
  }, [applyGraphToCanvas, direction, graph, lintReport, runtimeFkChecks, selectedFinding]);

  const handleExtractFromDuckdb = useCallback(() => {
    const extracted = extractModelFromDuckdbTables(tables);
    loadGraphAndLint(extracted, true);
    setStatusMessage(
      extracted.tables.length > 0
        ? `Extraído da sessão DuckDB (${extracted.tables.length} tabela(s), ${extracted.relationships.length} FK(s) inferida(s)).`
        : 'Nenhuma tabela ativa na sessão DuckDB.'
    );
    setActiveTab('linter');
  }, [loadGraphAndLint, tables]);

  const handleParseDdl = useCallback(() => {
    const parsed = parseSqlDdlToModel(ddlInput);
    loadGraphAndLint(parsed, true);
    setStatusMessage(
      `SQL DDL analisado: ${parsed.tables.length} tabela(s) e ${parsed.relationships.length} relacionamento(s).`
    );
    setActiveTab('linter');
  }, [ddlInput, loadGraphAndLint]);

  const handleParseDbml = useCallback(() => {
    const parsed = parseDbmlToModel(dbmlInput);
    loadGraphAndLint(parsed, true);
    setStatusMessage(
      `DBML analisado: ${parsed.tables.length} tabela(s) e ${parsed.relationships.length} relacionamento(s).`
    );
    setActiveTab('linter');
  }, [dbmlInput, loadGraphAndLint]);

  const handleRunRuntimeFkCheck = useCallback(
    async (targetGraph?: SchemaModelGraph) => {
      const activeGraph = targetGraph ?? graph;
      if (activeGraph.relationships.length === 0) {
        setStatusMessage('Não há relacionamentos FK no modelo para validar no DuckDB.');
        return;
      }
      setFkValidating(true);
      setStatusMessage(null);
      try {
        const engine = getDataEngine();
        const checks = await validateModelFksInDuckdb(engine, activeGraph);
        setRuntimeFkChecks(checks);
        const failed = checks.filter((c) => c.status === 'fail').length;
        const passed = checks.filter((c) => c.status === 'pass').length;
        setStatusMessage(
          `Validação FK DuckDB concluída: ${passed} íntegra(s) · ${failed} com chaves órfãs.`
        );
        setActiveTab('runtime');
      } catch (err) {
        setStatusMessage(
          err instanceof Error ? `Falha ao validar FKs: ${err.message}` : 'Falha ao validar FKs.'
        );
      } finally {
        setFkValidating(false);
      }
    },
    [graph]
  );

  // Cenário Demo 1-clique: cria Star Schema + Snowflake + Fact->Fact + PII + FK quebrada no DuckDB vivo!
  const handleLoadDemoModel = useCallback(async () => {
    setDemoLoading(true);
    setStatusMessage(null);
    try {
      const engine = getDataEngine();
      await engine.executeQuery(`
        CREATE OR REPLACE TABLE dim_department AS
        SELECT * FROM (VALUES
          (1, 'Tecnologia'),
          (2, 'Casa & Escritório')
        ) AS t(department_id, department_name);

        CREATE OR REPLACE TABLE dim_category AS
        SELECT * FROM (VALUES
          (10, 'Notebooks', 1),
          (20, 'Periféricos', 1),
          (30, 'Cadeiras', 2)
        ) AS t(category_id, category_name, department_id);

        CREATE OR REPLACE TABLE dim_product AS
        SELECT * FROM (VALUES
          (101, 'NB-PRO-14', 'Notebook Pro 14', 10),
          (102, 'MS-ERG-01', 'Mouse Ergonômico', 20),
          (103, 'CH-STU-09', 'Cadeira Studio', 30)
        ) AS t(product_id, sku, product_name, category_id);

        CREATE OR REPLACE TABLE dim_customer AS
        SELECT * FROM (VALUES
          (1, 'Enterprise', 'Sudeste'),
          (2, 'Mid-Market', 'Sul'),
          (3, 'SMB', 'Nordeste')
        ) AS t(customer_id, segment, region);

        CREATE OR REPLACE TABLE fct_sales AS
        SELECT * FROM (VALUES
          (5001, 1, '101', 'ana.silva@corp.com', 8490.00, 1),
          (5002, 2, '102', 'bruno@cliente.org', 320.50, 2),
          (5003, 999, '103', 'fantasma@invalido.com', 1890.00, 1),
          (5004, 888, '0101', 'zero.esquerda@corp.com', 8490.00, 1)
        ) AS t(sale_id, customer_id, product_id, customer_email, net_amount, quantity);

        CREATE OR REPLACE TABLE fct_returns AS
        SELECT * FROM (VALUES
          (9001, 5002, 2, 320.50),
          (9002, 5099, 1, 150.00)
        ) AS t(return_id, sale_id, customer_id, refund_amount);

        CREATE OR REPLACE TABLE stg_orphan_log AS
        SELECT * FROM (VALUES
          (TIMESTAMP '2026-03-01 09:00:00', '{"source":"legacy"}'),
          (TIMESTAMP '2026-03-01 10:15:00', '{"source":"legacy"}')
        ) AS t(event_ts, payload);
      `);

      await refreshCatalog();
      const freshTables = await engine.listTables();
      // Filtra apenas as tabelas do cenário demo para manter o grafo limpo e focado
      const demoNames = new Set([
        'dim_department',
        'dim_category',
        'dim_product',
        'dim_customer',
        'fct_sales',
        'fct_returns',
        'stg_orphan_log',
      ]);
      const demoTables = freshTables.filter((t) => demoNames.has(t.tableName));
      const extracted = extractModelFromDuckdbTables(demoTables);
      const report = lintSchemaModel(extracted);
      const fkChecks = await validateModelFksInDuckdb(engine, extracted);

      setGraph(extracted);
      setLintReport(report);
      setRuntimeFkChecks(fkChecks);
      setSelectedFindingId(null);
      applyGraphToCanvas(extracted, report.findings, fkChecks, null, direction, true);
      setActiveTab('linter');
      setStatusMessage(
        'Cenário Demo carregado no DuckDB: Star Schema + Snowflake (3 níveis) + PII na Fato + 3 chaves órfãs reais.'
      );
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? `Erro no Cenário Demo: ${err.message}` : 'Erro ao criar Cenário Demo.'
      );
    } finally {
      setDemoLoading(false);
    }
  }, [applyGraphToCanvas, direction, refreshCatalog]);

  const handleToggleDirection = useCallback(() => {
    const nextDir: LayoutDirection = direction === 'LR' ? 'TB' : 'LR';
    setDirection(nextDir);
    if (graph.tables.length > 0) {
      applyGraphToCanvas(
        graph,
        lintReport?.findings ?? [],
        runtimeFkChecks,
        selectedFinding,
        nextDir,
        true
      );
    }
  }, [applyGraphToCanvas, direction, graph, lintReport, runtimeFkChecks, selectedFinding]);

  const handleAutoLayout = useCallback(() => {
    if (graph.tables.length === 0) return;
    applyGraphToCanvas(
      graph,
      lintReport?.findings ?? [],
      runtimeFkChecks,
      selectedFinding,
      direction,
      true
    );
  }, [applyGraphToCanvas, direction, graph, lintReport, runtimeFkChecks, selectedFinding]);

  const handleFocusFinding = useCallback(
    (finding: SchemaModelLintFinding) => {
      const nextId = selectedFindingId === finding.id ? null : finding.id;
      setSelectedFindingId(nextId);
      if (nextId && finding.affectedTables.length > 0) {
        requestAnimationFrame(() => {
          void fitView({
            nodes: finding.affectedTables.map((id) => ({ id })),
            duration: 320,
            padding: 0.35,
          });
        });
      }
    },
    [fitView, selectedFindingId]
  );

  const generatedDbml = useMemo(() => exportModelToDbml(graph), [graph]);

  const handleCopyDbml = useCallback(async () => {
    await navigator.clipboard.writeText(generatedDbml);
    setCopiedDbml(true);
    setTimeout(() => setCopiedDbml(false), 1800);
  }, [generatedDbml]);

  const handleExportReport = useCallback(
    (format: 'md' | 'json') => {
      if (!lintReport) return;
      const reportWithFks: SchemaModelLintReport = {
        ...lintReport,
        runtimeFkChecks: runtimeFkChecks.length > 0 ? runtimeFkChecks : undefined,
      };
      const payload = {
        schemaModel: graph,
        schemaModelLint: reportWithFks,
        options: {
          redactRowSamples: preferences.redactSamplesInExports,
          title: 'Auditoria de Modelagem ER / Star Schema — DataAudit',
        },
      };
      if (format === 'md') {
        const md = exportAuditReportToMarkdown(payload);
        triggerTextDownload('dataaudit_schema_model.md', md, 'text/markdown;charset=utf-8');
      } else {
        const json = exportAuditReportToJson(payload);
        triggerTextDownload('dataaudit_schema_model.json', json, 'application/json;charset=utf-8');
      }
    },
    [graph, lintReport, preferences.redactSamplesInExports, runtimeFkChecks]
  );

  const filteredFindings = useMemo(() => {
    const all = lintReport?.findings ?? [];
    if (findingFilter === 'fail') return all.filter((f) => f.severity === 'fail');
    if (findingFilter === 'warn') return all.filter((f) => f.severity === 'warn');
    return all;
  }, [findingFilter, lintReport]);

  const brokenFkCount = useMemo(
    () => runtimeFkChecks.filter((c) => c.status === 'fail').length,
    [runtimeFkChecks]
  );

  const scoreTone: 'green' | 'amber' | 'red' = !lintReport
    ? 'green'
    : lintReport.score >= 85
      ? 'green'
      : lintReport.score >= 55
        ? 'amber'
        : 'red';

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Header Toolbar */}
      <div className="px-4 py-3 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
            <Network className="w-4 h-4 text-ink-secondary shrink-0" />
            Modelagem ER / Star Schema
          </h1>
          <p className="text-[11px] text-ink-muted mt-0.5 truncate">
            Diagrama interativo, Linter dimensional de 10 regras, parser SQL DDL/DBML e validação FK
            no DuckDB.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="primary"
            icon={
              demoLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )
            }
            disabled={demoLoading}
            onClick={() => void handleLoadDemoModel()}
          >
            Cenário Demo
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Database className="w-3.5 h-3.5" />}
            onClick={handleExtractFromDuckdb}
            disabled={tables.length === 0}
            title="Extrair modelo a partir das tabelas ativas na sessão DuckDB"
          >
            Sessão DuckDB ({tables.length})
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={
              fkValidating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )
            }
            disabled={fkValidating || graph.relationships.length === 0}
            onClick={() => void handleRunRuntimeFkCheck()}
            title="Executar LEFT ANTI JOIN no DuckDB para detectar chaves órfãs reais"
          >
            Validar FKs
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<LayoutGrid className="w-3.5 h-3.5" />}
            disabled={graph.tables.length === 0}
            onClick={handleAutoLayout}
            title="Reorganizar diagrama automaticamente (Dagre)"
          >
            Auto-Layout
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Download className="w-3.5 h-3.5" />}
            disabled={!lintReport}
            onClick={() => handleExportReport('md')}
            title="Exportar relatório de modelagem em Markdown"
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

      {/* Main Split: Canvas React Flow + Inspector Lateral */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left: Interactive ER / Star Schema Canvas */}
        <div className="flex-1 min-h-[340px] relative bg-inset">
          {graph.tables.length === 0 ? (
            <div className="h-full w-full flex items-center justify-center p-6">
              <div className="max-w-md w-full rounded-xl border border-border-subtle bg-surface p-6 text-center space-y-4 studio-card">
                <div className="w-10 h-10 rounded-xl bg-elevated border border-border-subtle mx-auto flex items-center justify-center">
                  <Network className="w-5 h-5 text-ink-secondary" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-ink-primary">
                    Nenhum modelo ER carregado
                  </h2>
                  <p className="text-xs text-ink-muted leading-relaxed">
                    Gere o diagrama a partir das tabelas vivas do DuckDB, cole um script SQL DDL ou
                    DBML, ou carregue o cenário demo com anti-patterns dimensionais e FKs órfãs.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="primary"
                    icon={
                      demoLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )
                    }
                    disabled={demoLoading}
                    onClick={() => void handleLoadDemoModel()}
                  >
                    Carregar Cenário Demo
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<FileCode2 className="w-3.5 h-3.5" />}
                    onClick={() => {
                      setImportMode('ddl');
                      setActiveTab('import');
                    }}
                  >
                    Colar SQL DDL / DBML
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
              className={preferences.theme}
              fitView
              fitViewOptions={{ padding: 0.22 }}
              minZoom={0.18}
              maxZoom={1.8}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable />

              {/* Top-left KPI overlay */}
              <Panel position="top-left">
                <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-lg border border-border-subtle bg-surface/95 backdrop-blur studio-card text-[11px] font-mono">
                  <span className="text-ink-primary font-semibold tabular-nums">
                    {graph.tables.length} tabela(s)
                  </span>
                  <span className="text-ink-muted">·</span>
                  <span className="text-ink-secondary tabular-nums">
                    {graph.relationships.length} FK(s)
                  </span>
                  <span className="text-ink-muted">·</span>
                  <Badge tone="neutral" className="text-[10px] py-0">
                    {graph.sourceMode.toUpperCase()}
                  </Badge>
                  {lintReport && (
                    <Badge tone={scoreTone} className="text-[10px] py-0">
                      Score {lintReport.score}/100
                    </Badge>
                  )}
                  {brokenFkCount > 0 && (
                    <Badge tone="red" className="text-[10px] py-0">
                      {brokenFkCount} FK quebrada(s)
                    </Badge>
                  )}
                </div>
              </Panel>

              {/* Top-right Canvas Layout Controls */}
              <Panel position="top-right">
                <div className="flex items-center gap-1 p-1 rounded-lg border border-border-subtle bg-surface/95 backdrop-blur studio-card">
                  <button
                    type="button"
                    onClick={handleToggleDirection}
                    className="h-6 px-2 rounded text-[11px] font-mono text-ink-secondary hover:text-ink-primary hover:bg-elevated inline-flex items-center gap-1 transition-colors cursor-pointer"
                    title="Alternar direção do layout (Horizontal LR / Vertical TB)"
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
                    className="h-6 px-2 rounded text-[11px] font-mono text-ink-secondary hover:text-ink-primary hover:bg-elevated inline-flex items-center gap-1 transition-colors cursor-pointer"
                    title="Enquadrar todas as tabelas"
                  >
                    <Maximize2 className="w-3 h-3" /> Fit
                  </button>
                </div>
              </Panel>
            </ReactFlow>
          )}
        </div>

        {/* Right: Inspector Panel */}
        <aside className="w-full lg:w-[368px] xl:w-[400px] shrink-0 border-t lg:border-t-0 lg:border-l border-border-subtle bg-surface flex flex-col min-h-0">
          {/* Inspector Tabs */}
          <div className="px-2 pt-2 border-b border-border-subtle flex items-center gap-1 shrink-0 overflow-x-auto">
            {(
              [
                {
                  id: 'linter',
                  label: `Linter (${lintReport?.findings.length ?? 0})`,
                },
                {
                  id: 'import',
                  label: 'Importar',
                },
                {
                  id: 'runtime',
                  label: `FKs Runtime${runtimeFkChecks.length > 0 ? ` (${runtimeFkChecks.length})` : ''}`,
                },
                {
                  id: 'export',
                  label: 'DBML / Relatório',
                },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-2.5 py-2 text-[11px] font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                    active
                      ? 'border-ink-primary text-ink-primary'
                      : 'border-transparent text-ink-muted hover:text-ink-primary'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Inspector Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
            {/* TAB 1: LINTER ER / STAR SCHEMA */}
            {activeTab === 'linter' && (
              <>
                {lintReport ? (
                  <>
                    {/* Score Summary Card */}
                    <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                          Saúde de Modelagem
                        </span>
                        <div className="text-lg font-bold font-mono text-ink-primary tabular-nums">
                          {lintReport.score}
                          <span className="text-xs font-normal text-ink-muted">/100</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={lintReport.counts.fail > 0 ? 'red' : 'neutral'}>
                          {lintReport.counts.fail} crítico
                        </Badge>
                        <Badge tone={lintReport.counts.warn > 0 ? 'amber' : 'neutral'}>
                          {lintReport.counts.warn} alerta
                        </Badge>
                        <Badge tone={lintReport.counts.info > 0 ? 'cyan' : 'neutral'}>
                          {lintReport.counts.info} info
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

                    {graph.parseWarnings.length > 0 && (
                      <div className="rounded-lg border border-border-subtle bg-canvas p-2.5 text-[11px] text-ink-secondary space-y-1">
                        {graph.parseWarnings.map((w, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-warn shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Findings List */}
                    {filteredFindings.length === 0 ? (
                      <div className="rounded-xl border border-border-subtle bg-canvas p-5 text-center space-y-1.5">
                        <CheckCircle2 className="w-5 h-5 text-ok mx-auto" />
                        <div className="text-xs font-semibold text-ink-primary">
                          Nenhum achado neste filtro
                        </div>
                        <p className="text-[11px] text-ink-muted">
                          O modelo está em conformidade com as regras selecionadas de Star Schema e
                          integridade estrutural.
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
                                  {finding.affectedTables.map((t) => (
                                    <code
                                      key={t}
                                      className="px-1.5 py-0.5 rounded bg-elevated border border-border-subtle font-mono text-[10px] text-ink-primary"
                                    >
                                      {t}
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
                                      openAiWithPrompt(
                                        `No Linter de Modelagem ER/Star Schema (regra ${finding.ruleId} · ${finding.severity.toUpperCase()}): "${finding.title}". Tabelas afetadas: ${finding.affectedTables.join(', ') || 'modelo geral'}. Detalhe: ${finding.detail}. Recomendação: ${finding.recommendation}. Proponha um plano de refatoração dimensional (DDL/dbt) mantendo performance de BI.`,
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
                  <div className="rounded-xl border border-border-subtle bg-canvas p-5 text-center space-y-2">
                    <div className="text-xs font-medium text-ink-primary">
                      Aguardando modelo para auditar
                    </div>
                    <p className="text-[11px] text-ink-muted">
                      Clique em <strong>Cenário Demo</strong> ou importe um script SQL DDL / DBML na
                      aba <strong>Importar</strong>.
                    </p>
                  </div>
                )}
              </>
            )}

            {/* TAB 2: IMPORTAR (DUCKDB / DDL / DBML) */}
            {activeTab === 'import' && (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-canvas border border-border-subtle">
                  {(
                    [
                      ['duckdb', 'Sessão DuckDB'],
                      ['ddl', 'SQL DDL'],
                      ['dbml', 'DBML'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setImportMode(mode)}
                      className={`h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        importMode === mode
                          ? 'bg-elevated text-ink-primary border border-border-subtle'
                          : 'text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {importMode === 'duckdb' && (
                  <div className="rounded-xl border border-border-subtle bg-canvas p-3.5 space-y-3">
                    <div className="text-xs font-semibold text-ink-primary">
                      Extração Automática do Catálogo DuckDB
                    </div>
                    <p className="text-[11px] text-ink-secondary leading-relaxed">
                      Lê todas as tabelas e views carregadas na sessão atual, classifica papéis{' '}
                      <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                        FACT / DIM / STG / BRG
                      </code>{' '}
                      e infere PKs e FKs por convenção (
                      <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                        *_id
                      </code>
                      ,{' '}
                      <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                        *_sk
                      </code>
                      ).
                    </p>
                    <div className="flex items-center justify-between text-[11px] font-mono text-ink-muted pt-1 border-t border-border-subtle">
                      <span>Tabelas ativas na sessão:</span>
                      <span className="text-ink-primary font-semibold tabular-nums">
                        {tables.length}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      className="w-full"
                      icon={<RefreshCw className="w-3.5 h-3.5" />}
                      disabled={tables.length === 0}
                      onClick={handleExtractFromDuckdb}
                    >
                      Gerar Diagrama da Sessão DuckDB
                    </Button>
                  </div>
                )}

                {importMode === 'ddl' && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-ink-secondary">
                        Script SQL DDL (
                        <code className="font-mono text-ink-primary">CREATE TABLE</code> /{' '}
                        <code className="font-mono text-ink-primary">ALTER TABLE</code>)
                      </span>
                      <button
                        type="button"
                        onClick={() => setDdlInput(SAMPLE_SQL_DDL)}
                        className="text-[10px] font-mono text-ink-muted hover:text-ink-primary cursor-pointer"
                      >
                        Restaurar exemplo
                      </button>
                    </div>
                    <textarea
                      value={ddlInput}
                      onChange={(e) => setDdlInput(e.target.value)}
                      rows={15}
                      spellCheck={false}
                      className="w-full rounded-lg bg-inset border border-border-subtle focus:border-border-strong focus:outline-none p-2.5 font-mono text-[11px] text-ink-primary leading-relaxed resize-y"
                      placeholder="CREATE TABLE dim_customer (...);"
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      className="w-full"
                      icon={<Play className="w-3.5 h-3.5" />}
                      disabled={!ddlInput.trim()}
                      onClick={handleParseDdl}
                    >
                      Analisar SQL DDL & Auditar
                    </Button>
                  </div>
                )}

                {importMode === 'dbml' && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-ink-secondary">
                        Script DBML (compatível com dbdiagram.io)
                      </span>
                      <button
                        type="button"
                        onClick={() => setDbmlInput(SAMPLE_DBML)}
                        className="text-[10px] font-mono text-ink-muted hover:text-ink-primary cursor-pointer"
                      >
                        Restaurar exemplo
                      </button>
                    </div>
                    <textarea
                      value={dbmlInput}
                      onChange={(e) => setDbmlInput(e.target.value)}
                      rows={15}
                      spellCheck={false}
                      className="w-full rounded-lg bg-inset border border-border-subtle focus:border-border-strong focus:outline-none p-2.5 font-mono text-[11px] text-ink-primary leading-relaxed resize-y"
                      placeholder="Table fct_orders { ... }"
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      className="w-full"
                      icon={<Play className="w-3.5 h-3.5" />}
                      disabled={!dbmlInput.trim()}
                      onClick={handleParseDbml}
                    >
                      Analisar DBML & Auditar
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: VALIDAÇÃO FK RUNTIME (DUCKDB) */}
            {activeTab === 'runtime' && (
              <div className="space-y-3">
                <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2.5">
                  <div className="text-xs font-semibold text-ink-primary">
                    Integridade Referencial Real (DuckDB)
                  </div>
                  <p className="text-[11px] text-ink-secondary leading-relaxed">
                    Executa{' '}
                    <code className="font-mono px-1 rounded bg-elevated text-ink-primary">
                      LEFT ANTI JOIN
                    </code>{' '}
                    sobre cada aresta do diagrama cujas tabelas existam na sessão ativa, destacando
                    em vermelho relacionamentos com chaves órfãs reais.
                  </p>
                  <Button
                    size="sm"
                    variant="primary"
                    className="w-full"
                    icon={
                      fkValidating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5" />
                      )
                    }
                    disabled={fkValidating || graph.relationships.length === 0}
                    onClick={() => void handleRunRuntimeFkCheck()}
                  >
                    Executar Validação de FKs no DuckDB
                  </Button>
                </div>

                {runtimeFkChecks.length === 0 ? (
                  <div className="rounded-xl border border-border-subtle bg-canvas p-4 text-center text-[11px] text-ink-muted">
                    Nenhuma checagem executada ainda. Clique no botão acima ou carregue o Cenário
                    Demo.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {runtimeFkChecks.map((fk) => (
                      <div
                        key={fk.relationshipId}
                        className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-mono text-[11px] text-ink-primary break-all">
                            <span className="font-semibold">{fk.fromTable}</span>.{fk.fromColumn} →{' '}
                            <span className="font-semibold">{fk.toTable}</span>.{fk.toColumn}
                          </div>
                          <Badge
                            tone={
                              fk.status === 'fail'
                                ? 'red'
                                : fk.status === 'pass'
                                  ? 'green'
                                  : 'neutral'
                            }
                            className="text-[10px] py-0 shrink-0"
                          >
                            {fk.status === 'fail'
                              ? `${fk.orphanRowCount} órfão(s)`
                              : fk.status === 'pass'
                                ? 'Íntegra'
                                : 'Ignorada'}
                          </Badge>
                        </div>

                        {fk.status === 'skipped' ? (
                          <div className="text-[11px] text-ink-muted">{fk.errorMessage}</div>
                        ) : (
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-ink-secondary tabular-nums">
                            <span>
                              FKs válidas: {fk.totalNonNullFkRows.toLocaleString('pt-BR')} · Taxa
                              órfã: {(fk.orphanRatio * 100).toFixed(1)}%
                            </span>
                            {fk.status === 'fail' && (
                              <div className="flex items-center gap-1 shrink-0">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="h-6 px-2 text-[10px]"
                                  icon={<Bot className="w-3 h-3" />}
                                  onClick={() =>
                                    openAiWithPrompt(
                                      `A validação runtime de integridade referencial no DuckDB detectou ${fk.orphanRowCount} registro(s) órfão(s) (${(fk.orphanRatio * 100).toFixed(1)}%) na FK ${fk.fromTable}.${fk.fromColumn} -> ${fk.toTable}.${fk.toColumn}. Como tratar esses órfãos em um Data Warehouse (ex.: membro desconhecido SK=-1, quarentena ou correção de carga)?`,
                                      { autoSend: true }
                                    )
                                  }
                                >
                                  IA
                                </Button>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="h-6 px-2 text-[10px]"
                                  icon={<Code2 className="w-3 h-3" />}
                                  onClick={() => openInvestigationSql(fk.investigationSql)}
                                >
                                  SQL
                                </Button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: EXPORTAR DBML & RELATÓRIOS */}
            {activeTab === 'export' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink-primary">
                    DBML Gerado (Engenharia Reversa)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        copiedDbml ? (
                          <Check className="w-3.5 h-3.5 text-ok" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )
                      }
                      disabled={graph.tables.length === 0}
                      onClick={() => void handleCopyDbml()}
                    >
                      {copiedDbml ? 'Copiado' : 'Copiar'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={graph.tables.length === 0}
                      onClick={() =>
                        triggerTextDownload(
                          'dataaudit_model.dbml',
                          generatedDbml,
                          'text/plain;charset=utf-8'
                        )
                      }
                    >
                      .dbml
                    </Button>
                  </div>
                </div>

                <pre className="rounded-xl border border-border-subtle bg-inset p-3 font-mono text-[11px] text-ink-primary overflow-x-auto max-h-[340px] leading-relaxed">
                  {generatedDbml}
                </pre>

                <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2">
                  <div className="text-xs font-semibold text-ink-primary">
                    Relatório de Auditoria (LGPD Safe)
                  </div>
                  <p className="text-[11px] text-ink-muted leading-relaxed">
                    Inclui score de modelagem, achados das 10 regras e tabela de validação FK
                    runtime em Markdown (para PRs/Confluence) ou JSON estruturado.
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={!lintReport}
                      onClick={() => handleExportReport('md')}
                    >
                      Exportar Markdown
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Download className="w-3.5 h-3.5" />}
                      disabled={!lintReport}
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

export function SchemaModelerWorkspace() {
  return (
    <ReactFlowProvider>
      <SchemaModelerInner />
    </ReactFlowProvider>
  );
}
