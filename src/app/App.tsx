import { useEffect } from 'react';
import { AppShell } from '@/app/layout/AppShell';
import { useAuditStore } from '@/app/store/useAuditStore';
import { DqContractsWorkspace } from '@/features/dq-contracts';
import { JoinAuditWorkspace } from '@/features/join-audit';
import { SettingsWorkspace } from '@/features/settings/SettingsWorkspace';
import { SourcesWorkspace } from '@/features/sources/SourcesWorkspace';
import { SqlWorkbenchWorkspace } from '@/features/sql-workbench';
import { TableAuditWorkspace } from '@/features/table-audit';

export function App() {
  const activeView = useAuditStore((s) => s.activeView);
  const bootstrapEngine = useAuditStore((s) => s.bootstrapEngine);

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

  return (
    <AppShell>
      {activeView === 'sources' && <SourcesWorkspace />}
      {activeView === 'xray' && <TableAuditWorkspace />}
      {activeView === 'workbench' && <SqlWorkbenchWorkspace />}
      {activeView === 'joins' && <JoinAuditWorkspace />}
      {activeView === 'dq' && <DqContractsWorkspace />}
      {activeView === 'settings' && <SettingsWorkspace />}
    </AppShell>
  );
}

export default App;
