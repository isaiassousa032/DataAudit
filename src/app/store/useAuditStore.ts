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
  loadWorkbenchTabs,
  recordAuditSnapshotFromReport,
  saveDqContract,
  saveUserPreferences,
  saveWorkbenchTabs,
  type SavedProjectRecord,
  type SavedProjectSourceEntry,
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

export interface WorkbenchTabState {
  id: string;
  title: string;
  sql: string;
  updatedAt: string;
}

const DEFAULT_SQL = `-- DataAudit SQL Workbench (Ctrl+Enter para executar)
-- Importe arquivos locais (.parquet, .csv, .json, .xlsx, .duckdb) na aba Fontes
-- ou execute consultas SQL analíticas diretamente no motor DuckDB.

SELECT version() AS duckdb_version, current_timestamp AS executed_at;`;

function createDefaultTab(index = 1, sql = DEFAULT_SQL, title?: string): WorkbenchTabState {
  return {
    id: `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: title ?? `Query ${index}`,
    sql,
    updatedAt: new Date().toISOString(),
  };
}

const INITIAL_TAB: WorkbenchTabState = {
  id: 'tab_default_1',
  title: 'Query 1',
  sql: DEFAULT_SQL,
  updatedAt: new Date().toISOString(),
};

interface AuditAppState {
  activeView: ActiveWorkspaceView;
  engineSnapshot: DataEngineSnapshot;
  tables: TableSchemaInfo[];
  selectedTableName: string | null;
  workbenchTabs: WorkbenchTabState[];
  activeWorkbenchTabId: string;
  workbenchSql: string;
  joinAuditSql: string;
  preferences: UserPreferences;
  catalogLoading: boolean;
  bannerError: string | null;
  auditReportsByTable: Record<string, TableAuditReport>;
  auditLoadingTable: string | null;
  commandPaletteOpen: boolean;
  projectsModalOpen: boolean;
  activeProjectId: string | null;
  activeProjectName: string | null;
  registeredSourceSpecs: Record<string, SavedProjectSourceEntry>;
  temporalInitialTab: 'temporal' | 'scd2';
  aiDrawerOpen: boolean;
  aiPendingPrompt: string | null;
  aiPendingAutoSend: boolean;

  setActiveView: (view: ActiveWorkspaceView) => void;
  setSelectedTableName: (tableName: string | null) => void;
  setWorkbenchSql: (sql: string) => void;
  addWorkbenchTab: (opts?: { title?: string; sql?: string }) => string;
  closeWorkbenchTab: (tabId: string) => void;
  setActiveWorkbenchTab: (tabId: string) => void;
  renameWorkbenchTab: (tabId: string, title: string) => void;
  setJoinAuditSql: (sql: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  setProjectsModalOpen: (open: boolean) => void;
  setActiveProjectMeta: (id: string | null, name: string | null) => void;
  applySavedProject: (
    project: SavedProjectRecord
  ) => Promise<{ restoredSources: number; skippedSources: string[]; restoredTabs: number }>;
  setAiDrawerOpen: (open: boolean) => void;
  toggleAiDrawer: () => void;
  openAiWithPrompt: (prompt: string, opts?: { autoSend?: boolean }) => void;
  clearAiPendingPrompt: () => void;
  setTheme: (theme: UiTheme) => Promise<void>;
  toggleTheme: () => Promise<void>;
  toggleSidebarCollapsed: () => Promise<void>;
  openSqlInJoinAudit: (sql: string) => void;
  openTableInDqContracts: (tableName: string) => void;
  openTableInTemporalScd2: (tableName: string, tab?: 'temporal' | 'scd2') => void;
  openTableInWorkbench: (tableName: string, mode?: 'preview' | 'summarize') => void;
  openInvestigationSql: (sql: string, tabTitle?: string) => void;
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

let unsubscribeEngine: (() => void) | null = null;
let persistTabsTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistTabs(tabs: WorkbenchTabState[]): void {
  if (persistTabsTimer) clearTimeout(persistTabsTimer);
  persistTabsTimer = setTimeout(() => {
    void saveWorkbenchTabs(tabs).catch(() => {
      // ignora erro de IndexedDB em ambientes sem persistência
    });
  }, 350);
}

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
    workbenchTabs: [INITIAL_TAB],
    activeWorkbenchTabId: INITIAL_TAB.id,
    workbenchSql: INITIAL_TAB.sql,
    joinAuditSql: `-- Cole uma query SQL com JOINs ou clique em "Cenário Demo" para auditar Fan-out, Chasm Trap e Anti-Patterns SQL.\n\nSELECT version() AS duckdb_version;`,
    preferences: loadUserPreferences(),
    catalogLoading: false,
    bannerError: null,
    auditReportsByTable: {},
    auditLoadingTable: null,
    commandPaletteOpen: false,
    projectsModalOpen: false,
    activeProjectId: null,
    activeProjectName: null,
    registeredSourceSpecs: {},
    temporalInitialTab: 'temporal',
    aiDrawerOpen: false,
    aiPendingPrompt: null,
    aiPendingAutoSend: false,

    setActiveView: (view) => set({ activeView: view }),
    setSelectedTableName: (tableName) => set({ selectedTableName: tableName }),

    setWorkbenchSql: (sql) =>
      set((state) => {
        const now = new Date().toISOString();
        const nextTabs = state.workbenchTabs.map((t) =>
          t.id === state.activeWorkbenchTabId ? { ...t, sql, updatedAt: now } : t
        );
        schedulePersistTabs(nextTabs);
        return { workbenchSql: sql, workbenchTabs: nextTabs };
      }),

    addWorkbenchTab: (opts) => {
      const state = get();
      const usedTitles = new Set(state.workbenchTabs.map((t) => t.title.trim().toLowerCase()));
      let nextNum = 1;
      while (usedTitles.has(`query ${nextNum}`)) {
        nextNum += 1;
      }
      const newTab = createDefaultTab(nextNum, opts?.sql ?? '', opts?.title);
      const nextTabs = [...state.workbenchTabs, newTab];
      schedulePersistTabs(nextTabs);
      set({
        workbenchTabs: nextTabs,
        activeWorkbenchTabId: newTab.id,
        workbenchSql: newTab.sql,
      });
      return newTab.id;
    },

    closeWorkbenchTab: (tabId) =>
      set((state) => {
        if (state.workbenchTabs.length <= 1) {
          const resetTab = createDefaultTab(1, DEFAULT_SQL, 'Query 1');
          schedulePersistTabs([resetTab]);
          return {
            workbenchTabs: [resetTab],
            activeWorkbenchTabId: resetTab.id,
            workbenchSql: resetTab.sql,
          };
        }
        const idx = state.workbenchTabs.findIndex((t) => t.id === tabId);
        const nextTabs = state.workbenchTabs.filter((t) => t.id !== tabId);
        let nextActiveId = state.activeWorkbenchTabId;
        if (state.activeWorkbenchTabId === tabId) {
          const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0];
          nextActiveId = fallback.id;
        }
        const activeTab = nextTabs.find((t) => t.id === nextActiveId) ?? nextTabs[0];
        schedulePersistTabs(nextTabs);
        return {
          workbenchTabs: nextTabs,
          activeWorkbenchTabId: activeTab.id,
          workbenchSql: activeTab.sql,
        };
      }),

    setActiveWorkbenchTab: (tabId) =>
      set((state) => {
        const found = state.workbenchTabs.find((t) => t.id === tabId);
        if (!found) return state;
        return {
          activeWorkbenchTabId: found.id,
          workbenchSql: found.sql,
        };
      }),

    renameWorkbenchTab: (tabId, title) =>
      set((state) => {
        const clean = title.trim();
        if (!clean) return state;
        const nextTabs = state.workbenchTabs.map((t) =>
          t.id === tabId ? { ...t, title: clean, updatedAt: new Date().toISOString() } : t
        );
        schedulePersistTabs(nextTabs);
        return { workbenchTabs: nextTabs };
      }),

    setJoinAuditSql: (sql) => set({ joinAuditSql: sql }),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    toggleCommandPalette: () =>
      set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen })),
    setProjectsModalOpen: (open) => set({ projectsModalOpen: open }),
    setActiveProjectMeta: (id, name) => set({ activeProjectId: id, activeProjectName: name }),

    applySavedProject: async (project) => {
      const activeEngine = getDataEngine();
      const restoredTabs: WorkbenchTabState[] =
        project.workbenchTabs.length > 0
          ? project.workbenchTabs.map((t, i) => ({
              id: t.id || `proj_tab_${i + 1}`,
              title: t.title || `Query ${i + 1}`,
              sql: t.sql,
              updatedAt: project.updatedAt,
            }))
          : [createDefaultTab(1)];

      schedulePersistTabs(restoredTabs);
      set({
        workbenchTabs: restoredTabs,
        activeWorkbenchTabId: restoredTabs[0].id,
        workbenchSql: restoredTabs[0].sql,
        activeProjectId: project.id,
        activeProjectName: project.name,
        bannerError: null,
      });

      // Restaura contratos DQ vinculados no Dexie
      for (const contract of project.dqContracts ?? []) {
        try {
          await saveDqContract(contract);
        } catch {
          // segue restaurando demais itens
        }
      }

      // No Desktop, re-registra fontes com caminhos locais salvos
      let restoredSources = 0;
      const skippedSources: string[] = [];
      const isDesktop = activeEngine.capabilities.runtime === 'electron-native';

      for (const src of project.sources ?? []) {
        if (isDesktop && src.filePaths && src.filePaths.length > 0) {
          try {
            await get().registerSource({
              alias: src.alias,
              format: src.format,
              filePaths: src.filePaths,
              csvOptions:
                src.csvDelimiter !== undefined ||
                src.csvHasHeader !== undefined ||
                src.allVarchar !== undefined
                  ? {
                      delimiter: src.csvDelimiter,
                      header: src.csvHasHeader,
                      allVarchar: src.allVarchar,
                    }
                  : undefined,
              xlsxOptions:
                src.sheetName !== undefined || src.allVarchar !== undefined
                  ? {
                      sheetName: src.sheetName,
                      allVarchar: src.allVarchar,
                    }
                  : undefined,
            });
            restoredSources += 1;
          } catch {
            skippedSources.push(src.alias);
          }
        } else {
          skippedSources.push(src.alias);
        }
      }

      if (project.selectedTableName) {
        await get().refreshCatalog();
        const exists = get().tables.some((t) => t.tableName === project.selectedTableName);
        if (exists) {
          set({ selectedTableName: project.selectedTableName });
        }
      }

      return {
        restoredSources,
        skippedSources,
        restoredTabs: restoredTabs.length,
      };
    },

    setAiDrawerOpen: (open) => set({ aiDrawerOpen: open }),
    toggleAiDrawer: () => set((state) => ({ aiDrawerOpen: !state.aiDrawerOpen })),
    openAiWithPrompt: (prompt, opts) =>
      set({
        aiDrawerOpen: true,
        aiPendingPrompt: prompt,
        aiPendingAutoSend: Boolean(opts?.autoSend),
      }),
    clearAiPendingPrompt: () => set({ aiPendingPrompt: null, aiPendingAutoSend: false }),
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
      const tabTitle = mode === 'summarize' ? `SUMMARIZE ${tableName}` : tableName;
      const state = get();
      const active = state.workbenchTabs.find((t) => t.id === state.activeWorkbenchTabId);
      const isUntouchedDefault =
        active && (active.sql.trim() === '' || active.sql.trim() === DEFAULT_SQL.trim());

      if (isUntouchedDefault && active) {
        const nextTabs = state.workbenchTabs.map((t) =>
          t.id === active.id
            ? { ...t, title: tabTitle.slice(0, 24), sql, updatedAt: new Date().toISOString() }
            : t
        );
        schedulePersistTabs(nextTabs);
        set({
          selectedTableName: tableName,
          workbenchTabs: nextTabs,
          workbenchSql: sql,
          activeView: 'workbench',
        });
      } else {
        const newTab = createDefaultTab(state.workbenchTabs.length + 1, sql, tabTitle.slice(0, 24));
        const nextTabs = [...state.workbenchTabs, newTab];
        schedulePersistTabs(nextTabs);
        set({
          selectedTableName: tableName,
          workbenchTabs: nextTabs,
          activeWorkbenchTabId: newTab.id,
          workbenchSql: sql,
          activeView: 'workbench',
        });
      }
    },

    openInvestigationSql: (sql, tabTitle) => {
      const state = get();
      const active = state.workbenchTabs.find((t) => t.id === state.activeWorkbenchTabId);
      const isUntouchedDefault =
        active && (active.sql.trim() === '' || active.sql.trim() === DEFAULT_SQL.trim());

      if (isUntouchedDefault && active) {
        const nextTabs = state.workbenchTabs.map((t) =>
          t.id === active.id
            ? {
                ...t,
                title: tabTitle ?? 'Investigação SQL',
                sql,
                updatedAt: new Date().toISOString(),
              }
            : t
        );
        schedulePersistTabs(nextTabs);
        set({
          workbenchTabs: nextTabs,
          workbenchSql: sql,
          activeView: 'workbench',
        });
      } else {
        const newTab = createDefaultTab(
          state.workbenchTabs.length + 1,
          sql,
          tabTitle ?? `Investigação ${state.workbenchTabs.length + 1}`
        );
        const nextTabs = [...state.workbenchTabs, newTab];
        schedulePersistTabs(nextTabs);
        set({
          workbenchTabs: nextTabs,
          activeWorkbenchTabId: newTab.id,
          workbenchSql: sql,
          activeView: 'workbench',
        });
      }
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
        // Grava snapshot histórico de Health Score (assíncrono, não bloqueante)
        void recordAuditSnapshotFromReport(report).catch(() => {});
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

      // Reidrata abas salvas do SQL Workbench do IndexedDB
      try {
        const savedTabs = await loadWorkbenchTabs();
        if (savedTabs.length > 0) {
          const restored: WorkbenchTabState[] = savedTabs.map((t) => ({
            id: t.id,
            title: t.title,
            sql: t.sql,
            updatedAt: t.updatedAt,
          }));
          set({
            workbenchTabs: restored,
            activeWorkbenchTabId: restored[0].id,
            workbenchSql: restored[0].sql,
          });
        }
      } catch {
        // segue com aba default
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
      const spec: SavedProjectSourceEntry = {
        alias: registered.alias,
        format: request.format,
        filePaths: request.filePaths,
        originalFileNames: request.fileName ? [request.fileName] : undefined,
        csvDelimiter: request.csvOptions?.delimiter,
        csvHasHeader: request.csvOptions?.header,
        allVarchar: request.csvOptions?.allVarchar ?? request.xlsxOptions?.allVarchar,
        sheetName: request.xlsxOptions?.sheetName,
      };
      // Invalida cache de auditoria caso o alias tenha sido sobrescrito
      set((state) => {
        const nextReports = { ...state.auditReportsByTable };
        delete nextReports[registered.alias];
        return {
          auditReportsByTable: nextReports,
          registeredSourceSpecs: {
            ...state.registeredSourceSpecs,
            [registered.alias]: spec,
          },
        };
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
        const nextSpecs = { ...state.registeredSourceSpecs };
        delete nextSpecs[alias];
        return { auditReportsByTable: nextReports, registeredSourceSpecs: nextSpecs };
      });
      await get().refreshCatalog();
    },

    resetSession: async () => {
      const activeEngine = getDataEngine();
      await activeEngine.resetSession();
      await get().refreshCatalog();
      set({
        selectedTableName: null,
        bannerError: null,
        auditReportsByTable: {},
        registeredSourceSpecs: {},
        activeProjectId: null,
        activeProjectName: null,
      });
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
