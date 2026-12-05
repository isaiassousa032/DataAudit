import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  CalendarClock,
  CornerDownLeft,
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
  RotateCcw,
  Search,
  Sliders,
  Sparkles,
  Sun,
  Table2,
  TerminalSquare,
  X,
} from 'lucide-react';
import {
  filterAndRankCommands,
  type SearchableCommandItem,
} from '@/app/layout/commandPaletteSearch';
import { WORKSPACE_NAV_ITEMS } from '@/app/layout/navigation';
import { useAuditStore, type ActiveWorkspaceView } from '@/app/store/useAuditStore';
import { Badge, Kbd } from '@/shared/ui';

interface PaletteCommand extends SearchableCommandItem {
  icon: ReactNode;
  shortcut?: string[];
  badge?: { label: string; tone: 'neutral' | 'cyan' | 'green' | 'amber' | 'red' };
  run: () => void | Promise<void>;
}

const VIEW_ICONS: Record<ActiveWorkspaceView, ReactNode> = {
  sources: <HardDrive className="w-4 h-4" />,
  xray: <Activity className="w-4 h-4" />,
  workbench: <TerminalSquare className="w-4 h-4" />,
  joins: <GitMerge className="w-4 h-4" />,
  dq: <FileCheck2 className="w-4 h-4" />,
  diff: <GitCompareArrows className="w-4 h-4" />,
  temporal: <CalendarClock className="w-4 h-4" />,
  modeler: <Network className="w-4 h-4" />,
  dbt: <FolderGit2 className="w-4 h-4" />,
  settings: <Sliders className="w-4 h-4" />,
};

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    activeView,
    setActiveView,
    setProjectsModalOpen,
    tables,
    selectedTableName,
    auditReportsByTable,
    preferences,
    openTableInXRay,
    openTableInWorkbench,
    openTableInDqContracts,
    runAuditForTable,
    loadQuickDemoTable,
    resetSession,
    toggleTheme,
    toggleSidebarCollapsed,
    toggleAiDrawer,
  } = useAuditStore();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [commandPaletteOpen]);

  const allCommands = useMemo<PaletteCommand[]>(() => {
    const hasSearch = query.trim().length > 0;
    const list: PaletteCommand[] = [];

    // 1. Navegação
    for (const nav of WORKSPACE_NAV_ITEMS) {
      list.push({
        id: `nav:${nav.id}`,
        section: 'Navegação',
        title: nav.label,
        subtitle: nav.description,
        keywords: [nav.id, nav.shortLabel, nav.shortcut, 'ir', 'abrir', 'tela', 'aba'],
        icon: VIEW_ICONS[nav.id],
        shortcut: nav.shortcut.split('+'),
        badge:
          activeView === nav.id ? { label: 'Atual', tone: 'neutral' } : undefined,
        run: () => setActiveView(nav.id),
      });
    }

    // 2. Tabelas na sessão
    for (const tbl of tables) {
      const report = auditReportsByTable[tbl.tableName];
      const healthBadge = report
        ? {
            label: `Saúde ${report.healthScore}`,
            tone: (report.healthScore >= 85
              ? 'green'
              : report.healthScore >= 55
                ? 'amber'
                : 'red') as 'green' | 'amber' | 'red',
          }
        : {
            label: `${tbl.rowCount.toLocaleString('pt-BR')} linhas`,
            tone: 'neutral' as const,
          };

      list.push({
        id: `table:xray:${tbl.tableName}`,
        section: 'Tabelas na Sessão',
        title: `Raio-X · ${tbl.tableName}`,
        subtitle: `${tbl.rowCount.toLocaleString('pt-BR')} linhas · ${tbl.columns.length} colunas · Profiling, Higiene, Grão e PII`,
        keywords: ['tabela', 'xray', 'raio-x', 'auditar', 'profiling', tbl.tableName],
        icon: <Table2 className="w-4 h-4" />,
        badge: healthBadge,
        run: () => openTableInXRay(tbl.tableName),
      });

      if (hasSearch || tables.length <= 4) {
        list.push({
          id: `table:sql:${tbl.tableName}`,
          section: 'Tabelas na Sessão',
          title: `SQL Preview · ${tbl.tableName}`,
          subtitle: `Abrir SELECT * FROM ${tbl.tableName} LIMIT 100 no SQL Workbench`,
          keywords: ['sql', 'preview', 'select', 'workbench', tbl.tableName],
          icon: <TerminalSquare className="w-4 h-4" />,
          run: () => openTableInWorkbench(tbl.tableName, 'preview'),
        });

        list.push({
          id: `table:dq:${tbl.tableName}`,
          section: 'Tabelas na Sessão',
          title: `Contratos DQ · ${tbl.tableName}`,
          subtitle: `Validar regras cross-column e exportar dbt schema.yml`,
          keywords: ['dq', 'contrato', 'dbt', 'yaml', 'regras', tbl.tableName],
          icon: <FileCheck2 className="w-4 h-4" />,
          run: () => openTableInDqContracts(tbl.tableName),
        });
      }
    }

    // 3. Ações Rápidas
    list.push({
      id: 'action:toggle-ai-drawer',
      section: 'Ações Rápidas',
      title: 'Abrir / Fechar Assistente IA (Strict Privacy)',
      subtitle: 'Copiloto acoplável com Firewall Metadata-Only, Ollama local e BYOK opcional',
      keywords: ['ia', 'ai', 'copilot', 'ollama', 'gemini', 'claude', 'openai', 'assistente'],
      icon: <Sparkles className="w-4 h-4" />,
      shortcut: ['Ctrl', 'Shift', 'A'],
      run: () => toggleAiDrawer(),
    });

    list.push({
      id: 'action:toggle-theme',
      section: 'Ações Rápidas',
      title:
        preferences.theme === 'dark'
          ? 'Alternar para Modo Claro (Light Studio)'
          : 'Alternar para Modo Escuro (Dark Studio)',
      subtitle: 'Troca imediatamente a paleta da interface e o tema do Monaco Editor',
      keywords: ['tema', 'theme', 'claro', 'escuro', 'light', 'dark', 'aparencia'],
      icon:
        preferences.theme === 'dark' ? (
          <Sun className="w-4 h-4" />
        ) : (
          <Moon className="w-4 h-4" />
        ),
      shortcut: ['Ctrl', 'Shift', 'L'],
      run: () => toggleTheme(),
    });

    list.push({
      id: 'action:toggle-sidebar',
      section: 'Ações Rápidas',
      title: preferences.sidebarCollapsed
        ? 'Expandir Barra Lateral'
        : 'Recolher Barra Lateral (Icon Rail)',
      subtitle: 'Ganha espaço horizontal para tabelas largas e editor SQL',
      keywords: ['sidebar', 'barra', 'lateral', 'recolher', 'expandir', 'menu'],
      icon: preferences.sidebarCollapsed ? (
        <PanelLeftOpen className="w-4 h-4" />
      ) : (
        <PanelLeftClose className="w-4 h-4" />
      ),
      shortcut: ['Ctrl', 'B'],
      run: () => toggleSidebarCollapsed(),
    });

    if (selectedTableName) {
      list.push({
        id: 'action:rerun-xray',
        section: 'Ações Rápidas',
        title: `Re-executar Raio-X em ${selectedTableName}`,
        subtitle: 'Atualiza profiling, higiene de strings, grão e scanner PII/LGPD',
        keywords: ['reexecutar', 'rodar', 'auditar', 'raio-x', selectedTableName],
        icon: <Activity className="w-4 h-4" />,
        run: async () => {
          setActiveView('xray');
          await runAuditForTable(selectedTableName);
        },
      });
    }

    list.push({
      id: 'action:projects-modal',
      section: 'Ações Rápidas',
      title: 'Projetos & Workspaces Salvos',
      subtitle: 'Salve ou reabra grupos de fontes, abas SQL, contratos DQ e conexões',
      keywords: ['projeto', 'workspace', 'salvar', 'abrir', 'sessao', 'project'],
      icon: <FolderKanban className="w-4 h-4" />,
      run: () => setProjectsModalOpen(true),
    });

    list.push({
      id: 'action:load-demo',
      section: 'Ações Rápidas',
      title: 'Carregar Tabela Demo (demo_dirty_orders)',
      subtitle: 'Cria dataset sintético com duplicatas, nulos disfarçados, outliers e PII',
      keywords: ['demo', 'exemplo', 'fixture', 'orders', 'teste'],
      icon: <Sparkles className="w-4 h-4" />,
      run: () => loadQuickDemoTable(),
    });

    list.push({
      id: 'action:reset-session',
      section: 'Ações Rápidas',
      title: 'Reiniciar Sessão do Motor DuckDB',
      subtitle: 'Limpa tabelas temporárias e reinicia o worker analítico limpo',
      keywords: ['reset', 'reiniciar', 'limpar', 'sessao', 'duckdb'],
      icon: <RotateCcw className="w-4 h-4 text-danger" />,
      run: () => resetSession(),
    });

    return list;
  }, [
    activeView,
    auditReportsByTable,
    loadQuickDemoTable,
    openTableInDqContracts,
    openTableInWorkbench,
    openTableInXRay,
    preferences.sidebarCollapsed,
    preferences.theme,
    query,
    resetSession,
    runAuditForTable,
    selectedTableName,
    setActiveView,
    setProjectsModalOpen,
    tables,
    toggleAiDrawer,
    toggleSidebarCollapsed,
    toggleTheme,
  ]);

  const filtered = useMemo(
    () => filterAndRankCommands(allCommands, query),
    [allCommands, query]
  );

  // Agrupa mantendo a ordem ranqueada de seções
  const grouped = useMemo(() => {
    const sections = new Map<string, PaletteCommand[]>();
    for (const item of filtered) {
      const existing = sections.get(item.section);
      if (existing) existing.push(item);
      else sections.set(item.section, [item]);
    }
    return Array.from(sections.entries());
  }, [filtered]);

  const flatOrdered = useMemo(
    () => grouped.flatMap(([, items]) => items),
    [grouped]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const current = flatOrdered[activeIndex];
    if (current) {
      itemRefs.current[current.id]?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, flatOrdered]);

  if (!commandPaletteOpen) return null;

  const executeItem = (item: PaletteCommand) => {
    setCommandPaletteOpen(false);
    void item.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setCommandPaletteOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatOrdered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatOrdered.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatOrdered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatOrdered.length) % flatOrdered.length);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = flatOrdered[activeIndex];
      if (chosen) executeItem(chosen);
    }
  };

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[11vh] px-4 backdrop-blur-[2px]"
      style={{ backgroundColor: 'var(--da-backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setCommandPaletteOpen(false);
        }
      }}
      onKeyDown={handleKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette do DataAudit"
    >
      <div className="w-full max-w-xl rounded-xl border border-border-strong bg-surface studio-popover overflow-hidden flex flex-col max-h-[70vh]">
        {/* Input Header */}
        <div className="flex items-center gap-2.5 px-3.5 h-12 border-b border-border-subtle shrink-0">
          <Search className="w-4 h-4 text-ink-secondary shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Digite um comando, nome de tabela ou tela..."
            className="flex-1 bg-transparent text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1 rounded hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
              title="Limpar busca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <Kbd>Esc</Kbd>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto py-2 px-2 space-y-2.5">
          {grouped.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-xs font-medium text-ink-secondary">
                Nenhum comando encontrado para &ldquo;{query}&rdquo;
              </div>
              <div className="text-[11px] text-ink-muted">
                Tente buscar por &ldquo;raio-x&rdquo;, &ldquo;tema&rdquo;, &ldquo;sql&rdquo;,
                &ldquo;demo&rdquo; ou o nome de uma tabela carregada.
              </div>
            </div>
          ) : (
            grouped.map(([sectionTitle, items]) => (
              <div key={sectionTitle} className="space-y-0.5">
                <div className="px-2.5 py-1 text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                  {sectionTitle}
                </div>
                {items.map((item) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        itemRefs.current[item.id] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => executeItem(item)}
                      className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer border ${
                        isActive
                          ? 'bg-elevated border-border-subtle text-ink-primary'
                          : 'border-transparent text-ink-secondary hover:bg-elevated/60'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 border ${
                            isActive
                              ? 'bg-surface border-border-strong text-ink-primary'
                              : 'bg-elevated/70 border-border-subtle text-ink-muted'
                          }`}
                        >
                          {item.icon}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-ink-primary truncate">
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div className="text-[11px] text-ink-muted truncate">
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.badge && (
                          <Badge tone={item.badge.tone}>{item.badge.label}</Badge>
                        )}
                        {item.shortcut && (
                          <span className="hidden sm:inline-flex items-center gap-0.5">
                            {item.shortcut.map((k) => (
                              <Kbd key={k}>{k}</Kbd>
                            ))}
                          </span>
                        )}
                        {isActive && (
                          <CornerDownLeft className="w-3.5 h-3.5 text-ink-secondary ml-0.5" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer Legend */}
        <div className="h-8 px-3.5 border-t border-border-subtle bg-canvas/60 flex items-center justify-between text-[10px] font-mono text-ink-muted shrink-0">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Kbd className="h-4 min-w-[1rem] text-[9px]">↑</Kbd>
              <Kbd className="h-4 min-w-[1rem] text-[9px]">↓</Kbd>
              <span>Navegar</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd className="h-4 min-w-[1rem] text-[9px]">↵</Kbd>
              <span>Executar</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd className="h-4 min-w-[1rem] text-[9px]">Esc</Kbd>
              <span>Fechar</span>
            </span>
          </div>
          <span className="tabular-nums">
            {flatOrdered.length} {flatOrdered.length === 1 ? 'resultado' : 'resultados'}
          </span>
        </div>
      </div>
    </div>
  );
}
