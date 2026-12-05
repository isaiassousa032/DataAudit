import { create } from 'zustand';
import { runTableAudit } from '@/core/audit';
import {
  getDataEngine,
  quoteQualifiedName,
  quoteSqlIdentifier,
  type DataEngineSnapshot,
  type IngestSourceRequest,
  type RegisteredDataSource,
  type TableSchemaInfo,
} from '@/core/engine';
import {
  loadUserPreferences,
  saveUserPreferences,
  type UiTheme,
  type UserPreferences,
} from '@/core/storage';
import type { TableAuditReport } from '@/core/types';

export type ActiveWorkspaceView =
  | 'sources'
  | 'xray'
  | 'workbench'
  | 'joins'
  | 'dq'
  | 'diff'
  | 'temporal'
  | 'modeler'
  | 'dbt'
  | 'settings';

interface AuditAppState {
  activeView: ActiveWorkspaceView;
  engineSnapshot: DataEngineSnapshot;
  tables: TableSchemaInfo[];
  selectedTableName: string | null;
  workbenchSql: string;
  joinAuditSql: string;
  preferences: UserPreferences;
  catalogLoading: boolean;
  bannerError: string | null;
  auditReportsByTable: Record<string, TableAuditReport>;
  auditLoadingTable: string | null;
  commandPaletteOpen: boolean;
  temporalInitialTab: 'temporal' | 'scd2';
  aiDrawerOpen: boolean;
  aiPendingPrompt: string | null;

  setActiveView: (view: ActiveWorkspaceView) => void;
  setSelectedTableName: (tableName: string | null) => void;
  setWorkbenchSql: (sql: string) => void;
  setJoinAuditSql: (sql: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  setAiDrawerOpen: (open: boolean) => void;
  toggleAiDrawer: () => void;
  openAiWithPrompt: (prompt: string) => void;
  clearAiPendingPrompt: () => void;
  setTheme: (theme: UiTheme) => Promise<void>;
  toggleTheme: () => Promise<void>;
  toggleSidebarCollapsed: () => Promise<void>;
  openSqlInJoinAudit: (sql: string) => void;
  openTableInDqContracts: (tableName: string) => void;
  openTableInTemporalScd2: (tableName: string, tab?: 'temporal' | 'scd2') => void;
  openTableInWorkbench: (tableName: string, mode?: 'preview' | 'summarize') => void;
  openInvestigationSql: (sql: string) => void;
  openTableInXRay: (tableName: string) => Promise<void>;
  runAuditForTable: (
    tableName: string,
    options?: { forceFullScan?: boolean }
  ) => Promise<TableAuditReport | null>;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  clearBannerError: () => void;

  bootstrapEngine: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
  registerSource: (request: IngestSourceRequest) => Promise<RegisteredDataSource>;
  removeSource: (alias: string) => Promise<void>;
  resetSession: () => Promise<void>;
  loadQuickDemoTable: () => Promise<void>;
}

const DEFAULT_SQL = `-- DataAudit SQL Workbench (Ctrl+Enter para executar)
-- Importe arquivos locais (.parquet, .csv, .json, .xlsx, .duckdb) na aba Fontes
-- ou execute consultas SQL analíticas diretamente no motor DuckDB.

SELECT version() AS duckdb_version, current_timestamp AS executed_at;`;

let unsubscribeEngine: (() => void) | null = null;

function formatTableRef(tableName: string): string {
  if (tableName.includes('.')) {
    return quoteQualifiedName(tableName.split('.'));
  }
  return quoteSqlIdentifier(tableName);
}

export const useAuditStore = create<AuditAppState>((set, get) => {
  const engine = getDataEngine();

  return {
    activeView: 'sources',
    engineSnapshot: engine.getSnapshot(),
    tables: [],
    selectedTableName: null,
    workbenchSql: DEFAULT_SQL,
    joinAuditSql: `-- Cole uma query SQL com JOINs ou clique em "Cenário Demo" para auditar Fan-out, Chasm Trap e Anti-Patterns SQL.\n\nSELECT version() AS duckdb_version;`,
    preferences: loadUserPreferences(),
    catalogLoading: false,
    bannerError: null,
    auditReportsByTable: {},
    auditLoadingTable: null,
    commandPaletteOpen: false,
    temporalInitialTab: 'temporal',
    aiDrawerOpen: false,
    aiPendingPrompt: null,

    setActiveView: (view) => set({ activeView: view }),
    setSelectedTableName: (tableName) => set({ selectedTableName: tableName }),
    setWorkbenchSql: (sql) => set({ workbenchSql: sql }),
    setJoinAuditSql: (sql) => set({ joinAuditSql: sql }),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    toggleCommandPalette: () =>
      set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen })),
    setAiDrawerOpen: (open) => set({ aiDrawerOpen: open }),
    toggleAiDrawer: () => set((state) => ({ aiDrawerOpen: !state.aiDrawerOpen })),
    openAiWithPrompt: (prompt) => set({ aiDrawerOpen: true, aiPendingPrompt: prompt }),
    clearAiPendingPrompt: () => set({ aiPendingPrompt: null }),
    setTheme: async (theme) => {
      await get().updatePreferences({ theme });
    },
    toggleTheme: async () => {
      const nextTheme: UiTheme = get().preferences.theme === 'dark' ? 'light' : 'dark';
      await get().updatePreferences({ theme: nextTheme });
    },
    toggleSidebarCollapsed: async () => {
      const nextCollapsed = !get().preferences.sidebarCollapsed;
      await get().updatePreferences({ sidebarCollapsed: nextCollapsed });
    },
    openSqlInJoinAudit: (sql) => set({ joinAuditSql: sql, activeView: 'joins' }),
    openTableInDqContracts: (tableName) =>
      set({ selectedTableName: tableName, activeView: 'dq' }),
    openTableInTemporalScd2: (tableName, tab = 'temporal') =>
      set({ selectedTableName: tableName, temporalInitialTab: tab, activeView: 'temporal' }),
    clearBannerError: () => set({ bannerError: null }),

