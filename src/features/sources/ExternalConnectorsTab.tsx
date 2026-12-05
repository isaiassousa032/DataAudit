import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cloud,
  Database,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Table2,
  Trash2,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  buildDuckdbHttpsViewStatements,
  getConnectorTier,
} from '@/core/connectors';
import {
  getDataEngine,
  getDesktopBridge,
  sanitizeTableAlias,
} from '@/core/engine';
import type {
  ConnectorTestResult,
  ExternalConnectorKind,
  ExternalConnectorProfile,
  ExternalConnectorSecrets,
  RemoteTableItem,
} from '@/core/types';
import { Badge, Button, Select } from '@/shared/ui';

interface ConnectorMeta {
  kind: ExternalConnectorKind;
  label: string;
  shortTag: string;
  group: 'duckdb' | 'warehouse';
  desktopOnly: boolean;
  defaultPort?: number;
  hint: string;
}

const CONNECTOR_CATALOG: ConnectorMeta[] = [
  {
    kind: 'sqlite',
    label: 'SQLite',
    shortTag: 'SQLITE',
    group: 'duckdb',
    desktopOnly: true,
    hint: 'Anexa arquivo .sqlite/.db local via extensão DuckDB sqlite em modo READ_ONLY.',
  },
  {
    kind: 'postgres',
    label: 'PostgreSQL',
    shortTag: 'PG',
    group: 'duckdb',
    desktopOnly: true,
    defaultPort: 5432,
    hint: 'Anexa catálogo PostgreSQL via DuckDB postgres (ATTACH READ_ONLY) com pushdown.',
  },
  {
    kind: 'mysql',
    label: 'MySQL / MariaDB',
    shortTag: 'MYSQL',
    group: 'duckdb',
    desktopOnly: true,
    defaultPort: 3306,
    hint: 'Anexa banco MySQL/MariaDB via DuckDB mysql (ATTACH READ_ONLY).',
  },
  {
    kind: 's3',
    label: 'S3 / R2 / MinIO',
    shortTag: 'S3',
    group: 'duckdb',
    desktopOnly: true,
    hint: 'Lê s3://bucket/*.parquet, CSV ou JSON via DuckDB httpfs + CREATE SECRET.',
  },
  {
    kind: 'gcs',
    label: 'Google Cloud Storage',
    shortTag: 'GCS',
    group: 'duckdb',
    desktopOnly: true,
    hint: 'Lê gs://bucket/*.parquet via HMAC key no DuckDB httpfs.',
  },
  {
    kind: 'https_url',
    label: 'URL HTTPS',
    shortTag: 'HTTPS',
    group: 'duckdb',
    desktopOnly: false,
    hint: 'Monta VIEW sobre arquivo .parquet/.csv/.json via HTTPS (funciona no Desktop e Web).',
  },
  {
    kind: 'mssql',
    label: 'SQL Server',
    shortTag: 'MSSQL',
    group: 'warehouse',
    desktopOnly: true,
    defaultPort: 1433,
    hint: 'Driver TDS pure-JS (ReadOnlyIntent) importando snapshot controlado para o DuckDB.',
  },
  {
    kind: 'bigquery',
    label: 'BigQuery',
    shortTag: 'BQ',
    group: 'warehouse',
    desktopOnly: true,
    hint: 'BigQuery REST API v2 (Service Account JSON ou Bearer) com limite maximumBytesBilled.',
  },
  {
    kind: 'snowflake',
    label: 'Snowflake',
    shortTag: 'SF',
    group: 'warehouse',
    desktopOnly: true,
    hint: 'Snowflake SQL REST API v2 (PAT / Bearer Token) com importação controlada READ-ONLY.',
  },
];

function createEmptyDraft(kind: ExternalConnectorKind): Omit<
  ExternalConnectorProfile,
  'hasSecret' | 'createdAt' | 'updatedAt'
> {
  const meta = CONNECTOR_CATALOG.find((c) => c.kind === kind)!;
  return {
    id: '',
    name: `Novo ${meta.label}`,
    kind,
    port: meta.defaultPort,
    sslMode: kind === 'postgres' || kind === 'mssql' ? 'prefer' : undefined,
    trustServerCertificate: kind === 'mssql' ? true : undefined,
    useSsl: kind === 's3' ? true : undefined,
    urlStyle: kind === 's3' ? 'path' : undefined,
    fileFormat: kind === 's3' || kind === 'gcs' || kind === 'https_url' ? 'parquet' : undefined,
    maximumBytesBilledMb: kind === 'bigquery' ? 1024 : undefined,
  };
}

