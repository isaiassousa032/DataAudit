import { useEffect } from 'react';
import { AppShell } from '@/app/layout/AppShell';
import { WORKSPACE_NAV_ITEMS } from '@/app/layout/navigation';
import { useAuditStore } from '@/app/store/useAuditStore';
import { DiffReconciliationWorkspace } from '@/features/diff-reconciliation';
import { DbtProjectWorkspace } from '@/features/dbt-project';
import { DqContractsWorkspace } from '@/features/dq-contracts';
import { JoinAuditWorkspace } from '@/features/join-audit';
import { SchemaModelerWorkspace } from '@/features/schema-modeler';
import { SettingsWorkspace } from '@/features/settings/SettingsWorkspace';
import { SourcesWorkspace } from '@/features/sources/SourcesWorkspace';
import { SqlWorkbenchWorkspace } from '@/features/sql-workbench';
import { TableAuditWorkspace } from '@/features/table-audit';
import { TemporalScd2Workspace } from '@/features/temporal-scd2';

export function App() {
  const activeView = useAuditStore((s) => s.activeView);
  const theme = useAuditStore((s) => s.preferences.theme);
  const bootstrapEngine = useAuditStore((s) => s.bootstrapEngine);
  const setActiveView = useAuditStore((s) => s.setActiveView);
  const toggleCommandPalette = useAuditStore((s) => s.toggleCommandPalette);
  const toggleSidebarCollapsed = useAuditStore((s) => s.toggleSidebarCollapsed);
  const toggleTheme = useAuditStore((s) => s.toggleTheme);
  const toggleAiDrawer = useAuditStore((s) => s.toggleAiDrawer);

  // Sincroniza tema Dark/Light no <html> e meta theme-color
  useEffect(() => {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', resolved === 'light' ? '#F5F7FB' : '#0A0C10');
    }
  }, [theme]);

  useEffect(() => {
    void bootstrapEngine();

    // Evita que o Electron/Chromium navegue para o arquivo caso o usuário solte fora da dropzone
    const preventWindowDrop = (e: globalThis.DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener('dragover', preventWindowDrop);
    window.addEventListener('drop', preventWindowDrop);
    return () => {
      window.removeEventListener('dragover', preventWindowDrop);
      window.removeEventListener('drop', preventWindowDrop);
    };
  }, [bootstrapEngine]);

  // Atalhos globais de estúdio (Ctrl+K, Ctrl+B, Ctrl+,, Ctrl+Shift+L, Ctrl+Shift+A, Alt+1..9)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && !e.altKey && !e.shiftKey && key === 'k') {
        e.preventDefault();
        e.stopPropagation();
        toggleCommandPalette();
        return;
      }

      if (mod && !e.altKey && !e.shiftKey && key === 'b') {
        e.preventDefault();
        e.stopPropagation();
        void toggleSidebarCollapsed();
        return;
      }

      if (mod && e.shiftKey && !e.altKey && key === 'l') {
        e.preventDefault();
        e.stopPropagation();
        void toggleTheme();
        return;
      }

      if (mod && !e.altKey && !e.shiftKey && key === ',') {
        e.preventDefault();
        e.stopPropagation();
        setActiveView('settings');
        return;
      }

      if (mod && e.shiftKey && !e.altKey && key === 'a') {
        e.preventDefault();
        e.stopPropagation();
        toggleAiDrawer();
        return;
      }

      // Alt+1..9 (ignora AltGr em teclados ABNT2 onde ctrlKey=true && altKey=true)
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const navMatch = WORKSPACE_NAV_ITEMS.find(
          (item) => item.altDigit && item.altDigit === e.key
        );
        if (navMatch) {
          e.preventDefault();
          setActiveView(navMatch.id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [setActiveView, toggleAiDrawer, toggleCommandPalette, toggleSidebarCollapsed, toggleTheme]);

  return (
    <AppShell>
      {activeView === 'sources' && <SourcesWorkspace />}
      {activeView === 'xray' && <TableAuditWorkspace />}
      {activeView === 'workbench' && <SqlWorkbenchWorkspace />}
      {activeView === 'joins' && <JoinAuditWorkspace />}
      {activeView === 'dq' && <DqContractsWorkspace />}
      {activeView === 'diff' && <DiffReconciliationWorkspace />}
      {activeView === 'temporal' && <TemporalScd2Workspace />}
      {activeView === 'modeler' && <SchemaModelerWorkspace />}
      {activeView === 'dbt' && <DbtProjectWorkspace />}
      {activeView === 'settings' && <SettingsWorkspace />}
    </AppShell>
  );
}

export default App;
