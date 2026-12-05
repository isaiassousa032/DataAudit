import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderKanban,
  FolderOpen,
  Loader2,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import { getDesktopBridge } from '@/core/engine';
import { saveExportedTextFile } from '@/core/exporters';
import {
  deleteSavedProject,
  listAllDqContracts,
  listSavedProjects,
  saveProjectWorkspace,
  type SavedProjectRecord,
} from '@/core/storage';
import { Badge, Button } from '@/shared/ui';

export function ProjectManagerModal() {
  const {
    projectsModalOpen,
    setProjectsModalOpen,
    activeProjectId,
    activeProjectName,
    setActiveProjectMeta,
    applySavedProject,
    workbenchTabs,
    registeredSourceSpecs,
    selectedTableName,
    tables,
  } = useAuditStore();

  const [projects, setProjects] = useState<SavedProjectRecord[]>([]);
  const [nameDraft, setNameDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshProjects = async () => {
    const list = await listSavedProjects();
    setProjects(list);
  };

  useEffect(() => {
    if (!projectsModalOpen) return;
    setFeedback(null);
    setNameDraft(activeProjectName ?? '');
    void refreshProjects();
  }, [projectsModalOpen, activeProjectName]);

  if (!projectsModalOpen) return null;

  const handleSaveCurrent = async () => {
    const cleanName = nameDraft.trim();
    if (!cleanName) {
      setFeedback({ tone: 'error', text: 'Informe um nome para salvar o projeto.' });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const allContracts = await listAllDqContracts();
      const sessionTableNames = new Set(tables.map((t) => t.tableName));
      const relevantContracts =
        sessionTableNames.size > 0
          ? allContracts.filter((c) => sessionTableNames.has(c.targetTable))
          : allContracts;

      const bridge = getDesktopBridge();
      const connectorProfiles = bridge?.listConnectorProfiles
        ? await bridge.listConnectorProfiles().catch(() => [])
        : [];

      const now = new Date().toISOString();
      const existingByName = projects.find(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      const id =
        existingByName?.id ??
        (activeProjectName?.toLowerCase() === cleanName.toLowerCase() && activeProjectId
          ? activeProjectId
          : `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);

      const record: SavedProjectRecord = {
        id,
        name: cleanName,
        description: descDraft.trim() || existingByName?.description || undefined,
        sources: Object.values(registeredSourceSpecs),
        workbenchTabs: workbenchTabs.map((t) => ({
          id: t.id,
          title: t.title,
          sql: t.sql,
        })),
        dqContracts: relevantContracts,
        connectorProfileIds: connectorProfiles.map((p) => p.id),
        selectedTableName,
        createdAt: existingByName?.createdAt ?? now,
        updatedAt: now,
      };

      await saveProjectWorkspace(record);
      setActiveProjectMeta(record.id, record.name);
      setDescDraft('');
      await refreshProjects();
      setFeedback({
        tone: 'ok',
        text: `Projeto "${record.name}" salvo (${record.sources.length} fontes, ${record.workbenchTabs.length} abas SQL, ${record.dqContracts.length} contratos DQ).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar projeto.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleOpenProject = async (proj: SavedProjectRecord) => {
    setOpeningId(proj.id);
    setFeedback(null);
    try {
      const res = await applySavedProject(proj);
      if (res.skippedSources.length > 0) {
        setFeedback({
          tone: 'warn',
          text: `Projeto "${proj.name}" aberto (${res.restoredTabs} abas SQL, ${res.restoredSources} fontes re-anexadas). Fontes que precisam ser reimportadas manualmente: ${res.skippedSources.join(', ')}.`,
        });
      } else {
        setFeedback({
          tone: 'ok',
          text: `Projeto "${proj.name}" restaurado (${res.restoredSources} fontes e ${res.restoredTabs} abas SQL).`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Erro ao abrir projeto.',
      });
    } finally {
      setOpeningId(null);
    }
  };

  const handleExportProjectFile = async (proj: SavedProjectRecord) => {
    const safeName = proj.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    await saveExportedTextFile({
      defaultFileName: `${safeName}.dataaudit.json`,
      content: JSON.stringify(proj, null, 2),
      mimeType: 'application/json',
      filters: [{ name: 'Projeto DataAudit (.json)', extensions: ['json'] }],
    });
  };

  const handleImportProjectFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<SavedProjectRecord>;
      if (!parsed.name || !Array.isArray(parsed.workbenchTabs)) {
        throw new Error('Arquivo .dataaudit.json inválido.');
      }
      const now = new Date().toISOString();
      const imported: SavedProjectRecord = {
        id: parsed.id || `proj_${Date.now()}`,
        name: parsed.name,
        description: parsed.description,
        sources: Array.isArray(parsed.sources) ? parsed.sources : [],
        workbenchTabs: parsed.workbenchTabs,
        dqContracts: Array.isArray(parsed.dqContracts) ? parsed.dqContracts : [],
        connectorProfileIds: Array.isArray(parsed.connectorProfileIds)
          ? parsed.connectorProfileIds
          : [],
        selectedTableName: parsed.selectedTableName ?? null,
        createdAt: parsed.createdAt ?? now,
        updatedAt: now,
      };
      await saveProjectWorkspace(imported);
      await refreshProjects();
      setFeedback({
        tone: 'ok',
        text: `Projeto "${imported.name}" importado! Clique em Abrir para restaurar na sessão.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Não foi possível importar o arquivo.',
      });
    }
  };

  const handleDelete = async (proj: SavedProjectRecord) => {
    await deleteSavedProject(proj.id);
    if (activeProjectId === proj.id) {
      setActiveProjectMeta(null, null);
    }
    await refreshProjects();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setProjectsModalOpen(false)}
    >
      <div
        className="w-full max-w-2xl max-h-[84vh] rounded-xl border border-border-strong bg-surface shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-ink-secondary" />
            <h2 className="text-sm font-semibold text-ink-primary">
              Projetos &amp; Workspaces Salvos
            </h2>
            {activeProjectName && <Badge tone="green">Ativo: {activeProjectName}</Badge>}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportProjectFile(file);
                e.target.value = '';
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              icon={<Upload className="w-3.5 h-3.5" />}
              onClick={() => fileInputRef.current?.click()}
            >
              Importar .json
            </Button>
            <button
              type="button"
              onClick={() => setProjectsModalOpen(false)}
              className="p-1.5 rounded-md hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
              aria-label="Fechar modal de projetos"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {feedback && (
            <div
              className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                feedback.tone === 'ok'
                  ? 'border-border-subtle bg-canvas text-ok'
                  : feedback.tone === 'warn'
                    ? 'border-border-subtle bg-canvas text-warn'
                    : 'border-border-subtle bg-canvas text-danger'
              }`}
            >
              {feedback.tone === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Salvar sessão atual */}
          <div className="rounded-xl border border-border-subtle bg-canvas p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink-primary">
                Salvar Workspace Atual
              </span>
              <span className="text-[11px] font-mono text-ink-muted">
                {Object.keys(registeredSourceSpecs).length} fontes · {workbenchTabs.length} abas SQL
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="Nome do projeto (ex.: Auditoria Vendas Q1)"
                className="h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none text-xs text-ink-primary placeholder:text-ink-muted"
              />
              <input
                type="text"
                value={descDraft}
                onChange={(e) => setDescDraft(e.target.value)}
                placeholder="Descrição opcional..."
                className="h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none text-xs text-ink-primary placeholder:text-ink-muted"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-ink-muted">
                Agrupa fontes, abas SQL, contratos DQ e referências a conexões (0 senhas/API keys).
              </span>
              <Button
                size="sm"
                variant="primary"
                icon={
                  saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )
                }
                disabled={saving || !nameDraft.trim()}
                onClick={() => void handleSaveCurrent()}
              >
                Salvar Projeto
              </Button>
            </div>
          </div>

          {/* Lista de Projetos Salvos */}
          <div className="space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
              Meus Projetos ({projects.length})
            </div>

            {projects.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-border-strong text-center text-xs text-ink-muted">
                Nenhum projeto salvo ainda. Dê um nome acima e salve sua sessão atual para reabrir
                fontes, abas SQL e contratos DQ em 1 clique.
              </div>
            ) : (
              projects.map((proj) => {
                const isActive = activeProjectId === proj.id;
                const isOpening = openingId === proj.id;
                return (
                  <div
                    key={proj.id}
                    className={`p-3 rounded-xl border bg-canvas flex flex-wrap items-center justify-between gap-3 ${
                      isActive ? 'border-border-strong' : 'border-border-subtle'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-ink-primary truncate">
                          {proj.name}
                        </span>
                        {isActive && <Badge tone="green">Ativo</Badge>}
                        <Badge tone="neutral">{proj.sources.length} fontes</Badge>
                        <Badge tone="neutral">{proj.workbenchTabs.length} abas SQL</Badge>
                        {proj.dqContracts.length > 0 && (
                          <Badge tone="neutral">{proj.dqContracts.length} DQ</Badge>
                        )}
                        {proj.connectorProfileIds.length > 0 && (
                          <Badge tone="neutral">{proj.connectorProfileIds.length} conexões</Badge>
                        )}
                      </div>
                      {proj.description && (
                        <p className="text-[11px] text-ink-secondary">{proj.description}</p>
                      )}
                      <div className="text-[10px] font-mono text-ink-muted">
                        Atualizado em {new Date(proj.updatedAt).toLocaleString('pt-BR')}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="primary"
                        icon={
                          isOpening ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FolderOpen className="w-3.5 h-3.5" />
                          )
                        }
                        disabled={Boolean(openingId)}
                        onClick={() => void handleOpenProject(proj)}
                      >
                        Abrir
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Download className="w-3.5 h-3.5" />}
                        onClick={() => void handleExportProjectFile(proj)}
                        title="Exportar arquivo .dataaudit.json"
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 className="w-3.5 h-3.5 text-danger" />}
                        onClick={() => void handleDelete(proj)}
                        title="Excluir projeto"
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