    openTableInWorkbench: (tableName, mode = 'preview') => {
      const safeRef = formatTableRef(tableName);
      const sql =
        mode === 'summarize'
          ? `SUMMARIZE ${safeRef};`
          : `SELECT *\nFROM ${safeRef}\nLIMIT 100;`;
      set({
        selectedTableName: tableName,
        workbenchSql: sql,
        activeView: 'workbench',
      });
    },

    openInvestigationSql: (sql) => {
      set({
        workbenchSql: sql,
        activeView: 'workbench',
      });
    },

    runAuditForTable: async (tableName, options) => {
      const activeEngine = getDataEngine();
      set({ auditLoadingTable: tableName, bannerError: null });
      try {
        const report = await runTableAudit(activeEngine, tableName, options);
        set((state) => ({
          auditLoadingTable: null,
          auditReportsByTable: {
            ...state.auditReportsByTable,
            [tableName]: report,
          },
        }));
        return report;
      } catch (err) {
        set({
          auditLoadingTable: null,
          bannerError:
            err instanceof Error
              ? `Erro no Raio-X de "${tableName}": ${err.message}`
              : 'Falha ao executar Raio-X da tabela.',
        });
        return null;
      }
    },

    openTableInXRay: async (tableName) => {
      set({
        selectedTableName: tableName,
        activeView: 'xray',
      });
      if (!get().auditReportsByTable[tableName]) {
        await get().runAuditForTable(tableName);
      }
    },

    updatePreferences: async (patch) => {
      const next = saveUserPreferences(patch);
      set({ preferences: next });
      const activeEngine = getDataEngine();
      if (
        patch.memoryLimitMb !== undefined ||
        patch.threads !== undefined ||
        patch.queryTimeoutMs !== undefined
      ) {
        try {
          await activeEngine.updateRuntimeLimits({
            memoryLimitMb: next.memoryLimitMb,
            threads: next.threads,
            defaultTimeoutMs: next.queryTimeoutMs,
          });
        } catch (err) {
          set({
            bannerError:
              err instanceof Error ? err.message : 'Falha ao atualizar limites do motor.',
          });
        }
      }
    },

    bootstrapEngine: async () => {
      const activeEngine = getDataEngine();
      if (!unsubscribeEngine) {
        unsubscribeEngine = activeEngine.subscribe((snapshot) => {
          set({ engineSnapshot: snapshot });
        });
      }

      try {
        await activeEngine.initialize();
        const prefs = get().preferences;
        if (activeEngine.capabilities.runtime === 'electron-native') {
          await activeEngine.updateRuntimeLimits({
            memoryLimitMb: prefs.memoryLimitMb,
            threads: prefs.threads,
            defaultTimeoutMs: prefs.queryTimeoutMs,
          });
        }
        await get().refreshCatalog();
      } catch (err) {
        set({
          bannerError:
            err instanceof Error ? err.message : 'Erro ao inicializar o motor DuckDB.',
        });
      }
    },

