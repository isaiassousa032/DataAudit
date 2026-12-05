import {
  Activity,
  Command,
  Cpu,
  Moon,
  PanelLeft,
  ShieldCheck,
  Sun,
  Table2,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';

export function StatusBar() {
  const {
    engineSnapshot,
    tables,
    selectedTableName,
    auditReportsByTable,
    auditLoadingTable,
    preferences,
    setActiveView,
    openTableInXRay,
    setCommandPaletteOpen,
    toggleSidebarCollapsed,
    toggleTheme,
  } = useAuditStore();

  const isDesktop = engineSnapshot.runtime === 'electron-native';
  const activeTable = tables.find((t) => t.tableName === selectedTableName) ?? null;
  const activeReport = selectedTableName ? auditReportsByTable[selectedTableName] : undefined;

  const statusDotClass =
    engineSnapshot.status === 'ready'
      ? 'bg-ok'
      : engineSnapshot.status === 'error'
        ? 'bg-danger'
        : 'bg-warn animate-pulse';

  const healthColorClass =
    activeReport && activeReport.healthScore >= 85
      ? 'text-ok'
      : activeReport && activeReport.healthScore >= 55
        ? 'text-warn'
        : 'text-danger';

  return (
    <footer className="h-7 px-2.5 border-t border-border-subtle bg-surface flex items-center justify-between gap-3 text-[11px] text-ink-secondary shrink-0 select-none">
      {/* Left: Engine & Active Table Context */}
      <div className="flex items-center gap-2 min-w-0 overflow-hidden">
        <button
          type="button"
          onClick={() => setActiveView('settings')}
          className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-elevated text-ink-secondary hover:text-ink-primary transition-colors cursor-pointer shrink-0"
          title="Abrir diagnóstico do motor DuckDB"
        >
          <span className={`w-1.5 h-1.5 rounded-full ${statusDotClass}`} />
          <Cpu className="w-3 h-3 text-ink-muted" />
          <span className="font-mono">
            {isDesktop
              ? `Desktop · DuckDB ${engineSnapshot.duckdbVersion ?? '...'}`
              : `Web Fallback · Wasm ${engineSnapshot.duckdbVersion ?? '...'}`}
          </span>
        </button>

        <span className="text-border-strong shrink-0">|</span>

        <button
          type="button"
          onClick={() => setActiveView('sources')}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-elevated hover:text-ink-primary transition-colors cursor-pointer shrink-0 font-mono tabular-nums"
          title="Ver fontes e tabelas carregadas"
        >
          <Table2 className="w-3 h-3 text-ink-muted" />
          <span>
            {tables.length} {tables.length === 1 ? 'tabela' : 'tabelas'}
          </span>
        </button>

        {activeTable && (
          <>
            <span className="text-border-strong hidden sm:inline shrink-0">|</span>
            <button
              type="button"
              onClick={() => void openTableInXRay(activeTable.tableName)}
              className="hidden sm:inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-elevated hover:text-ink-primary transition-colors cursor-pointer min-w-0"
              title={`Abrir Raio-X de ${activeTable.tableName}`}
            >
              <span className="font-mono text-ink-primary truncate max-w-[180px]">
                {activeTable.tableName}
              </span>
              <span className="font-mono text-[10px] text-ink-muted tabular-nums shrink-0">
                {activeTable.rowCount.toLocaleString('pt-BR')} × {activeTable.columns.length} cols
              </span>
              {activeReport && (
                <span className={`font-mono text-[10px] font-semibold tabular-nums shrink-0 ${healthColorClass}`}>
                  · Saúde {activeReport.healthScore}/100
                </span>
              )}
            </button>
          </>
        )}

        {auditLoadingTable && (
          <span className="inline-flex items-center gap-1 text-info font-mono text-[10px] shrink-0">
            <Activity className="w-3 h-3 animate-pulse" />
            Auditando {auditLoadingTable}...
          </span>
        )}
      </div>

      {/* Right: Shortcuts, Privacy & Theme */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-elevated hover:text-ink-primary transition-colors cursor-pointer font-mono text-[10px] text-ink-muted"
          title="Abrir Command Palette (Ctrl+K)"
        >
          <Command className="w-3 h-3" />
          <span>Ctrl+K Paleta</span>
        </button>

        <button
          type="button"
          onClick={() => void toggleSidebarCollapsed()}
          className="hidden lg:inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-elevated hover:text-ink-primary transition-colors cursor-pointer font-mono text-[10px] text-ink-muted"
          title="Recolher ou expandir sidebar (Ctrl+B)"
        >
          <PanelLeft className="w-3 h-3" />
          <span>Ctrl+B</span>
        </button>

        <span className="text-border-strong hidden md:inline">|</span>

        <button
          type="button"
          onClick={() => setActiveView('settings')}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-elevated transition-colors cursor-pointer font-mono text-[10px] ${
            preferences.privacyMode === 'metadata_only_cloud' ? 'text-warn' : 'text-ok'
          }`}
          title="Configurar modo estrito de privacidade e Assistente IA"
        >
          <ShieldCheck className="w-3 h-3" />
          <span>
            {preferences.privacyMode === 'offline_only'
              ? 'Offline Only'
              : preferences.privacyMode === 'local_ollama_only'
                ? 'Ollama Local'
                : 'IA Metadata-Only'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-elevated text-ink-secondary hover:text-ink-primary transition-colors cursor-pointer font-mono text-[10px]"
          title="Alternar tema Claro / Escuro (Ctrl+Shift+L)"
        >
          {preferences.theme === 'dark' ? (
            <>
              <Moon className="w-3 h-3 text-ink-muted" />
              <span className="hidden sm:inline">Escuro</span>
            </>
          ) : (
            <>
              <Sun className="w-3 h-3 text-ink-muted" />
              <span className="hidden sm:inline">Claro</span>
            </>
          )}
        </button>
      </div>
    </footer>
  );
}
