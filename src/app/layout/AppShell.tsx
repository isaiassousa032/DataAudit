import type { ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  FileCheck2,
  GitMerge,
  HardDrive,
  RotateCcw,
  ShieldCheck,
  Sliders,
  TerminalSquare,
  X,
} from 'lucide-react';
import { useAuditStore, type ActiveWorkspaceView } from '@/app/store/useAuditStore';
import { Badge, Button } from '@/shared/ui';

interface NavItem {
  id: ActiveWorkspaceView | 'xray' | 'joins' | 'dq';
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  phaseTag?: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'sources', label: 'Fontes & Ingestão', icon: <HardDrive className="w-4 h-4" /> },
  { id: 'xray', label: 'Raio-X da Tabela', icon: <Activity className="w-4 h-4" /> },
  { id: 'workbench', label: 'SQL Workbench', icon: <TerminalSquare className="w-4 h-4" /> },
  { id: 'joins', label: 'JOINs & SQL Linter', icon: <GitMerge className="w-4 h-4" /> },
  { id: 'dq', label: 'Contratos DQ & dbt', icon: <FileCheck2 className="w-4 h-4" /> },
  { id: 'settings', label: 'Motor & Privacidade', icon: <Sliders className="w-4 h-4" /> },
];

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeView,
    setActiveView,
    engineSnapshot,
    tables,
    selectedTableName,
    auditReportsByTable,
    openTableInXRay,
    openTableInWorkbench,
    bannerError,
    clearBannerError,
    resetSession,
  } = useAuditStore();

  const isDesktop = engineSnapshot.runtime === 'electron-native';

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-ink-primary overflow-hidden">
      {/* Topbar */}
      <header className="h-11 px-3 border-b border-border-subtle bg-surface flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-md bg-elevated border border-border-strong flex items-center justify-center shrink-0">
            <Database className="w-3.5 h-3.5 text-info" />
          </div>
          <span className="font-semibold text-sm tracking-tight text-ink-primary">DataAudit</span>
          <Badge tone="neutral">v0.1 · Fase 1B</Badge>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto">
          <Badge tone={isDesktop ? 'cyan' : 'amber'}>
            {isDesktop
              ? `Desktop · DuckDB ${engineSnapshot.duckdbVersion ?? '...'}`
              : `Web Fallback · Wasm ${engineSnapshot.duckdbVersion ?? '...'}`}
          </Badge>

          <Badge
            tone={
              engineSnapshot.status === 'ready'
                ? 'green'
                : engineSnapshot.status === 'error'
                  ? 'red'
                  : 'amber'
            }
          >
            {engineSnapshot.status === 'ready'
              ? `${tables.length} tabela${tables.length === 1 ? '' : 's'}`
              : engineSnapshot.status}
          </Badge>

          <Badge tone="green">
            <ShieldCheck className="w-3 h-3" />
            Offline Only
          </Badge>

          <Button
            size="sm"
            variant="ghost"
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={() => void resetSession()}
            title="Reiniciar sessão do DuckDB"
          />
        </div>
      </header>

      {bannerError && (
        <div className="px-3 py-2 bg-danger/15 border-b border-danger/40 text-xs text-danger flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={clearBannerError}
            className="p-0.5 rounded hover:bg-danger/20 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body: Sidebar + Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <aside className="w-60 shrink-0 border-r border-border-subtle bg-surface/85 flex flex-col overflow-hidden">
          <nav className="p-2 space-y-0.5 border-b border-border-subtle">
            {NAV_ITEMS.map((item) => {
              const isActive = !item.disabled && activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={item.disabled}
                  onClick={() => {
                    if (!item.disabled) {
                      setActiveView(item.id as ActiveWorkspaceView);
                    }
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs transition-colors ${
                    isActive
                      ? 'bg-info/15 text-info font-medium border border-info/30'
                      : item.disabled
                        ? 'text-ink-muted/60 cursor-not-allowed'
                        : 'text-ink-secondary hover:bg-elevated hover:text-ink-primary cursor-pointer'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.phaseTag && (
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-elevated text-ink-muted">
                      {item.phaseTag}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Lista rápida de tabelas carregadas */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-2">
            <div className="px-1.5 py-1 text-[10px] font-mono uppercase tracking-wider text-ink-muted flex items-center justify-between">
              <span>Tabelas na Sessão</span>
              <span>{tables.length}</span>
            </div>
            <div className="flex-1 overflow-y-auto space-y-0.5 mt-1">
              {tables.length === 0 ? (
                <div className="px-2 py-4 text-[11px] text-ink-muted text-center">
                  Sem tabelas carregadas
                </div>
              ) : (
                tables.map((tbl) => {
                  const selected = selectedTableName === tbl.tableName;
                  const report = auditReportsByTable[tbl.tableName];
                  return (
                    <div
                      key={tbl.tableName}
                      className={`w-full px-2 py-1.5 rounded flex items-center justify-between gap-1 text-xs transition-colors ${
                        selected
                          ? 'bg-elevated text-ink-primary border border-border-strong'
                          : 'text-ink-secondary hover:bg-elevated/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void openTableInXRay(tbl.tableName)}
                        className="font-mono text-[11px] truncate flex-1 text-left cursor-pointer"
                        title={`Abrir Raio-X de ${tbl.tableName}`}
                      >
                        {tbl.tableName}
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        {report && (
                          <span
                            className={`w-2 h-2 rounded-full ${
                              report.healthScore >= 85
                                ? 'bg-ok'
                                : report.healthScore >= 55
                                  ? 'bg-warn'
                                  : 'bg-danger'
                            }`}
                            title={`Saúde: ${report.healthScore}/100`}
                          />
                        )}
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                          {tbl.rowCount.toLocaleString('pt-BR')}
                        </span>
                        <button
                          type="button"
                          onClick={() => openTableInWorkbench(tbl.tableName, 'preview')}
                          title="Abrir no SQL Workbench"
                          className="p-0.5 rounded hover:bg-info/15 text-ink-muted hover:text-info cursor-pointer"
                        >
                          <TerminalSquare className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-canvas">{children}</main>
      </div>
    </div>
  );
}