    refreshCatalog: async () => {
      const activeEngine = getDataEngine();
      set({ catalogLoading: true });
      try {
        const tables = await activeEngine.listTables();
        const currentSelected = get().selectedTableName;
        const stillExists = currentSelected && tables.some((t) => t.tableName === currentSelected);
        set({
          tables,
          selectedTableName: stillExists ? currentSelected : tables[0]?.tableName ?? null,
          catalogLoading: false,
        });
      } catch (err) {
        set({
          catalogLoading: false,
          bannerError: err instanceof Error ? err.message : 'Erro ao listar tabelas.',
        });
      }
    },

    registerSource: async (request) => {
      const activeEngine = getDataEngine();
      set({ bannerError: null });
      const registered = await activeEngine.registerSource(request);
      // Invalida cache de auditoria caso o alias tenha sido sobrescrito
      set((state) => {
        const nextReports = { ...state.auditReportsByTable };
        delete nextReports[registered.alias];
        return { auditReportsByTable: nextReports };
      });
      await get().refreshCatalog();
      return registered;
    },

    removeSource: async (alias) => {
      const activeEngine = getDataEngine();
      await activeEngine.removeSource(alias);
      set((state) => {
        const nextReports = { ...state.auditReportsByTable };
        for (const key of Object.keys(nextReports)) {
          if (key === alias || key.startsWith(`${alias}.`)) {
            delete nextReports[key];
          }
        }
        return { auditReportsByTable: nextReports };
      });
      await get().refreshCatalog();
    },

    resetSession: async () => {
      const activeEngine = getDataEngine();
      await activeEngine.resetSession();
      await get().refreshCatalog();
      set({ selectedTableName: null, bannerError: null, auditReportsByTable: {} });
    },

    loadQuickDemoTable: async () => {
      const activeEngine = getDataEngine();
      set({ bannerError: null });
      await activeEngine.executeQuery(`
        CREATE OR REPLACE TABLE demo_dirty_orders AS
        SELECT * FROM (VALUES
          (1001, '01234567890', 'ana.silva@empresa.com.br', '(11) 98765-4321', ' São Paulo ', 'PAID', 'BR', NULL::VARCHAR, 249.90, TIMESTAMP '2026-01-10 10:15:00', TIMESTAMP '2026-01-12 14:00:00'),
          (1002, '98765432100', 'bruno@cliente.org', '21999887766', 'Sao Paulo', 'PAID', 'BR', NULL::VARCHAR, 180.00, TIMESTAMP '2026-01-11 09:00:00', TIMESTAMP '2026-01-13 11:30:00'),
          (1002, '98765432100', 'bruno@cliente.org', '21999887766', 'SAO PAULO', 'PAID', 'BR', NULL::VARCHAR, 180.00, TIMESTAMP '2026-01-11 09:00:00', TIMESTAMP '2026-01-13 11:30:00'),
          (1003, '11122233344', 'N/A', '-', 'Curitiba', 'CANCELLED', 'BR', NULL::VARCHAR, -45.00, TIMESTAMP '2026-01-14 16:40:00', TIMESTAMP '2026-01-10 08:00:00'),
          (1004, '55566677788', 'maria.souza@mail.com', '(31) 98888-1111', '', 'PENDING', 'BR', NULL::VARCHAR, 98500.00, TIMESTAMP '2026-01-15 12:00:00', NULL::TIMESTAMP),
          (1005, '00444555666', 'carlos@teste.com', '(41) 97777-2222', 'Rio de Janeiro', 'null', 'BR', NULL::VARCHAR, 310.50, TIMESTAMP '2026-01-16 18:20:00', TIMESTAMP '2026-01-18 15:10:00')
        ) AS t(order_id, customer_cpf, customer_email, customer_phone, city, status, country_const, legacy_null_col, amount, created_at, delivered_at);
      `);
      set((state) => {
        const nextReports = { ...state.auditReportsByTable };
        delete nextReports['demo_dirty_orders'];
        return { auditReportsByTable: nextReports };
      });
      await get().refreshCatalog();
      await get().openTableInXRay('demo_dirty_orders');
    },
  };
});