export function ExternalConnectorsTab() {
  const { refreshCatalog, openTableInXRay } = useAuditStore();
  const bridge = getDesktopBridge();
  const isDesktop = bridge !== null;

  const [profiles, setProfiles] = useState<ExternalConnectorProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<
    Omit<ExternalConnectorProfile, 'hasSecret' | 'createdAt' | 'updatedAt'>
  >(() => createEmptyDraft(isDesktop ? 'postgres' : 'https_url'));
  const [secrets, setSecrets] = useState<ExternalConnectorSecrets>({});
  const [selectedHasSecret, setSelectedHasSecret] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [importing, setImporting] = useState(false);

  const [testResult, setTestResult] = useState<ConnectorTestResult | null>(null);
  const [remoteTables, setRemoteTables] = useState<RemoteTableItem[]>([]);
  const [tableFilter, setTableFilter] = useState('');
  const [selectedRemoteTable, setSelectedRemoteTable] = useState<RemoteTableItem | null>(null);
  const [importAlias, setImportAlias] = useState('');
  const [importLimit, setImportLimit] = useState(10000);
  const [importWhere, setImportWhere] = useState('');
  const [customSql, setCustomSql] = useState('');

  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'danger'; text: string; importedTable?: string } | null>(
    null
  );

  const loadProfiles = useCallback(async () => {
    if (!bridge?.listConnectorProfiles) return;
    try {
      const list = await bridge.listConnectorProfiles();
      setProfiles(list);
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Falha ao carregar perfis salvos.',
      });
    }
  }, [bridge]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const activeMeta = useMemo(
    () => CONNECTOR_CATALOG.find((c) => c.kind === form.kind) ?? CONNECTOR_CATALOG[0],
    [form.kind]
  );

  const tier = getConnectorTier(form.kind);

  const startNewProfile = (kind: ExternalConnectorKind) => {
    setSelectedId(null);
    setSelectedHasSecret(false);
    setForm(createEmptyDraft(kind));
    setSecrets({});
    setTestResult(null);
    setRemoteTables([]);
    setSelectedRemoteTable(null);
    setImportAlias(sanitizeTableAlias(kind));
    setFeedback(null);
  };

  const selectProfile = (prof: ExternalConnectorProfile) => {
    setSelectedId(prof.id);
    setSelectedHasSecret(prof.hasSecret);
    const { hasSecret: _hs, createdAt: _c, updatedAt: _u, ...rest } = prof;
    setForm(rest);
    setSecrets({});
    setTestResult(null);
    setRemoteTables([]);
    setSelectedRemoteTable(null);
    setImportAlias(sanitizeTableAlias(prof.name));
    setFeedback(null);
  };

  const handlePickSqliteFile = async () => {
    if (!bridge?.pickFiles) return;
    const picked = await bridge.pickFiles({
      title: 'Selecionar banco SQLite (.sqlite / .db)',
      multiSelections: false,
      filters: [{ name: 'SQLite Database', extensions: ['sqlite', 'sqlite3', 'db'] }],
    });
    if (picked.length > 0) {
      const base = picked[0].split(/[\\/]/).pop() ?? 'sqlite_db';
      setForm((prev) => ({
        ...prev,
        filePath: picked[0],
        name: prev.name.startsWith('Novo ') ? sanitizeTableAlias(base) : prev.name,
      }));
      setImportAlias(sanitizeTableAlias(base));
    }
  };

  const handleSave = async (): Promise<ExternalConnectorProfile | null> => {
    if (!bridge?.saveConnectorProfile) {
      setFeedback({
        tone: 'danger',
        text: 'Perfis criptografados estão disponíveis no aplicativo Desktop (Electron). Na Web, use HTTPS direto abaixo.',
      });
      return null;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await bridge.saveConnectorProfile({
        profile: form,
        secrets,
      });
      setSelectedId(saved.id);
      setSelectedHasSecret(saved.hasSecret);
      setForm((prev) => ({ ...prev, id: saved.id }));
      setSecrets({});
      await loadProfiles();
      setFeedback({
        tone: 'ok',
        text: `Perfil "${saved.name}" salvo com segurança no cofre criptografado.`,
      });
      return saved;
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Erro ao salvar perfil.',
      });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!bridge?.deleteConnectorProfile) return;
    await bridge.deleteConnectorProfile(id);
    if (selectedId === id) {
      startNewProfile('postgres');
    }
    await loadProfiles();
  };

  const ensureSavedId = async (): Promise<string | null> => {
    const saved = await handleSave();
    return saved?.id ?? selectedId;
  };

  const handleTest = async () => {
    if (!bridge?.testConnectorConnection) return;
    setTesting(true);
    setTestResult(null);
    try {
      const id = await ensureSavedId();
      if (!id) return;
      const res = await bridge.testConnectorConnection(id);
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleBrowseTables = async () => {
    if (!bridge?.listRemoteTables) return;
    setBrowsing(true);
    setFeedback(null);
    try {
      const id = await ensureSavedId();
      if (!id) return;
      const list = await bridge.listRemoteTables(id);
      setRemoteTables(list);
      setFeedback({
        tone: 'ok',
        text: `${list.length} tabela(s)/view(s) remota(s) listada(s) em modo READ-ONLY.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Falha ao listar tabelas remotas.',
      });
    } finally {
      setBrowsing(false);
    }
  };

  const handleImportOrAttach = async () => {
    setImporting(true);
    setFeedback(null);
    try {
      // Caminho Web Fallback para URL HTTPS direta (DuckDB-Wasm)
      if (!isDesktop && form.kind === 'https_url') {
        const alias = sanitizeTableAlias(importAlias || form.name || 'remote_https');
        const stmts = buildDuckdbHttpsViewStatements(
          alias,
          form.url ?? '',
          form.fileFormat,
          false
        );
        const engine = getDataEngine();
        for (const stmt of stmts) {
          await engine.executeQuery(stmt);
        }
        await refreshCatalog();
        setFeedback({
          tone: 'ok',
          text: `VIEW "${alias}" montada a partir de HTTPS na sessão DuckDB-Wasm.`,
          importedTable: alias,
        });
        return;
      }

      if (!bridge?.importRemoteTable) {
        throw new Error('Este conector requer o aplicativo Desktop (Electron).');
      }

      const id = await ensureSavedId();
      if (!id) return;

      const alias = sanitizeTableAlias(
        importAlias || selectedRemoteTable?.tableName || form.name || form.kind
      );

      const res = await bridge.importRemoteTable({
        profileId: id,
        alias,
        schemaName: selectedRemoteTable?.schemaName ?? form.schema ?? form.dataset,
        tableName: selectedRemoteTable?.tableName,
        objectUri:
          form.kind === 'https_url'
            ? form.url
            : form.bucket && form.objectPath
              ? `${form.kind === 'gcs' ? 'gs' : 's3'}://${form.bucket.replace(/\/+$/, '')}/${form.objectPath.replace(/^\/+/, '')}`
              : undefined,
        fileFormat: form.fileFormat,
        customSelectSql: customSql.trim() || undefined,
        limitRows: importLimit,
        whereClause: importWhere.trim() || undefined,
      });

      await refreshCatalog();
      const firstImported =
        res.mode === 'attached_catalog' ? res.attachedTables?.[0] : res.alias;
      setFeedback({
        tone: 'ok',
        text: res.message,
        importedTable: firstImported,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Erro ao conectar/importar fonte externa.',
      });
    } finally {
      setImporting(false);
    }
  };

  const filteredRemoteTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return remoteTables;
    return remoteTables.filter(
      (t) =>
        t.tableName.toLowerCase().includes(q) || t.schemaName.toLowerCase().includes(q)
    );
  }, [remoteTables, tableFilter]);

  const inputClass =
    'w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none text-xs font-mono text-ink-primary placeholder:text-ink-muted';

  return (
    <div className="space-y-4">
      {/* Faixa de Segurança READ-ONLY */}
      <div className="rounded-xl border border-border-subtle bg-surface px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-ink-secondary">
          <ShieldCheck className="w-4 h-4 text-ok shrink-0" />
          <span>
            <strong className="text-ink-primary">Proteção estrita READ-ONLY:</strong> comandos de
            escrita são bloqueados preventivamente e credenciais ficam criptografadas no cofre do
            sistema (<code className="font-mono text-ink-primary">safeStorage / DPAPI</code>).
          </span>
        </div>
        <Badge tone={isDesktop ? 'green' : 'amber'}>
          {isDesktop ? 'Desktop · 9 Conectores' : 'Web Fallback · Somente HTTPS'}
        </Badge>
      </div>

      {/* Catálogo rápido de tipos */}
      <div className="rounded-xl border border-border-subtle bg-surface p-3.5 space-y-2.5 studio-card">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
            Novo Conector Externo
          </span>
          <span className="text-[11px] text-ink-muted">
            Selecione o motor de origem para configurar
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {CONNECTOR_CATALOG.map((item) => {
            const active = form.kind === item.kind && !selectedId;
            const disabledOnWeb = !isDesktop && item.desktopOnly;
            return (
              <button
                key={item.kind}
                type="button"
                onClick={() => startNewProfile(item.kind)}
                className={`h-8 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'bg-btn-primary text-btn-primary-ink border-transparent font-semibold'
                    : 'bg-elevated/70 hover:bg-elevated text-ink-primary border-border-subtle'
                } ${disabledOnWeb ? 'opacity-65' : ''}`}
              >
                {item.group === 'warehouse' ? (
                  <Cloud className="w-3.5 h-3.5 shrink-0" />
                ) : item.kind === 'https_url' ? (
                  <Globe className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Database className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{item.label}</span>
                {disabledOnWeb && (
                  <span className="text-[9px] font-mono opacity-75">Desktop</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Split Principal: Perfis Salvos (Esquerda) + Formulário & Tabelas (Direita) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Coluna Esquerda: Perfis Salvos */}
        <div className="lg:col-span-4 rounded-xl border border-border-subtle bg-surface p-3.5 space-y-3 studio-card">
          <div className="flex items-center justify-between border-b border-border-subtle pb-2">
            <div className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-ink-secondary" />
              Perfis Salvos ({profiles.length})
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              icon={<Plus className="w-3 h-3" />}
              onClick={() => startNewProfile(form.kind)}
            >
              Novo
            </Button>
          </div>

          {!isDesktop ? (
            <div className="p-3 rounded-lg bg-canvas border border-border-subtle text-[11px] text-ink-muted leading-relaxed">
              O cofre criptografado de perfis e conexões TCP (SQLite, PostgreSQL, MySQL, S3/GCS,
              SQL Server, BigQuery, Snowflake) está disponível no aplicativo{' '}
              <strong className="text-ink-primary">Desktop Windows</strong>. No Web Fallback, você
              pode montar URLs HTTPS públicas diretamente ao lado.
            </div>
          ) : profiles.length === 0 ? (
            <div className="p-4 rounded-lg bg-canvas border border-dashed border-border-strong text-center text-[11px] text-ink-muted">
              Nenhum perfil salvo ainda. Preencha os dados ao lado e clique em{' '}
              <strong className="text-ink-secondary">Salvar Perfil</strong>.
            </div>
          ) : (
            <div className="space-y-1.5">
              {profiles.map((prof) => {
                const meta = CONNECTOR_CATALOG.find((c) => c.kind === prof.kind);
                const selected = selectedId === prof.id;
                return (
                  <div
                    key={prof.id}
                    className={`rounded-lg border p-2.5 flex items-center justify-between gap-2 transition-colors ${
                      selected
                        ? 'bg-elevated border-border-strong'
                        : 'bg-canvas border-border-subtle hover:border-border-strong'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectProfile(prof)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <Badge tone="neutral" className="text-[9px] py-0 px-1.5">
                          {meta?.shortTag ?? prof.kind.toUpperCase()}
                        </Badge>
                        <span className="text-xs font-medium text-ink-primary truncate">
                          {prof.name}
                        </span>
                        {prof.hasSecret && (
                          <span title="Credencial criptografada no cofre">
                            <Lock className="w-3 h-3 text-ok shrink-0" />
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-ink-muted truncate mt-1">
                        {prof.host || prof.filePath || prof.projectId || prof.account || prof.bucket || prof.url || '—'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(prof.id)}
                      className="p-1 rounded hover:bg-surface text-ink-muted hover:text-danger cursor-pointer"
                      title="Excluir perfil"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Coluna Direita: Configuração, Teste e Importação */}
        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
              <div>
                <div className="text-sm font-semibold text-ink-primary flex items-center gap-2">
                  <Server className="w-4 h-4 text-ink-secondary" />
                  {activeMeta.label}
                  <Badge tone="neutral" className="text-[10px] py-0">
                    {tier === 'duckdb_attach'
                      ? 'DuckDB ATTACH READ_ONLY'
                      : tier === 'duckdb_httpfs'
                        ? 'DuckDB httpfs VIEW'
                        : 'Snapshot READ-ONLY'}
                  </Badge>
                </div>
                <p className="text-[11px] text-ink-muted mt-0.5">{activeMeta.hint}</p>
              </div>
            </div>

            {/* Campos comuns + específicos por tipo */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-ink-secondary block">Nome do perfil</span>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className={inputClass}
                  placeholder="Ex.: prod_analytics_ro"
                />
              </label>

              <label className="space-y-1">
                <span className="text-ink-secondary block">Alias SQL na sessão DuckDB</span>
                <input
                  type="text"
                  value={importAlias}
                  onChange={(e) => setImportAlias(e.target.value)}
                  className={inputClass}
                  placeholder="Ex.: pg_prod"
                />
              </label>

              {/* SQLITE */}
              {form.kind === 'sqlite' && (
                <label className="space-y-1 md:col-span-2">
                  <span className="text-ink-secondary block">Caminho do arquivo SQLite (.sqlite / .db)</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={form.filePath ?? ''}
                      onChange={(e) => setForm({ ...form, filePath: e.target.value })}
                      className={inputClass}
                      placeholder="C:\dados\app.sqlite"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<FolderOpen className="w-3.5 h-3.5" />}
                      disabled={!isDesktop}
                      onClick={() => void handlePickSqliteFile()}
                    >
                      Procurar
                    </Button>
                  </div>
                </label>
              )}

              {/* POSTGRES / MYSQL / MSSQL */}
              {(form.kind === 'postgres' || form.kind === 'mysql' || form.kind === 'mssql') && (
                <>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Host</span>
                    <input
                      type="text"
                      value={form.host ?? ''}
                      onChange={(e) => setForm({ ...form, host: e.target.value })}
                      className={inputClass}
                      placeholder="db.empresa.internal"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Porta</span>
                    <input
                      type="number"
                      value={form.port ?? activeMeta.defaultPort ?? ''}
                      onChange={(e) => setForm({ ...form, port: Number(e.target.value) || undefined })}
                      className={inputClass}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Database</span>
                    <input
                      type="text"
                      value={form.database ?? ''}
                      onChange={(e) => setForm({ ...form, database: e.target.value })}
                      className={inputClass}
                      placeholder="analytics"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">
                      {form.kind === 'postgres' ? 'Schema (opcional)' : 'SSL / Criptografia'}
                    </span>
                    {form.kind === 'postgres' ? (
                      <input
                        type="text"
                        value={form.schema ?? ''}
                        onChange={(e) => setForm({ ...form, schema: e.target.value })}
                        className={inputClass}
                        placeholder="public"
                      />
                    ) : (
                      <Select
                        value={form.sslMode ?? 'prefer'}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            sslMode: e.target.value as 'disable' | 'prefer' | 'require',
                          })
                        }
                        className={inputClass}
                      >
                        <option value="prefer">Preferir SSL</option>
                        <option value="require">Exigir SSL</option>
                        <option value="disable">Desabilitado</option>
                      </Select>
                    )}
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Usuário (Read-Only)</span>
                    <input
                      type="text"
                      value={form.username ?? ''}
                      onChange={(e) => setForm({ ...form, username: e.target.value })}
                      className={inputClass}
                      placeholder="audit_ro"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Senha (criptografada no cofre)</span>
                    <input
                      type="password"
                      value={secrets.password ?? ''}
                      onChange={(e) => setSecrets({ ...secrets, password: e.target.value })}
                      className={inputClass}
                      placeholder={
                        selectedHasSecret ? 'Salva no cofre (deixe vazio para manter)' : '••••••••'
                      }
                    />
                  </label>
                </>
              )}

              {/* S3 / GCS */}
              {(form.kind === 's3' || form.kind === 'gcs') && (
                <>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Bucket</span>
                    <input
                      type="text"
                      value={form.bucket ?? ''}
                      onChange={(e) => setForm({ ...form, bucket: e.target.value })}
                      className={inputClass}
                      placeholder="meu-datalake-prod"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Caminho / Glob do arquivo</span>
                    <input
                      type="text"
                      value={form.objectPath ?? ''}
                      onChange={(e) => setForm({ ...form, objectPath: e.target.value })}
                      className={inputClass}
                      placeholder="gold/vendas_2026/*.parquet"
                    />
                  </label>
                  {form.kind === 's3' && (
                    <>
                      <label className="space-y-1">
                        <span className="text-ink-secondary block">Região AWS</span>
                        <input
                          type="text"
                          value={form.region ?? ''}
                          onChange={(e) => setForm({ ...form, region: e.target.value })}
                          className={inputClass}
                          placeholder="us-east-1"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-ink-secondary block">Endpoint custom (R2 / MinIO — opcional)</span>
                        <input
                          type="text"
                          value={form.endpoint ?? ''}
                          onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
                          className={inputClass}
                          placeholder="minio.local:9000"
                        />
                      </label>
                    </>
                  )}
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">
                      {form.kind === 'gcs' ? 'HMAC Access Key ID' : 'Access Key ID'}
                    </span>
                    <input
                      type="password"
                      value={secrets.accessKeyId ?? ''}
                      onChange={(e) => setSecrets({ ...secrets, accessKeyId: e.target.value })}
                      className={inputClass}
                      placeholder={selectedHasSecret ? 'Salva no cofre' : 'AKIA...'}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Secret Access Key</span>
                    <input
                      type="password"
                      value={secrets.secretAccessKey ?? ''}
                      onChange={(e) => setSecrets({ ...secrets, secretAccessKey: e.target.value })}
                      className={inputClass}
                      placeholder={selectedHasSecret ? 'Salva no cofre' : '••••••••'}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Formato</span>
                    <Select
                      value={form.fileFormat ?? 'parquet'}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          fileFormat: e.target.value as 'parquet' | 'csv' | 'json',
                        })
                      }
                      className={inputClass}
                    >
                      <option value="parquet">Parquet</option>
                      <option value="csv">CSV</option>
                      <option value="json">JSON / JSONL</option>
                    </Select>
                  </label>
                </>
              )}

              {/* HTTPS URL */}
              {form.kind === 'https_url' && (
                <>
                  <label className="space-y-1 md:col-span-2">
                    <span className="text-ink-secondary block">URL direta do arquivo (.parquet / .csv / .json)</span>
                    <input
                      type="url"
                      value={form.url ?? ''}
                      onChange={(e) => setForm({ ...form, url: e.target.value })}
                      className={inputClass}
                      placeholder="https://exemplo.com/dados/vendas.parquet"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Formato</span>
                    <Select
                      value={form.fileFormat ?? 'parquet'}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          fileFormat: e.target.value as 'parquet' | 'csv' | 'json',
                        })
                      }
                      className={inputClass}
                    >
                      <option value="parquet">Parquet</option>
                      <option value="csv">CSV</option>
                      <option value="json">JSON / JSONL</option>
                    </Select>
                  </label>
                </>
              )}

              {/* BIGQUERY */}
              {form.kind === 'bigquery' && (
                <>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">GCP Project ID</span>
                    <input
                      type="text"
                      value={form.projectId ?? ''}
                      onChange={(e) => setForm({ ...form, projectId: e.target.value })}
                      className={inputClass}
                      placeholder="meu-projeto-gcp"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Dataset (opcional)</span>
                    <input
                      type="text"
                      value={form.dataset ?? ''}
                      onChange={(e) => setForm({ ...form, dataset: e.target.value })}
                      className={inputClass}
                      placeholder="analytics_gold"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Location (opcional)</span>
                    <input
                      type="text"
                      value={form.location ?? ''}
                      onChange={(e) => setForm({ ...form, location: e.target.value })}
                      className={inputClass}
                      placeholder="US / southamerica-east1"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Teto maximumBytesBilled (MB)</span>
                    <input
                      type="number"
                      min={10}
                      value={form.maximumBytesBilledMb ?? 1024}
                      onChange={(e) =>
                        setForm({ ...form, maximumBytesBilledMb: Number(e.target.value) || 1024 })
                      }
                      className={inputClass}
                    />
                  </label>
                  <label className="space-y-1 md:col-span-2">
                    <span className="text-ink-secondary block">
                      Service Account JSON (criptografado no cofre) — ou informe Bearer Token abaixo
                    </span>
                    <textarea
                      rows={3}
                      value={secrets.serviceAccountJson ?? ''}
                      onChange={(e) =>
                        setSecrets({ ...secrets, serviceAccountJson: e.target.value })
                      }
                      className="w-full rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none p-2 font-mono text-[11px] text-ink-primary placeholder:text-ink-muted"
                      placeholder={
                        selectedHasSecret
                          ? 'Service Account salvo no cofre (deixe vazio para manter)'
                          : '{"type":"service_account","client_email":"...","private_key":"..."}'
                      }
                    />
                  </label>
                </>
              )}

              {/* SNOWFLAKE */}
              {form.kind === 'snowflake' && (
                <>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Account Identifier</span>
                    <input
                      type="text"
                      value={form.account ?? ''}
                      onChange={(e) => setForm({ ...form, account: e.target.value })}
                      className={inputClass}
                      placeholder="orgname-accountname"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Warehouse</span>
                    <input
                      type="text"
                      value={form.warehouse ?? ''}
                      onChange={(e) => setForm({ ...form, warehouse: e.target.value })}
                      className={inputClass}
                      placeholder="COMPUTE_WH"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Database</span>
                    <input
                      type="text"
                      value={form.database ?? ''}
                      onChange={(e) => setForm({ ...form, database: e.target.value })}
                      className={inputClass}
                      placeholder="ANALYTICS"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Schema</span>
                    <input
                      type="text"
                      value={form.schema ?? ''}
                      onChange={(e) => setForm({ ...form, schema: e.target.value })}
                      className={inputClass}
                      placeholder="PUBLIC"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Role (opcional)</span>
                    <input
                      type="text"
                      value={form.role ?? ''}
                      onChange={(e) => setForm({ ...form, role: e.target.value })}
                      className={inputClass}
                      placeholder="ANALYST_RO"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Programmatic Access Token (PAT)</span>
                    <input
                      type="password"
                      value={secrets.bearerToken ?? ''}
                      onChange={(e) => setSecrets({ ...secrets, bearerToken: e.target.value })}
                      className={inputClass}
                      placeholder={selectedHasSecret ? 'Token salvo no cofre' : 'eyJ...'}
                    />
                  </label>
                </>
              )}
            </div>

            {/* Opções extras para snapshots Tier 2 */}
            {tier === 'node_adapter' && (
              <div className="pt-2 border-t border-border-subtle space-y-2.5 text-xs">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Limite de linhas (Snapshot)</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={importLimit}
                      onChange={(e) => setImportLimit(Number(e.target.value) || 10000)}
                      className={inputClass}
                    />
                  </label>
                  <label className="space-y-1 md:col-span-2">
                    <span className="text-ink-secondary block">Filtro WHERE opcional (sem palavra WHERE)</span>
                    <input
                      type="text"
                      value={importWhere}
                      onChange={(e) => setImportWhere(e.target.value)}
                      className={inputClass}
                      placeholder="created_at >= '2026-01-01'"
                    />
                  </label>
                </div>
                <label className="space-y-1 block">
                  <span className="text-ink-secondary block">
                    Ou consulta SELECT customizada (opcional · validada como READ-ONLY)
                  </span>
                  <textarea
                    rows={2}
                    value={customSql}
                    onChange={(e) => setCustomSql(e.target.value)}
                    className="w-full rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none p-2 font-mono text-[11px] text-ink-primary placeholder:text-ink-muted"
                    placeholder="SELECT * FROM minha_tabela LIMIT 5000"
                  />
                </label>
              </div>
            )}

            {/* Barra de ações */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border-subtle">
              <div className="flex flex-wrap items-center gap-1.5">
                {isDesktop && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : undefined}
                      disabled={saving}
                      onClick={() => void handleSave()}
                    >
                      Salvar Perfil
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={
                        testing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Plug className="w-3.5 h-3.5" />
                        )
                      }
                      disabled={testing}
                      onClick={() => void handleTest()}
                    >
                      Testar Conexão
                    </Button>
                    {(tier === 'duckdb_attach' || tier === 'node_adapter') && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={
                          browsing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )
                        }
                        disabled={browsing}
                        onClick={() => void handleBrowseTables()}
                      >
                        Listar Tabelas
                      </Button>
                    )}
                  </>
                )}
              </div>

              <Button
                size="sm"
                variant="primary"
                icon={
                  importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Database className="w-3.5 h-3.5" />
                  )
                }
                disabled={importing || (!isDesktop && form.kind !== 'https_url')}
                onClick={() => void handleImportOrAttach()}
              >
                {tier === 'duckdb_attach'
                  ? 'Anexar Catálogo (READ_ONLY)'
                  : tier === 'duckdb_httpfs'
                    ? 'Montar VIEW (httpfs)'
                    : 'Importar Snapshot para DuckDB'}
              </Button>
            </div>

            {/* Resultado de Teste */}
            {testResult && (
              <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-xs flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-ok shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium text-ink-primary">{testResult.message}</div>
                    {testResult.serverVersion && (
                      <div className="font-mono text-[10px] text-ink-muted mt-0.5">
                        {testResult.serverVersion}
                      </div>
                    )}
                  </div>
                </div>
                <Badge tone={testResult.ok ? 'green' : 'red'} className="shrink-0">
                  {testResult.latencyMs} ms
                </Badge>
              </div>
            )}

            {/* Feedback de operação */}
            {feedback && (
              <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {feedback.tone === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-danger shrink-0" />
                  )}
                  <span className={feedback.tone === 'danger' ? 'text-danger' : 'text-ink-primary'}>
                    {feedback.text}
                  </span>
                </div>
                {feedback.importedTable && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Activity className="w-3.5 h-3.5" />}
                    onClick={() => void openTableInXRay(feedback.importedTable!)}
                  >
                    Abrir Raio-X
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Navegador de Tabelas Remotas */}
          {remoteTables.length > 0 && (
            <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
                  <Table2 className="w-3.5 h-3.5 text-ink-secondary" />
                  Tabelas Remotas Descobertas ({filteredRemoteTables.length})
                </div>
                <input
                  type="text"
                  value={tableFilter}
                  onChange={(e) => setTableFilter(e.target.value)}
                  placeholder="Filtrar schema ou tabela..."
                  className="h-7 px-2.5 rounded-md bg-inset border border-border-subtle text-[11px] font-mono text-ink-primary focus:border-border-strong focus:outline-none w-56"
                />
              </div>

              <div className="max-h-56 overflow-y-auto divide-y divide-border-subtle border border-border-subtle rounded-lg bg-canvas">
                {filteredRemoteTables.map((tbl) => {
                  const selected =
                    selectedRemoteTable?.qualifiedName === tbl.qualifiedName;
                  return (
                    <button
                      key={tbl.qualifiedName}
                      type="button"
                      onClick={() => {
                        setSelectedRemoteTable(tbl);
                        setImportAlias(sanitizeTableAlias(tbl.tableName));
                      }}
                      className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs cursor-pointer transition-colors ${
                        selected ? 'bg-elevated text-ink-primary' : 'hover:bg-elevated/50 text-ink-secondary'
                      }`}
                    >
                      <span className="font-mono text-[11px] truncate">
                        <span className="text-ink-muted">{tbl.schemaName}.</span>
                        <span className="font-semibold text-ink-primary">{tbl.tableName}</span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {tbl.estimatedRows !== undefined && (
                          <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                            ~{tbl.estimatedRows.toLocaleString('pt-BR')}
                          </span>
                        )}
                        <Badge tone="neutral" className="text-[9px] py-0">
                          {tbl.tableType}
                        </Badge>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
