import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileCheck2,
  FileCode2,
  Lock,
  Play,
  Plus,
  Printer,
  Save,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react';
import { SplitWorkspace } from '@/app/layout/SplitWorkspace';
import { useAuditStore } from '@/app/store/useAuditStore';
import { executeDqContractSuite, suggestDqRulesFromAuditReport } from '@/core/audit';
import { formatCellDisplay, getDataEngine } from '@/core/engine';
import {
  exportAuditReportToHtml,
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
  exportDqContractToDbt,
  exportHtmlReportToPdf,
  saveExportedTextFile,
} from '@/core/exporters';
import { loadDqContractForTable, saveDqContract } from '@/core/storage';
import type {
  AuditDqRule,
  AuditDqRuleType,
  DqContractExecutionSummary,
} from '@/core/types';
import { Badge, Button, Select } from '@/shared/ui';

const RULE_TYPE_LABELS: Record<AuditDqRuleType, string> = {
  unique: 'Unique (PK)',
  not_null: 'Not Null',
  accepted_values: 'Accepted Values',
  relationships: 'Relationships (FK)',
  range: 'Range (Min / Max)',
  cross_column: 'Cross-Column',
  singular_sql: 'SQL Customizado',
};

export function DqContractsWorkspace() {
  const {
    tables,
    selectedTableName,
    setSelectedTableName,
    auditReportsByTable,
    runAuditForTable,
    preferences,
    openInvestigationSql,
    setActiveView,
  } = useAuditStore();

  const activeTable = selectedTableName ?? tables[0]?.tableName ?? '';
  const activeTableSchema = tables.find((t) => t.tableName === activeTable);
  const activeAuditReport = activeTable ? auditReportsByTable[activeTable] : undefined;

  const [rules, setRules] = useState<AuditDqRule[]>([]);
  const [executing, setExecuting] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [executionSummary, setExecutionSummary] = useState<DqContractExecutionSummary | null>(null);
  const [rightTab, setRightTab] = useState<'results' | 'dbt' | 'report'>('results');
  const [reportFormat, setReportFormat] = useState<'markdown' | 'json' | 'html'>('markdown');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [redactRowSamples, setRedactRowSamples] = useState<boolean>(
    preferences.redactSamplesInExports
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Estado do formulário de nova regra
  const [ruleType, setRuleType] = useState<AuditDqRuleType>('cross_column');
  const [ruleName, setRuleName] = useState('');
  const [columnName, setColumnName] = useState('');
  const [severity, setSeverity] = useState<'error' | 'warn'>('error');
  const [acceptedValuesStr, setAcceptedValuesStr] = useState('');
  const [toTable, setToTable] = useState('');
  const [toColumn, setToColumn] = useState('');
  const [minValStr, setMinValStr] = useState('');
  const [maxValStr, setMaxValStr] = useState('');
  const [assertionExpr, setAssertionExpr] = useState('');
  const [nullBehavior, setNullBehavior] = useState<'ignore_nulls' | 'fail_on_null'>('ignore_nulls');
  const [customSql, setCustomSql] = useState('');

  // Carrega contrato salvo do IndexedDB ao trocar de tabela
  useEffect(() => {
    if (!activeTable) {
      setRules([]);
      setExecutionSummary(null);
      return;
    }
    let cancelled = false;
    void loadDqContractForTable(activeTable).then((saved) => {
      if (!cancelled) {
        setRules(saved?.rules ?? []);
        setExecutionSummary(null);
      }
    });
    const firstCol = activeTableSchema?.columns[0]?.name ?? '';
    setColumnName(firstCol);
    return () => {
      cancelled = true;
    };
  }, [activeTable, activeTableSchema]);

  // Ativa redação automaticamente se a tabela possui PII detectado no Raio-X
  useEffect(() => {
    if (activeAuditReport?.piiScan.hasPiiDetected || preferences.redactSamplesInExports) {
      setRedactRowSamples(true);
    }
  }, [activeAuditReport?.piiScan.hasPiiDetected, preferences.redactSamplesInExports]);

  const handleSuggestFromXRay = async () => {
    if (!activeTable) return;
    setSuggesting(true);
    try {
      const report = activeAuditReport ?? (await runAuditForTable(activeTable));
      if (!report) return;
      const suggested = suggestDqRulesFromAuditReport(report);
      setRules(suggested);
      setExecutionSummary(null);
    } finally {
      setSuggesting(false);
    }
  };

  const handleAddRule = () => {
    if (!activeTable) return;
    const id = `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const defaultName =
      ruleName.trim() ||
      (ruleType === 'cross_column'
        ? `Cross-column: ${assertionExpr.trim().slice(0, 32)}`
        : `${ruleType}(${columnName || activeTable})`);

    const nextRule: AuditDqRule = {
      id,
      name: defaultName,
      ruleType,
      targetTable: activeTable,
      columnName:
        ruleType === 'cross_column' || ruleType === 'singular_sql' ? undefined : columnName,
      acceptedValues:
        ruleType === 'accepted_values'
          ? acceptedValuesStr
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : undefined,
      toTable: ruleType === 'relationships' ? toTable : undefined,
      toColumn: ruleType === 'relationships' ? toColumn : undefined,
      minValue:
        ruleType === 'range' && minValStr.trim() !== '' ? Number(minValStr) : undefined,
      maxValue:
        ruleType === 'range' && maxValStr.trim() !== '' ? Number(maxValStr) : undefined,
      assertionExpression: ruleType === 'cross_column' ? assertionExpr.trim() : undefined,
      nullBehavior: ruleType === 'cross_column' ? nullBehavior : undefined,
      customSql: ruleType === 'singular_sql' ? customSql.trim() : undefined,
      severity,
    };

    setRules((prev) => [...prev, nextRule]);
    setRuleName('');
    setAssertionExpr('');
    setCustomSql('');
  };

  const handleExecuteSuite = async (rulesOverride?: AuditDqRule[]) => {
    const targetRules = rulesOverride ?? rules;
    if (!activeTable || targetRules.length === 0) return;
    setExecuting(true);
    setRightTab('results');
    try {
      const summary = await executeDqContractSuite(getDataEngine(), activeTable, targetRules);
      setExecutionSummary(summary);
    } finally {
      setExecuting(false);
    }
  };

  const handleSaveContract = async () => {
    if (!activeTable) return;
    await saveDqContract({
      id: `contract:${activeTable}`,
      targetTable: activeTable,
      name: `Contrato ${activeTable}`,
      rules,
      updatedAt: new Date().toISOString(),
    });
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 1800);
  };

  const dbtBundle = useMemo(() => {
    if (!activeTable) return null;
    try {
      return exportDqContractToDbt({
        targetTable: activeTable,
        rules,
        tableReport: activeAuditReport,
      });
    } catch {
      return null;
    }
  }, [activeTable, rules, activeAuditReport]);

  const reportExportInput = useMemo(() => {
    if (!activeTable) return null;
    return {
      tableReport: activeAuditReport,
      dqSummary: executionSummary ?? undefined,
      options: {
        redactRowSamples,
        title: `Relatório de Auditoria DataAudit — ${activeTable}`,
      },
    };
  }, [activeTable, activeAuditReport, executionSummary, redactRowSamples]);

  const exportedReportContent = useMemo(() => {
    if (!reportExportInput) return '';
    if (reportFormat === 'markdown') return exportAuditReportToMarkdown(reportExportInput);
    if (reportFormat === 'json') return exportAuditReportToJson(reportExportInput);
    return exportAuditReportToHtml(reportExportInput);
  }, [reportExportInput, reportFormat]);

  const handleExportPdf = async () => {
    if (!reportExportInput || exportingPdf) return;
    setExportingPdf(true);
    try {
      const html = exportAuditReportToHtml(reportExportInput);
      await exportHtmlReportToPdf({
        defaultFileName: `dataaudit-${activeTable}.pdf`,
        html,
      });
    } finally {
      setExportingPdf(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  if (tables.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
        <Table2 className="w-8 h-8 text-border-strong" />
        <h2 className="text-sm font-semibold text-ink-primary">
          Nenhuma tabela carregada para Contratos DQ
        </h2>
        <p className="text-xs text-ink-secondary max-w-md">
          Importe seus arquivos na aba <strong>Fontes & Ingestão</strong> (ou carregue a Tabela de
          Teste Rápido) para criar regras DQ, validar no DuckDB e exportar para dbt{' '}
          <code className="font-mono text-info">schema.yml</code>.
        </p>
        <Button variant="primary" onClick={() => setActiveView('sources')}>
          Ir para Fontes & Ingestão
        </Button>
      </div>
    );
  }

  const parentTableSchema = tables.find((t) => t.tableName === toTable);

  const leftPane = (
    <div className="h-full flex flex-col overflow-hidden bg-surface border-r border-border-subtle">
      {/* Header Construtor */}
      <div className="px-3 py-2.5 border-b border-border-subtle space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FileCheck2 className="w-4 h-4 text-ink-secondary shrink-0" />
            <Select
              value={activeTable}
              onChange={(e) => setSelectedTableName(e.target.value)}
              className="h-7 px-2.5 max-w-full min-w-0 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
            >
              {tables.map((t) => (
                <option key={t.tableName} value={t.tableName}>
                  {t.tableName} ({t.rowCount.toLocaleString('pt-BR')} linhas)
                </option>
              ))}
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              icon={<Sparkles className="w-3.5 h-3.5 text-ink-secondary" />}
              onClick={() => void handleSuggestFromXRay()}
              disabled={suggesting}
              title="Gera regras iniciais automaticamente com base no Raio-X desta tabela"
            >
              {suggesting ? 'Gerando...' : 'Sugerir do Raio-X'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={savedFlag ? <Check className="w-3.5 h-3.5 text-ok" /> : <Save className="w-3.5 h-3.5" />}
              onClick={() => void handleSaveContract()}
              title="Salvar contrato no IndexedDB"
            >
              {savedFlag ? 'Salvo' : 'Salvar'}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Play className="w-3.5 h-3.5" />}
              onClick={() => void handleExecuteSuite()}
              disabled={executing || rules.length === 0}
            >
              {executing ? 'Validando...' : `Executar (${rules.length})`}
            </Button>
          </div>
        </div>
      </div>

      {/* Corpo rolável: Form nova regra + Lista de Regras */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
        {/* Formulário + Nova Regra */}
        <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-3 text-xs">
          <div className="font-semibold text-ink-primary flex items-center justify-between">
            <span>Adicionar Regra ao Contrato</span>
            <Badge tone="neutral">DuckDB + dbt Core</Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="space-y-1 min-w-0">
              <span className="text-ink-muted block text-[11px]">Tipo da Regra</span>
              <Select
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as AuditDqRuleType)}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary"
              >
                {(Object.keys(RULE_TYPE_LABELS) as AuditDqRuleType[]).map((rt) => (
                  <option key={rt} value={rt}>
                    {RULE_TYPE_LABELS[rt]}
                  </option>
                ))}
              </Select>
            </label>

            <label className="space-y-1 min-w-0">
              <span className="text-ink-muted block text-[11px]">Severidade</span>
              <Select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as 'error' | 'warn')}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary"
              >
                <option value="error">ERROR (bloqueante)</option>
                <option value="warn">WARN (alerta)</option>
              </Select>
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="text-ink-muted block text-[11px]">Nome da regra (opcional)</span>
              <input
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="Ex.: Entrega >= Criação do Pedido"
                className="w-full h-8 px-2.5 rounded bg-inset border border-border-strong text-xs text-ink-primary"
              />
            </label>

            {ruleType !== 'cross_column' && ruleType !== 'singular_sql' && (
              <label className="space-y-1 sm:col-span-2">
                <span className="text-ink-muted block text-[11px]">Coluna alvo</span>
                <Select
                  value={columnName}
                  onChange={(e) => setColumnName(e.target.value)}
                  className="w-full h-8 px-2 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                >
                  {(activeTableSchema?.columns ?? []).map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </Select>
              </label>
            )}

            {ruleType === 'accepted_values' && (
              <label className="space-y-1 sm:col-span-2">
                <span className="text-ink-muted block text-[11px]">
                  Valores aceitos (separados por vírgula)
                </span>
                <input
                  type="text"
                  value={acceptedValuesStr}
                  onChange={(e) => setAcceptedValuesStr(e.target.value)}
                  placeholder="PAID, PENDING, CANCELLED"
                  className="w-full h-8 px-2.5 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                />
              </label>
            )}

            {ruleType === 'relationships' && (
              <>
                <label className="space-y-1">
                  <span className="text-ink-muted block text-[11px]">Tabela Pai (Ref)</span>
                  <Select
                    value={toTable}
                    onChange={(e) => setToTable(e.target.value)}
                    className="w-full h-8 px-2 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                  >
                    <option value="">Selecione...</option>
                    {tables.map((t) => (
                      <option key={t.tableName} value={t.tableName}>
                        {t.tableName}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="text-ink-muted block text-[11px]">Coluna Pai</span>
                  <Select
                    value={toColumn}
                    onChange={(e) => setToColumn(e.target.value)}
                    className="w-full h-8 px-2 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                  >
                    <option value="">Selecione...</option>
                    {(parentTableSchema?.columns ?? []).map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </>
            )}

            {ruleType === 'range' && (
              <>
                <label className="space-y-1">
                  <span className="text-ink-muted block text-[11px]">Mínimo (opcional)</span>
                  <input
                    type="number"
                    value={minValStr}
                    onChange={(e) => setMinValStr(e.target.value)}
                    placeholder="0"
                    className="w-full h-8 px-2.5 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-muted block text-[11px]">Máximo (opcional)</span>
                  <input
                    type="number"
                    value={maxValStr}
                    onChange={(e) => setMaxValStr(e.target.value)}
                    placeholder="10000"
                    className="w-full h-8 px-2.5 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                  />
                </label>
              </>
            )}

            {ruleType === 'cross_column' && (
              <div className="sm:col-span-2 space-y-2">
                <label className="space-y-1 block">
                  <span className="text-ink-muted block text-[11px]">
                    Expressão booleana que DEVE ser verdadeira (Cross-Column)
                  </span>
                  <input
                    type="text"
                    value={assertionExpr}
                    onChange={(e) => setAssertionExpr(e.target.value)}
                    placeholder='Ex.: "delivered_at" >= "created_at" ou ABS(qty * price - total) <= 0.01'
                    className="w-full h-8 px-2.5 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                  />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAssertionExpr('"delivered_at" >= "created_at"')}
                      className="px-2 py-0.5 rounded-md border border-border-subtle bg-elevated hover:border-border-strong font-mono text-[10px] text-ink-primary cursor-pointer transition-colors"
                    >
                      Cronológico
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssertionExpr('ABS(quantity * unit_price - total) <= 0.01')}
                      className="px-2 py-0.5 rounded-md border border-border-subtle bg-elevated hover:border-border-strong font-mono text-[10px] text-ink-primary cursor-pointer transition-colors"
                    >
                      Aritmético
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssertionExpr('discount_pct >= 0 AND discount_pct <= 100')}
                      className="px-2 py-0.5 rounded-md border border-border-subtle bg-elevated hover:border-border-strong font-mono text-[10px] text-ink-primary cursor-pointer transition-colors"
                    >
                      Percentual 0–100
                    </button>
                  </div>

                  <Select
                    value={nullBehavior}
                    onChange={(e) =>
                      setNullBehavior(e.target.value as 'ignore_nulls' | 'fail_on_null')
                    }
                    className="h-7 px-2 rounded bg-inset border border-border-strong font-mono text-[11px] text-ink-secondary"
                  >
                    <option value="ignore_nulls">Ignorar linhas com NULL</option>
                    <option value="fail_on_null">Reprovar se NULL</option>
                  </Select>
                </div>
              </div>
            )}

            {ruleType === 'singular_sql' && (
              <label className="space-y-1 sm:col-span-2">
                <span className="text-ink-muted block text-[11px]">
                  Query SQL de falha (0 linhas = PASS)
                </span>
                <textarea
                  rows={3}
                  value={customSql}
                  onChange={(e) => setCustomSql(e.target.value)}
                  placeholder={`SELECT * FROM "${activeTable}" WHERE ...`}
                  className="w-full p-2 rounded bg-inset border border-border-strong font-mono text-xs text-ink-primary"
                />
              </label>
            )}
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus className="w-3.5 h-3.5" />}
              onClick={handleAddRule}
            >
              Adicionar Regra
            </Button>
          </div>
        </div>

        {/* Lista de Regras Ativas */}
        <div className="space-y-2">
          <div className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
            Regras no Contrato ({rules.length})
          </div>

          {rules.length === 0 ? (
            <div className="p-5 rounded-xl border border-dashed border-border-strong text-center text-xs text-ink-muted space-y-2">
              <p>Nenhuma regra cadastrada para esta tabela ainda.</p>
              <p>
                Clique em <strong className="text-ink-secondary">Sugerir do Raio-X</strong> para
                gerar automaticamente um contrato inicial em 1 clique!
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {rules.map((r) => (
                <div
                  key={r.id}
                  className="p-2.5 rounded-lg border border-border-subtle bg-canvas flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={r.severity === 'error' ? 'red' : 'amber'}>
                        {r.severity.toUpperCase()}
                      </Badge>
                      <Badge tone="neutral">{r.ruleType}</Badge>
                      <span className="font-medium text-ink-primary truncate">{r.name}</span>
                    </div>
                    <div className="font-mono text-[11px] text-ink-muted truncate">
                      {r.columnName
                        ? `Coluna: ${r.columnName}`
                        : r.assertionExpression
                          ? `Assert: ${r.assertionExpression}`
                          : r.customSql?.slice(0, 60)}
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 className="w-3.5 h-3.5 text-danger" />}
                    onClick={() => setRules((prev) => prev.filter((item) => item.id !== r.id))}
                    title="Remover regra"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const rightPane = (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Tabs da direita */}
      <div className="px-3 py-2 border-b border-border-subtle bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setRightTab('results')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer border transition-colors ${
              rightTab === 'results'
                ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
            }`}
          >
            Resultados {executionSummary ? `(${executionSummary.passedCount}/${executionSummary.totalRules})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setRightTab('dbt')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer border transition-colors ${
              rightTab === 'dbt'
                ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            dbt schema.yml
          </button>
          <button
            type="button"
            onClick={() => setRightTab('report')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer border transition-colors ${
              rightTab === 'report'
                ? 'bg-elevated text-ink-primary border-border-subtle shadow-[var(--da-shadow-card)]'
                : 'border-transparent text-ink-muted hover:text-ink-primary hover:bg-elevated/50'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-ok" />
            Relatório MD / JSON
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {rightTab === 'results' && (
          <>
            {!executionSummary ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-8 space-y-2 text-xs text-ink-muted">
                <FileCheck2 className="w-7 h-7 text-border-strong" />
                <p>
                  Adicione ou sugira regras à esquerda e clique em <strong>Executar</strong> para
                  validar o contrato no DuckDB.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="p-3 rounded-xl border border-border-subtle bg-elevated text-xs flex flex-wrap items-center justify-between gap-2 text-ink-primary studio-card">
                  <div className="flex items-center gap-2 font-semibold">
                    {executionSummary.overallStatus === 'pass' ? (
                      <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                    ) : executionSummary.overallStatus === 'warn' ? (
                      <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                    ) : (
                      <AlertOctagon className="w-4 h-4 text-danger shrink-0" />
                    )}
                    <span>
                      Contrato {executionSummary.overallStatus.toUpperCase()} —{' '}
                      {executionSummary.passedCount} pass · {executionSummary.warnedCount} warn ·{' '}
                      {executionSummary.failedCount} fail
                    </span>
                  </div>
                  <Badge tone="neutral">{executionSummary.totalExecutionMs.toFixed(1)} ms</Badge>
                </div>

                {executionSummary.results.map((res) => (
                  <div
                    key={res.ruleId}
                    className="rounded-xl border border-border-subtle bg-surface p-3.5 space-y-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge
                          tone={
                            res.status === 'pass'
                              ? 'green'
                              : res.status === 'warn'
                                ? 'amber'
                                : 'red'
                          }
                        >
                          {res.status.toUpperCase()}
                        </Badge>
                        <span className="font-semibold text-ink-primary">{res.ruleName}</span>
                        <Badge tone="neutral">{res.ruleType}</Badge>
                      </div>
                      <div className="flex items-center gap-2 font-mono">
                        <span
                          className={
                            res.failingRowCount > 0 ? 'text-danger font-semibold' : 'text-ok'
                          }
                        >
                          {res.failingRowCount.toLocaleString('pt-BR')} falha(s)
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Code2 className="w-3 h-3" />}
                          onClick={() => openInvestigationSql(res.compiledSql)}
                        >
                          SQL
                        </Button>
                      </div>
                    </div>

                    {res.errorMessage && (
                      <div className="p-2 rounded bg-elevated border border-border-subtle text-danger font-mono text-[11px]">
                        {res.errorMessage}
                      </div>
                    )}

                    {res.sampleFailingRows.length > 0 && (
                      <div className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas">
                        <table className="w-full text-left border-collapse font-mono text-[11px]">
                          <thead>
                            <tr className="bg-elevated border-b border-border-strong text-ink-secondary">
                              {Object.keys(res.sampleFailingRows[0]).map((col) => (
                                <th key={col} className="py-1.5 px-2 whitespace-nowrap">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border-subtle/50">
                            {res.sampleFailingRows.slice(0, 5).map((row, rIdx) => (
                              <tr key={rIdx}>
                                {Object.keys(res.sampleFailingRows[0]).map((col) => (
                                  <td
                                    key={col}
                                    className="py-1.5 px-2 whitespace-nowrap max-w-44 truncate text-ink-primary"
                                    title={formatCellDisplay(row[col])}
                                  >
                                    {formatCellDisplay(row[col])}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {rightTab === 'dbt' && dbtBundle && (
          <div className="space-y-4">
            <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-ink-primary flex items-center gap-1.5 flex-wrap">
                    <span>dbt Core</span>
                    <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-elevated text-ink-primary">
                      schema.yml
                    </code>
                    <span className="text-ink-muted font-normal">({dbtBundle.modelName})</span>
                  </div>
                  <p className="text-xs text-ink-muted mt-1">
                    Inclui{' '}
                    <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-secondary">
                      data_tests
                    </code>{' '}
                    nativos (unique, not_null, accepted_values, relationships) e tags{' '}
                    <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-secondary">
                      meta.pii
                    </code>{' '}
                    vindas do Raio-X.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={
                      copiedKey === 'yaml' ? (
                        <Check className="w-3.5 h-3.5 text-ok" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )
                    }
                    onClick={() => void copyText('yaml', dbtBundle.schemaYaml)}
                  >
                    {copiedKey === 'yaml' ? 'Copiado' : 'Copiar YAML'}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Download className="w-3.5 h-3.5" />}
                    onClick={() =>
                      void saveExportedTextFile({
                        defaultFileName: `${dbtBundle.modelName}_schema.yml`,
                        content: dbtBundle.schemaYaml,
                        mimeType: 'text/yaml',
                        filters: [{ name: 'YAML', extensions: ['yml', 'yaml'] }],
                      })
                    }
                  >
                    Salvar schema.yml
                  </Button>
                </div>
              </div>

              <pre className="p-3 rounded-lg bg-inset border border-border-strong font-mono text-xs text-ink-primary overflow-x-auto leading-relaxed">
                {dbtBundle.schemaYaml}
              </pre>
            </div>

            {dbtBundle.singularTests.length > 0 && (
              <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
                <div className="text-sm font-semibold text-ink-primary flex items-center gap-1.5 flex-wrap">
                  <span>Testes Singulares dbt</span>
                  <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-elevated text-ink-primary">
                    tests/*.sql
                  </code>
                  <span className="text-ink-muted font-normal">— Cross-Column / Range / SQL</span>
                </div>
                {dbtBundle.singularTests.map((t) => (
                  <div
                    key={t.fileName}
                    className="rounded-lg border border-border-subtle bg-canvas p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-ink-primary font-medium">
                        {t.fileName}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={
                            copiedKey === t.fileName ? (
                              <Check className="w-3 h-3 text-ok" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )
                          }
                          onClick={() => void copyText(t.fileName, t.sql)}
                        >
                          Copiar
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Download className="w-3 h-3" />}
                          onClick={() =>
                            void saveExportedTextFile({
                              defaultFileName: t.fileName.split('/').pop() ?? 'test.sql',
                              content: t.sql,
                              mimeType: 'text/plain',
                              filters: [{ name: 'SQL', extensions: ['sql'] }],
                            })
                          }
                        >
                          Salvar .sql
                        </Button>
                      </div>
                    </div>
                    <pre className="p-2.5 rounded bg-inset font-mono text-[11px] text-ink-primary overflow-x-auto">
                      {t.sql}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {rightTab === 'report' && (
          <div className="space-y-4">
            {/* Barra de Privacidade & Export */}
            <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={redactRowSamples}
                    onChange={(e) => setRedactRowSamples(e.target.checked)}
                    className="accent-ok"
                  />
                  <Lock className="w-3.5 h-3.5 text-ok" />
                  <span className="font-medium text-ink-primary">
                    Ocultar amostras de linhas (Metadata-Only · LGPD Safe)
                  </span>
                  <Badge tone={redactRowSamples ? 'green' : 'amber'}>
                    {redactRowSamples ? '0 linhas brutas' : 'Inclui amostras'}
                  </Badge>
                </label>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="inline-flex rounded-md border border-border-subtle bg-inset p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setReportFormat('markdown')}
                      className={`px-2.5 py-0.5 rounded cursor-pointer transition-colors ${
                        reportFormat === 'markdown'
                          ? 'bg-elevated text-ink-primary font-medium'
                          : 'text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      Markdown
                    </button>
                    <button
                      type="button"
                      onClick={() => setReportFormat('json')}
                      className={`px-2.5 py-0.5 rounded cursor-pointer transition-colors ${
                        reportFormat === 'json'
                          ? 'bg-elevated text-ink-primary font-medium'
                          : 'text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => setReportFormat('html')}
                      className={`px-2.5 py-0.5 rounded cursor-pointer transition-colors ${
                        reportFormat === 'html'
                          ? 'bg-elevated text-ink-primary font-medium'
                          : 'text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      HTML
                    </button>
                  </div>

                  <Button
                    size="sm"
                    variant="secondary"
                    icon={
                      copiedKey === 'report' ? (
                        <Check className="w-3.5 h-3.5 text-ok" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )
                    }
                    onClick={() => void copyText('report', exportedReportContent)}
                  >
                    {copiedKey === 'report' ? 'Copiado' : 'Copiar'}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Printer className="w-3.5 h-3.5" />}
                    disabled={exportingPdf || !reportExportInput}
                    onClick={() => void handleExportPdf()}
                    title="Exportar relatório formatado em PDF A4"
                  >
                    {exportingPdf ? 'Gerando PDF...' : 'PDF'}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Download className="w-3.5 h-3.5" />}
                    onClick={() =>
                      void saveExportedTextFile({
                        defaultFileName: `dataaudit-${activeTable}.${
                          reportFormat === 'markdown'
                            ? 'md'
                            : reportFormat === 'json'
                              ? 'json'
                              : 'html'
                        }`,
                        content: exportedReportContent,
                        mimeType:
                          reportFormat === 'markdown'
                            ? 'text/markdown'
                            : reportFormat === 'json'
                              ? 'application/json'
                              : 'text/html',
                        filters:
                          reportFormat === 'markdown'
                            ? [{ name: 'Markdown', extensions: ['md'] }]
                            : reportFormat === 'json'
                              ? [{ name: 'JSON', extensions: ['json'] }]
                              : [{ name: 'HTML Autônomo', extensions: ['html'] }],
                      })
                    }
                  >
                    Salvar{' '}
                    {reportFormat === 'markdown'
                      ? '.md'
                      : reportFormat === 'json'
                        ? '.json'
                        : '.html'}
                  </Button>
                </div>
              </div>

              {reportFormat === 'html' ? (
                <iframe
                  title={`Preview HTML ${activeTable}`}
                  srcDoc={exportedReportContent}
                  sandbox="allow-scripts allow-modals"
                  className="w-full h-[520px] rounded-lg border border-border-strong bg-white"
                />
              ) : (
                <pre className="p-3 rounded-lg bg-inset border border-border-strong font-mono text-[11px] text-ink-primary overflow-x-auto max-h-[520px] whitespace-pre-wrap leading-relaxed">
                  {exportedReportContent}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <SplitWorkspace
      direction="horizontal"
      autoSaveId="dataaudit:dq:h"
      defaultSizes={[45, 55]}
      minSizes={[30, 34]}
      first={leftPane}
      second={rightPane}
    />
  );
}
