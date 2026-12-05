import { useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  FileCheck2,
  FolderGit2,
  FolderKanban,
  GitCompareArrows,
  GitMerge,
  HardDrive,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RotateCcw,
  Search,
  Sliders,
  Sparkles,
  Sun,
  Table2,
  TerminalSquare,
  X,
} from 'lucide-react';
import { CommandPalette } from '@/app/layout/CommandPalette';
import {
  getWorkspaceNavMeta,
  WORKSPACE_NAV_ITEMS,
  type WorkspaceNavMeta,
} from '@/app/layout/navigation';
import { StatusBar } from '@/app/layout/StatusBar';
import { useAuditStore, type ActiveWorkspaceView } from '@/app/store/useAuditStore';
import { AiAssistantDrawer } from '@/features/ai-assistant';
import { ProjectManagerModal } from '@/features/projects';
import { Badge, Button, Kbd } from '@/shared/ui';

const VIEW_ICONS: Record<ActiveWorkspaceView, ReactNode> = {
  sources: <HardDrive className="w-4 h-4 shrink-0" />,
  xray: <Activity className="w-4 h-4 shrink-0" />,
  workbench: <TerminalSquare className="w-4 h-4 shrink-0" />,
  joins: <GitMerge className="w-4 h-4 shrink-0" />,
  dq: <FileCheck2 className="w-4 h-4 shrink-0" />,
  diff: <GitCompareArrows className="w-4 h-4 shrink-0" />,
  temporal: <CalendarClock className="w-4 h-4 shrink-0" />,
  modeler: <Network className="w-4 h-4 shrink-0" />,
  dbt: <FolderGit2 className="w-4 h-4 shrink-0" />,
  settings: <Sliders className="w-4 h-4 shrink-0" />,
};

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeView,
    setActiveView,
    tables,
    selectedTableName,
    auditReportsByTable,
    preferences,
    openTableInXRay,
    openTableInWorkbench,
    openTableInDqContracts,
    loadQuickDemoTable,
    bannerError,
    clearBannerError,
    resetSession,
    setCommandPaletteOpen,
    setProjectsModalOpen,
    activeProjectName,
    toggleTheme,
    toggleSidebarCollapsed,
    aiDrawerOpen,
    toggleAiDrawer,
  } = useAuditStore();

  const [tableFilter, setTableFilter] = useState('');

  const sidebarCollapsed = preferences.sidebarCollapsed;
  const activeMeta = getWorkspaceNavMeta(activeView);
  const selectedReport = selectedTableName
    ? auditReportsByTable[selectedTableName]
    : undefined;

  const primaryNavItems = useMemo(
    () => WORKSPACE_NAV_ITEMS.filter((item) => item.group === 'workspace'),
    []
  );
  const systemNavItems = useMemo(
    () => WORKSPACE_NAV_ITEMS.filter((item) => item.group === 'system'),
    []
  );

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((t) => t.tableName.toLowerCase().includes(q));
  }, [tables, tableFilter]);

  const renderNavButton = (item: WorkspaceNavMeta) => {
    const isActive = activeView === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setActiveView(item.id)}
        title={
          sidebarCollapsed
            ? `${item.label} (${item.shortcut})`
            : `${item.description} (${item.shortcut})`
        }
        className={`group relative w-full flex items-center ${
          sidebarCollapsed ? 'justify-center px-0 py-1.5' : 'justify-between gap-2 px-2.5 py-1.5'
        } rounded-lg text-xs transition-all duration-150 cursor-pointer border ${
          isActive
            ? 'bg-elevated text-ink-primary font-medium border-border-subtle shadow-[var(--da-shadow-card)]'
            : 'border-transparent text-ink-secondary hover:bg-elevated/60 hover:text-ink-primary'
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <span
            className={`transition-colors ${
              isActive
                ? 'text-ink-primary'
                : 'text-ink-muted group-hover:text-ink-primary'
            }`}
          >
            {VIEW_ICONS[item.id]}
          </span>
          {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
        </span>
        {!sidebarCollapsed && (
          <span
            className={`text-[10px] font-mono transition-opacity ${
              isActive
                ? 'text-ink-muted opacity-90'
                : 'text-ink-muted opacity-0 group-hover:opacity-75'
            }`}
          >
            {item.shortcut}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-ink-primary overflow-hidden">
      {/* Topbar */}
      <header className="h-12 px-3 border-b border-border-subtle bg-surface flex items-center justify-between gap-3 shrink-0 select-none">
        {/* Left: Sidebar Toggle + Brand + Context Breadcrumb */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => void toggleSidebarCollapsed()}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-elevated transition-colors cursor-pointer shrink-0"
            title={
              sidebarCollapsed
                ? 'Expandir barra lateral (Ctrl+B)'
                : 'Recolher barra lateral (Ctrl+B)'
            }
            aria-label={
              sidebarCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'
            }
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveView('sources')}
            className="flex items-center gap-2 px-1 rounded-lg hover:opacity-90 transition-opacity cursor-pointer shrink-0"
            title="DataAudit — Voltar para Fontes & Ingestão"
          >
            <span className="font-semibold text-sm tracking-tight text-ink-primary">
              DataAudit
            </span>
            <Badge tone="neutral" className="hidden sm:inline-flex text-[10px] py-0">
              v0.5.0
            </Badge>
          </button>

          {/* Breadcrumb de contexto */}
          <div className="hidden lg:flex items-center gap-1.5 min-w-0 pl-1 text-xs">
            <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" />
            <span className="inline-flex items-center gap-1.5 text-ink-primary font-medium shrink-0">
              <span className="text-ink-secondary">{VIEW_ICONS[activeView]}</span>
              <span className="whitespace-nowrap">{activeMeta.shortLabel}</span>
            </span>

            {selectedTableName && activeView !== 'sources' && activeView !== 'settings' && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                <button
                  type="button"
                  onClick={() => setCommandPaletteOpen(true)}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-elevated/90 hover:bg-elevated border border-border-subtle hover:border-border-strong font-mono text-[11px] text-ink-primary transition-colors cursor-pointer max-w-[165px]"
                  title="Trocar tabela ativa via Command Palette (Ctrl+K)"
                >
                  {selectedReport && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        selectedReport.healthScore >= 85
                          ? 'bg-ok'
                          : selectedReport.healthScore >= 55
                            ? 'bg-warn'
                            : 'bg-danger'
                      }`}
                    />
                  )}
                  <span className="truncate">{selectedTableName}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Center: Command Palette Search Trigger */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex-1 min-w-[140px] max-w-[270px] h-8 px-2.5 rounded-lg bg-inset hover:bg-elevated/80 border border-border-subtle hover:border-border-strong flex items-center justify-between gap-2 text-xs text-ink-muted hover:text-ink-secondary transition-all cursor-pointer"
          title="Abrir Command Palette (Ctrl+K)"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="w-3.5 h-3.5 text-ink-muted shrink-0" />
            <span className="truncate">Buscar comandos, tabelas ou ações...</span>
          </span>
          <span className="hidden sm:inline-flex items-center gap-0.5 shrink-0">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>

        {/* Right: Projects + AI Copilot Toggle + Theme Toggle + Session Reset */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setProjectsModalOpen(true)}
            className="h-8 px-2.5 rounded-lg border border-border-subtle bg-elevated hover:bg-border-subtle text-ink-primary font-medium text-xs inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-[var(--da-shadow-card)] max-w-[140px]"
            title="Salvar ou reabrir Projetos / Workspaces"
          >
            <FolderKanban className="w-3.5 h-3.5 shrink-0 text-ink-secondary" />
            <span className="hidden lg:inline truncate">{activeProjectName ?? 'Projetos'}</span>
          </button>

          <button
            type="button"
            onClick={toggleAiDrawer}
            className={`h-8 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-[var(--da-shadow-card)] ${
              aiDrawerOpen
                ? 'bg-btn-primary text-btn-primary-ink border-transparent font-semibold'
                : 'border-border-subtle bg-elevated hover:bg-border-subtle text-ink-primary font-medium'
            }`}
            title="Abrir / Fechar Assistente IA Strict Privacy (Ctrl+Shift+A)"
            aria-label="Assistente IA Strict Privacy"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">IA</span>
            {preferences.privacyMode !== 'offline_only' && !aiDrawerOpen && (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  preferences.privacyMode === 'local_ollama_only' ? 'bg-ok' : 'bg-warn'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => void toggleTheme()}
            className="h-8 px-2.5 rounded-lg border border-border-subtle bg-elevated hover:bg-border-subtle text-xs text-ink-primary inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-[var(--da-shadow-card)]"
            title="Alternar tema Claro / Escuro (Ctrl+Shift+L)"
            aria-label="Alternar tema Claro / Escuro"
          >
            {preferences.theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-ink-secondary" />
                <span className="hidden md:inline font-medium">Claro</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-ink-secondary" />
                <span className="hidden md:inline font-medium">Escuro</span>
              </>
            )}
          </button>

          <Button
            size="sm"
            variant="ghost"
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={() => void resetSession()}
            title="Reiniciar sessão do DuckDB"
            aria-label="Reiniciar sessão do DuckDB"
          />
        </div>
      </header>

      {/* Banner de erro global */}
      {bannerError && (
        <div className="px-3.5 py-2 bg-danger/12 border-b border-danger/35 text-xs text-danger flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate font-medium">{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={clearBannerError}
            className="p-0.5 rounded hover:bg-danger/20 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body: Collapsible Sidebar + Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <aside
          className={`${
            sidebarCollapsed ? 'w-14' : 'w-64'
          } shrink-0 border-r border-border-subtle bg-surface flex flex-col overflow-hidden transition-[width] duration-200 ease-out select-none`}
        >
          {/* Navegação principal */}
          <nav className="p-2 space-y-1 border-b border-border-subtle">
            {!sidebarCollapsed && (
              <div className="px-2 pt-0.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                Workspace
              </div>
            )}
            <div className="space-y-0.5">{primaryNavItems.map(renderNavButton)}</div>

            <div className="my-2 border-t border-border-subtle/80" />

            {!sidebarCollapsed && (
              <div className="px-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                Sistema
              </div>
            )}
            <div className="space-y-0.5">{systemNavItems.map(renderNavButton)}</div>
          </nav>

          {/* Catálogo de tabelas na sessão */}
          {sidebarCollapsed ? (
            <div className="flex-1 flex flex-col items-center justify-end pb-3 gap-2">
              <button
                type="button"
                onClick={() => void toggleSidebarCollapsed()}
                className="w-9 h-9 rounded-lg border border-border-subtle bg-elevated hover:bg-border-subtle flex flex-col items-center justify-center gap-0.5 text-ink-secondary hover:text-ink-primary transition-colors cursor-pointer"
                title={`${tables.length} tabela(s) na sessão — clique para expandir sidebar`}
              >
                <Table2 className="w-3.5 h-3.5 text-ink-secondary" />
                <span className="font-mono text-[9px] leading-none tabular-nums">
                  {tables.length}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-2">
              <div className="px-1.5 py-1 flex items-center justify-between gap-1">
                <span className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                  Tabelas na Sessão
                </span>
                <div className="flex items-center gap-1">
                  <span className="px-1.5 py-0.5 rounded bg-elevated font-mono text-[10px] text-ink-secondary tabular-nums">
                    {tables.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveView('sources')}
                    className="p-0.5 rounded hover:bg-elevated text-ink-muted hover:text-ink-primary transition-colors cursor-pointer"
                    title="Importar nova fonte de dados"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {tables.length > 0 && (
                <div className="px-1 mt-1 mb-1.5">
                  <div className="relative">
                    <Search className="w-3 h-3 text-ink-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={tableFilter}
                      onChange={(e) => setTableFilter(e.target.value)}
                      placeholder="Filtrar tabelas..."
                      className="w-full h-7 pl-7 pr-6 rounded-md bg-inset border border-border-subtle text-[11px] text-ink-primary placeholder:text-ink-muted focus:border-border-strong focus:outline-none"
                    />
                    {tableFilter && (
                      <button
                        type="button"
                        onClick={() => setTableFilter('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink-primary cursor-pointer"
                        aria-label="Limpar filtro de tabelas"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex-1 overflow-y-auto space-y-0.5 mt-0.5">
                {tables.length === 0 ? (
                  <div className="mx-1 mt-2 p-3 rounded-lg border border-dashed border-border-strong/80 bg-canvas/50 text-center space-y-2">
                    <div className="text-[11px] text-ink-secondary font-medium">
                      Sessão vazia
                    </div>
                    <p className="text-[10px] text-ink-muted leading-relaxed">
                      Arraste um arquivo na aba Fontes ou carregue o dataset demo para testar o
                      Raio-X.
                    </p>
                    <div className="flex items-center justify-center gap-1.5 pt-0.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-6 px-2 text-[10px]"
                        onClick={() => setActiveView('sources')}
                      >
                        Importar
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        className="h-6 px-2 text-[10px]"
                        icon={<Sparkles className="w-3 h-3" />}
                        onClick={() => void loadQuickDemoTable()}
                      >
                        Demo
                      </Button>
                    </div>
                  </div>
                ) : filteredTables.length === 0 ? (
                  <div className="px-2 py-4 text-[11px] text-ink-muted text-center">
                    Nenhuma tabela para &ldquo;{tableFilter}&rdquo;
                  </div>
                ) : (
                  filteredTables.map((tbl) => {
                    const selected = selectedTableName === tbl.tableName;
                    const report = auditReportsByTable[tbl.tableName];
                    return (
                      <div
                        key={tbl.tableName}
                        className={`group w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-1.5 text-xs transition-colors border ${
                          selected
                            ? 'bg-elevated text-ink-primary border-border-strong shadow-[var(--da-shadow-card)]'
                            : 'border-transparent text-ink-secondary hover:bg-elevated/70 hover:text-ink-primary'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void openTableInXRay(tbl.tableName)}
                          className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                          title={`Abrir Raio-X de ${tbl.tableName} (${tbl.rowCount.toLocaleString('pt-BR')} linhas)`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              report
                                ? report.healthScore >= 85
                                  ? 'bg-ok'
                                  : report.healthScore >= 55
                                    ? 'bg-warn'
                                    : 'bg-danger'
                                : 'bg-border-strong'
                            }`}
                            title={
                              report
                                ? `Saúde: ${report.healthScore}/100`
                                : 'Ainda não auditada'
                            }
                          />
                          <span className="font-mono text-[11px] truncate">{tbl.tableName}</span>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <span className="font-mono text-[10px] text-ink-muted tabular-nums group-hover:hidden">
                            {tbl.rowCount.toLocaleString('pt-BR')}
                          </span>
                          <div className="hidden group-hover:flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => openTableInWorkbench(tbl.tableName, 'preview')}
                              title="Abrir no SQL Workbench"
                              className="p-1 rounded hover:bg-surface text-ink-muted hover:text-ink-primary cursor-pointer"
                            >
                              <TerminalSquare className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openTableInDqContracts(tbl.tableName)}
                              title="Abrir Contratos DQ"
                              className="p-1 rounded hover:bg-surface text-ink-muted hover:text-ink-primary cursor-pointer"
                            >
                              <FileCheck2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </aside>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-canvas">{children}</main>

        {/* Docked Strict Privacy AI Copilot Drawer (Ctrl+Shift+A) */}
        <AiAssistantDrawer />
      </div>

      {/* IDE Status Bar */}
      <StatusBar />

      {/* Global Command Palette (Ctrl+K) */}
      <CommandPalette />

      {/* Saved Projects / Workspaces Modal */}
      <ProjectManagerModal />
    </div>
  );
}
