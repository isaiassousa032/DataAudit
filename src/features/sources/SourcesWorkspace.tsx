import { useRef, useState, type DragEvent } from 'react';
import {
  Activity,
  AlertCircle,
  Database,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  HardDrive,
  Play,
  Plug,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  detectFormatFromPath,
  formatByteSize,
  getDataEngine,
  getDesktopBridge,
  sanitizeTableAlias,
  type IngestSourceRequest,
  type SupportedSourceFormat,
} from '@/core/engine';
import { Badge, Button, Select } from '@/shared/ui';
import { ExternalConnectorsTab } from './ExternalConnectorsTab';

interface PendingImportDraft {
  format: SupportedSourceFormat;
  alias: string;
  originLabel: string;
  filePaths?: string[];
  fileName?: string;
  buffer?: ArrayBuffer;
  availableSheets?: string[];
  selectedSheet?: string;
  headerRow: number;
  csvDelimiter: string;
  csvHeader: boolean;
  allVarchar: boolean;
  duckdbReadOnly: boolean;
}

const FORMAT_BADGE_TONE: Record<SupportedSourceFormat, 'neutral'> = {
  parquet: 'neutral',
  csv: 'neutral',
  json: 'neutral',
  xlsx: 'neutral',
  duckdb: 'neutral',
};

export function SourcesWorkspace() {
  const {
    engineSnapshot,
    tables,
    preferences,
    registerSource,
    removeSource,
    openTableInWorkbench,
    openTableInXRay,
    openTableInDqContracts,
    loadQuickDemoTable,
  } = useAuditStore();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [draft, setDraft] = useState<PendingImportDraft | null>(null);
  const [globInput, setGlobInput] = useState('');
  const [globAlias, setGlobAlias] = useState('');
  const [sourcesTab, setSourcesTab] = useState<'local' | 'connectors'>('local');

  const desktopBridge = getDesktopBridge();
  const isDesktop = desktopBridge !== null;
  const engineReady = engineSnapshot.status === 'ready';

  const registeredTableNames = new Set<string>();
  for (const src of engineSnapshot.sources) {
    registeredTableNames.add(src.alias);
    for (const attached of src.attachedTables ?? []) {
      registeredTableNames.add(attached);
    }
  }
  const sessionOnlyTables = tables.filter((t) => !registeredTableNames.has(t.tableName));

  const prepareImportFromDesktopPaths = async (filePaths: string[]) => {
    if (filePaths.length === 0) return;
    setLocalError(null);

    // Se o usuário selecionou múltiplos arquivos do mesmo tipo parquet/json/csv via picker/drop,
    // ou vários arquivos mistos de uma vez: registra parquet/json/duckdb imediatamente em lote
    // e abre a configuração apenas para o primeiro CSV/XLSX pendente.
    const errors: string[] = [];
    let firstInteractiveDraft: PendingImportDraft | null = null;

    setIngesting(true);
    try {
      for (const filePath of filePaths) {
        const format = detectFormatFromPath(filePath);
        if (!format) {
          errors.push(`Formato não suportado: "${filePath}".`);
          continue;
        }
        const baseName = filePath.split(/[\\/]/).pop() ?? 'dataset';
        const alias = sanitizeTableAlias(baseName);

        if (format === 'parquet' || format === 'json') {
          try {
            await registerSource({ format, alias, filePaths: [filePath] });
          } catch (err) {
            errors.push(
              `${baseName}: ${err instanceof Error ? err.message : 'erro ao registrar fonte'}`
            );
          }
          continue;
        }

        if (format === 'duckdb') {
          try {
            await registerSource({
              format: 'duckdb',
              alias,
              filePaths: [filePath],
              duckdbOptions: { readOnly: true },
            });
          } catch (err) {
            errors.push(
              `${baseName}: ${err instanceof Error ? err.message : 'erro ao anexar banco .duckdb'}`
            );
          }
          continue;
        }

        if (format === 'xlsx') {
          try {
            const sheets = await getDataEngine().listXlsxSheets({ filePath });
            if (!firstInteractiveDraft) {
              firstInteractiveDraft = {
                format,
                alias,
                originLabel: filePath,
                filePaths: [filePath],
                availableSheets: sheets,
                selectedSheet: sheets[0],
                headerRow: 1,
                csvDelimiter: '',
                csvHeader: true,
                allVarchar: preferences.csvAllVarcharByDefault,
                duckdbReadOnly: true,
              };
            } else {
              // Em lote com múltiplos XLSX, carrega a primeira aba automaticamente
              await registerSource({
                format: 'xlsx',
                alias,
                filePaths: [filePath],
                xlsxOptions: {
                  sheetName: sheets[0],
                  headerRow: 1,
                  allVarchar: preferences.csvAllVarcharByDefault,
                },
              });
            }
          } catch (err) {
            errors.push(
              `${baseName}: ${err instanceof Error ? err.message : 'erro ao ler abas .xlsx'}`
            );
          }
          continue;
        }

        if (format === 'csv') {
          if (filePaths.length === 1 && !firstInteractiveDraft) {
            firstInteractiveDraft = {
              format,
              alias,
              originLabel: filePath,
              filePaths: [filePath],
              headerRow: 1,
              csvDelimiter: '',
              csvHeader: true,
              allVarchar: preferences.csvAllVarcharByDefault,
              duckdbReadOnly: true,
            };
          } else {
            // Múltiplos arquivos arrastados juntos: importa CSV diretamente com detecção automática
            try {
              await registerSource({
                format: 'csv',
                alias,
                filePaths: [filePath],
                csvOptions: { header: true, allVarchar: preferences.csvAllVarcharByDefault },
              });
            } catch (err) {
              errors.push(
                `${baseName}: ${err instanceof Error ? err.message : 'erro ao importar CSV'}`
              );
            }
          }
        }
      }

      if (firstInteractiveDraft) {
        setDraft(firstInteractiveDraft);
      }
      if (errors.length > 0) {
        setLocalError(errors.join(' | '));
      }
    } finally {
      setIngesting(false);
    }
  };

  const prepareImportFromBrowserFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setLocalError(null);

    // No Electron, resolve o caminho real no disco via preload webUtils.getPathForFile()!
    if (desktopBridge) {
      try {
        const resolvedPaths = files
          .map((f) => desktopBridge.getPathForFile(f))
          .filter((p) => Boolean(p && p.trim().length > 0));
        if (resolvedPaths.length === files.length) {
          await prepareImportFromDesktopPaths(resolvedPaths);
          return;
        }
      } catch (err) {
        setLocalError(
          `Não foi possível resolver o caminho local do arquivo arrastado: ${
            err instanceof Error ? err.message : String(err)
          }. Tente usar o botão "Selecionar Arquivos".`
        );
        return;
      }
    }

    // Fallback Web (ArrayBuffer em memória, suportando múltiplos arquivos)
    const errors: string[] = [];
    let firstInteractiveDraft: PendingImportDraft | null = null;
    setIngesting(true);

    try {
      for (const file of files) {
        const format = detectFormatFromPath(file.name);
        if (!format) {
          errors.push(`Formato não suportado: "${file.name}".`);
          continue;
        }
        if (format === 'duckdb') {
          errors.push(
            `"${file.name}": arquivos .duckdb exigem o app Desktop (DuckDB Nativo). No Web Fallback, use .parquet, .csv, .json ou .xlsx.`
          );
          continue;
        }

        const buffer = await file.arrayBuffer();
        const alias = sanitizeTableAlias(file.name);

        if (format === 'xlsx') {
          try {
            const sheets = await getDataEngine().listXlsxSheets({ buffer });
            if (!firstInteractiveDraft) {
              firstInteractiveDraft = {
                format,
                alias,
                originLabel: file.name,
                fileName: file.name,
                buffer,
                availableSheets: sheets,
                selectedSheet: sheets[0],
                headerRow: 1,
                csvDelimiter: '',
                csvHeader: true,
                allVarchar: preferences.csvAllVarcharByDefault,
                duckdbReadOnly: true,
              };
            } else {
              await registerSource({
                format: 'xlsx',
                alias,
                fileName: file.name,
                buffer,
                xlsxOptions: {
                  sheetName: sheets[0],
                  headerRow: 1,
                  allVarchar: preferences.csvAllVarcharByDefault,
                },
              });
            }
          } catch (err) {
            errors.push(
              `${file.name}: ${err instanceof Error ? err.message : 'erro ao ler abas .xlsx'}`
            );
          }
          continue;
        }

        if (format === 'csv' && files.length === 1 && !firstInteractiveDraft) {
          firstInteractiveDraft = {
            format,
            alias,
            originLabel: file.name,
            fileName: file.name,
            buffer,
            headerRow: 1,
            csvDelimiter: '',
            csvHeader: true,
            allVarchar: preferences.csvAllVarcharByDefault,
            duckdbReadOnly: true,
          };
          continue;
        }

        try {
          await registerSource({
            format,
            alias,
            fileName: file.name,
            buffer,
            csvOptions:
              format === 'csv'
                ? { header: true, allVarchar: preferences.csvAllVarcharByDefault }
                : undefined,
          });
        } catch (err) {
          errors.push(
            `${file.name}: ${err instanceof Error ? err.message : 'erro ao registrar no DuckDB-Wasm'}`
          );
        }
      }

      if (firstInteractiveDraft) {
        setDraft(firstInteractiveDraft);
      }
      if (errors.length > 0) {
        setLocalError(errors.join(' | '));
      }
    } finally {
      setIngesting(false);
    }
  };

  const handleConfirmDraft = async () => {
    if (!draft) return;
    setIngesting(true);
    setLocalError(null);
    try {
      const req: IngestSourceRequest = {
        format: draft.format,
        alias: sanitizeTableAlias(draft.alias),
        filePaths: draft.filePaths,
        fileName: draft.fileName,
        buffer: draft.buffer,
        csvOptions:
          draft.format === 'csv'
            ? {
                delimiter: draft.csvDelimiter || undefined,
                header: draft.csvHeader,
                allVarchar: draft.allVarchar,
              }
            : undefined,
        xlsxOptions:
          draft.format === 'xlsx'
            ? {
                sheetName: draft.selectedSheet,
                headerRow: draft.headerRow,
                allVarchar: draft.allVarchar,
              }
            : undefined,
        duckdbOptions:
          draft.format === 'duckdb' ? { readOnly: draft.duckdbReadOnly } : undefined,
      };
      await registerSource(req);
      setDraft(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao importar fonte.');
    } finally {
      setIngesting(false);
    }
  };

  const handleNativePick = async () => {
    if (desktopBridge) {
      const paths = await desktopBridge.pickFiles({ multiSelections: true });
      if (paths.length > 0) {
        await prepareImportFromDesktopPaths(paths);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) {
      void prepareImportFromBrowserFiles(dropped);
    }
  };

  const handleRegisterGlob = async () => {
    const pattern = globInput.trim();
    if (!pattern) return;
    const format = detectFormatFromPath(pattern) ?? 'parquet';
    setIngesting(true);
    setLocalError(null);
    try {
      await registerSource({
        format,
        alias: globAlias.trim() ? sanitizeTableAlias(globAlias.trim()) : undefined,
        filePaths: [pattern],
      });
      setGlobInput('');
      setGlobAlias('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Erro ao montar padrão glob.');
    } finally {
      setIngesting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6 max-w-6xl mx-auto space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-ink-primary flex items-center gap-2">
            <HardDrive className="w-5 h-5 text-ink-secondary" />
            Fontes de Dados & Ingestão Local
          </h1>
          <p className="text-xs text-ink-secondary mt-1 max-w-2xl">
            {isDesktop
              ? 'Modo Desktop Nativo: arquivos Parquet, CSV e JSON são consultados direto do SSD via zero-copy VIEW (sem limite de RAM do navegador), planilhas .xlsx rodam 100% offline e bancos .duckdb são anexados em modo somente leitura.'
              : 'Modo Fallback Web (DuckDB-Wasm): todos os arquivos são processados localmente na memória do seu navegador — nenhum byte é enviado para servidores externos (recomendado até ~300 MB).'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            icon={<Sparkles className="w-3.5 h-3.5 text-ink-secondary" />}
            onClick={() => void loadQuickDemoTable()}
            disabled={!engineReady || ingesting}
          >
            Tabela de Teste Rápido
          </Button>
          {sourcesTab === 'local' && (
            <Button
              variant="primary"
              icon={<FolderOpen className="w-3.5 h-3.5" />}
              onClick={() => void handleNativePick()}
              disabled={!engineReady || ingesting}
            >
              Selecionar Arquivos
            </Button>
          )}
        </div>
      </div>

      {/* Sub-abas: Arquivos Locais vs. Conectores Externos READ-ONLY */}
      <div className="flex items-center gap-1 border-b border-border-subtle">
        <button
          type="button"
          onClick={() => setSourcesTab('local')}
          className={`px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            sourcesTab === 'local'
              ? 'border-ink-primary text-ink-primary'
              : 'border-transparent text-ink-muted hover:text-ink-primary'
          }`}
        >
          <HardDrive className="w-3.5 h-3.5" />
          Arquivos Locais
        </button>
        <button
          type="button"
          onClick={() => setSourcesTab('connectors')}
          className={`px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            sourcesTab === 'connectors'
              ? 'border-ink-primary text-ink-primary'
              : 'border-transparent text-ink-muted hover:text-ink-primary'
          }`}
        >
          <Plug className="w-3.5 h-3.5" />
          Conectores Externos (READ-ONLY)
        </button>
      </div>

      {sourcesTab === 'connectors' ? (
        <ExternalConnectorsTab />
      ) : (
        <>

      {localError && (
        <div className="p-3 rounded-lg bg-elevated border border-border-subtle text-xs text-ink-primary flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
          <div className="flex-1 text-danger">{localError}</div>
        </div>
      )}

      {/* Dropzone */}
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setIsDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => {
          if (engineReady && !ingesting) void handleNativePick();
        }}
        className={`rounded-xl border border-dashed p-9 text-center transition-colors cursor-pointer ${
          isDragging
            ? 'border-ink-primary/60 bg-elevated/70'
            : 'border-border-strong bg-surface/70 hover:border-ink-muted hover:bg-surface'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".parquet,.pq,.csv,.tsv,.txt,.json,.jsonl,.ndjson,.xlsx,.duckdb,.db"
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (list.length > 0) {
              void prepareImportFromBrowserFiles(list);
            }
          }}
        />

        <div className="w-11 h-11 rounded-xl bg-elevated border border-border-subtle flex items-center justify-center mx-auto mb-3.5 text-ink-secondary shadow-[var(--da-shadow-card)]">
          <Upload className="w-5 h-5" />
        </div>
        <div className="text-sm font-medium text-ink-primary">
          {ingesting
            ? 'Registrando fonte no DuckDB...'
            : 'Arraste arquivos aqui ou clique para selecionar do computador'}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
          <Badge tone="neutral">.parquet</Badge>
          <Badge tone="neutral">.csv / .tsv</Badge>
          <Badge tone="neutral">.json / .jsonl</Badge>
          <Badge tone="neutral">.xlsx (multi-abas offline)</Badge>
          <Badge tone="neutral" className={isDesktop ? '' : 'text-ink-muted'}>
            .duckdb {isDesktop ? '(ATTACH READ_ONLY)' : '(somente Desktop)'}
          </Badge>
        </div>
      </div>

      {/* Modal/Card de opções de ingestão (CSV / XLSX / DuckDB) */}
      {draft && (
        <div className="rounded-xl border border-border-strong bg-surface p-4 space-y-4 studio-card">
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-3">
            <div className="flex items-center gap-2">
              {draft.format === 'xlsx' ? (
                <FileSpreadsheet className="w-4 h-4 text-accent-violet" />
              ) : draft.format === 'duckdb' ? (
                <Database className="w-4 h-4 text-info" />
              ) : (
                <FileText className="w-4 h-4 text-ok" />
              )}
              <span className="text-sm font-semibold text-ink-primary">
                Configurar Ingestão ({draft.format.toUpperCase()})
              </span>
              <Badge tone={FORMAT_BADGE_TONE[draft.format]}>{draft.originLabel}</Badge>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancelar
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <label className="space-y-1">
              <span className="text-ink-secondary block">Nome da tabela / alias SQL</span>
              <input
                type="text"
                value={draft.alias}
                onChange={(e) => setDraft({ ...draft, alias: e.target.value })}
                className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary focus:outline-none focus:border-border-strong"
              />
            </label>

            {draft.format === 'xlsx' && (
              <>
                <label className="space-y-1">
                  <span className="text-ink-secondary block">Aba da planilha (.xlsx)</span>
                  <Select
                    value={draft.selectedSheet ?? ''}
                    onChange={(e) => setDraft({ ...draft, selectedSheet: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary focus:outline-none focus:border-border-strong"
                  >
                    {(draft.availableSheets ?? []).map((sheet) => (
                      <option key={sheet} value={sheet}>
                        {sheet}
                      </option>
                    ))}
                  </Select>
                </label>

                <label className="space-y-1">
                  <span className="text-ink-secondary block">Linha do cabeçalho</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={draft.headerRow}
                    onChange={(e) =>
                      setDraft({ ...draft, headerRow: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary focus:outline-none focus:border-border-strong"
                  />
                </label>
              </>
            )}

            {draft.format === 'csv' && (
              <>
                <label className="space-y-1">
                  <span className="text-ink-secondary block">Delimitador (vazio = auto)</span>
                  <Select
                    value={draft.csvDelimiter}
                    onChange={(e) => setDraft({ ...draft, csvDelimiter: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary focus:outline-none focus:border-border-strong"
                  >
                    <option value="">Auto-detectar</option>
                    <option value=",">Vírgula (,)</option>
                    <option value=";">Ponto e vírgula (;)</option>
                    <option value={'\t'}>Tab (\t)</option>
                    <option value="|">Pipe (|)</option>
                  </Select>
                </label>

                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.csvHeader}
                    onChange={(e) => setDraft({ ...draft, csvHeader: e.target.checked })}
                    className="accent-info"
                  />
                  <span className="text-ink-primary">Primeira linha é cabeçalho</span>
                </label>
              </>
            )}

            {(draft.format === 'csv' || draft.format === 'xlsx') && (
              <label className="flex items-start gap-2 pt-2 md:col-span-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.allVarchar}
                  onChange={(e) => setDraft({ ...draft, allVarchar: e.target.checked })}
                  className="accent-info mt-0.5"
                />
                <span>
                  <span className="text-ink-primary font-medium block">
                    Ler todas as colunas como texto (`all_varchar`)
                  </span>
                  <span className="text-ink-muted text-[11px]">
                    Recomendado para auditar zeros à esquerda (CPF, CNPJ, CEP) e detectar nulos
                    disfarçados antes de converter tipos.
                  </span>
                </span>
              </label>
            )}

            {draft.format === 'duckdb' && (
              <label className="flex items-center gap-2 pt-5 cursor-pointer md:col-span-2">
                <input
                  type="checkbox"
                  checked={draft.duckdbReadOnly}
                  onChange={(e) => setDraft({ ...draft, duckdbReadOnly: e.target.checked })}
                  className="accent-info"
                />
                <span className="text-ink-primary">
                  Anexar em modo <strong>READ_ONLY</strong> (protege o banco original contra escrita
                  acidental)
                </span>
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border-subtle">
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Cancelar
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleConfirmDraft()}
              disabled={ingesting || !draft.alias.trim()}
            >
              {ingesting ? 'Importando...' : 'Confirmar e Carregar'}
            </Button>
          </div>
        </div>
      )}

      {/* Entrada avançada de Glob / Pasta no Desktop */}
      {isDesktop && (
        <div className="rounded-xl border border-border-subtle bg-surface/70 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-ink-primary">
              Montar Pasta / Padrão Glob Direto do Disco (Zero-Copy)
            </div>
            <Badge tone="cyan">Exclusivo Desktop</Badge>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={globInput}
              onChange={(e) => setGlobInput(e.target.value)}
              placeholder="Ex.: C:\dados\vendas_2026\*.parquet ou C:\logs\**\*.csv"
              className="flex-1 min-w-64 h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-info"
            />
            <input
              type="text"
              value={globAlias}
              onChange={(e) => setGlobAlias(e.target.value)}
              placeholder="Alias opcional (ex.: vendas_2026)"
              className="w-56 h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-xs text-ink-primary focus:outline-none focus:border-border-strong"
            />
            <Button
              variant="secondary"
              onClick={() => void handleRegisterGlob()}
              disabled={!engineReady || ingesting || !globInput.trim()}
            >
              Montar VIEW
            </Button>
          </div>
        </div>
      )}

      {/* Lista de Fontes Registradas */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
            Fontes de Arquivo Registradas ({engineSnapshot.sources.length})
          </h2>
        </div>

        {engineSnapshot.sources.length === 0 ? (
          <div className="rounded-xl border border-border-subtle bg-surface/40 p-6 text-center text-xs text-ink-muted">
            {sessionOnlyTables.length > 0 ? (
              <>
                Nenhum arquivo externo importado ainda — você já possui{' '}
                <strong className="text-ink-primary">{sessionOnlyTables.length} tabela(s)</strong>{' '}
                em memória listadas abaixo. Arraste um arquivo acima para adicionar fontes locais.
              </>
            ) : (
              <>
                Nenhuma fonte importada nesta sessão. Arraste um arquivo acima ou clique em{' '}
                <strong className="text-ink-secondary">Tabela de Teste Rápido</strong> para
                experimentar agora.
              </>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-border-subtle overflow-hidden bg-surface">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border-subtle bg-elevated/70 font-mono text-[11px] text-ink-secondary">
                  <th className="py-2 px-3">Alias SQL</th>
                  <th className="py-2 px-3">Formato / Modo</th>
                  <th className="py-2 px-3">Origem</th>
                  <th className="py-2 px-3 text-right">Linhas</th>
                  <th className="py-2 px-3 text-right">Colunas</th>
                  <th className="py-2 px-3 text-right">Tamanho</th>
                  <th className="py-2 px-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle/60 font-mono">
                {engineSnapshot.sources.map((src) => (
                  <tr key={src.id} className="hover:bg-elevated/40">
                    <td className="py-2.5 px-3 font-semibold text-ink-primary">
                      {src.alias}
                      {src.allVarchar && (
                        <span className="ml-1.5 text-[10px] text-warn">[VARCHAR]</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={FORMAT_BADGE_TONE[src.format]}>{src.format}</Badge>
                        <Badge tone="neutral">{src.relationKind}</Badge>
                      </div>
                    </td>
                    <td
                      className="py-2.5 px-3 text-ink-secondary max-w-xs truncate"
                      title={src.originLabel}
                    >
                      {src.originLabel}
                      {src.attachedTables && src.attachedTables.length > 0 && (
                        <div className="text-[10px] text-info mt-0.5 truncate">
                          Tabelas: {src.attachedTables.join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-primary">
                      {src.relationKind === 'attached_catalog'
                        ? `${src.attachedTables?.length ?? 0} tabs`
                        : src.rowCount.toLocaleString('pt-BR')}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-secondary">
                      {src.relationKind === 'attached_catalog' ? '—' : src.columnCount}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-muted">
                      {formatByteSize(src.byteSize)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {src.relationKind !== 'attached_catalog' ? (
                          <>
                            <Button
                              size="sm"
                              variant="primary"
                              icon={<Activity className="w-3 h-3" />}
                              onClick={() => void openTableInXRay(src.alias)}
                              title="Executar Raio-X automático desta tabela"
                            >
                              Raio-X
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Play className="w-3 h-3" />}
                              onClick={() => openTableInWorkbench(src.alias, 'preview')}
                              title="Abrir preview no SQL Workbench"
                            >
                              SQL
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Zap className="w-3 h-3 text-ink-secondary" />}
                              onClick={() => openTableInWorkbench(src.alias, 'summarize')}
                              title="Executar SUMMARIZE no SQL Workbench"
                            />
                          </>
                        ) : (
                          src.attachedTables?.[0] && (
                            <>
                              <Button
                                size="sm"
                                variant="primary"
                                icon={<Activity className="w-3 h-3" />}
                                onClick={() => void openTableInXRay(src.attachedTables![0])}
                              >
                                Raio-X
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Play className="w-3 h-3" />}
                                onClick={() =>
                                  openTableInWorkbench(src.attachedTables![0], 'preview')
                                }
                              >
                                SQL
                              </Button>
                            </>
                          )
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 className="w-3 h-3 text-danger" />}
                          onClick={() => void removeSource(src.alias)}
                          title="Remover fonte da sessão"
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Tabelas sintéticas / criadas via SQL ou Demo na sessão */}
      {sessionOnlyTables.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
              Tabelas em Memória / SQL da Sessão ({sessionOnlyTables.length})
            </h2>
          </div>

          <div className="rounded-xl border border-border-subtle overflow-hidden bg-surface studio-card">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border-subtle bg-elevated/70 font-mono text-[11px] text-ink-secondary">
                  <th className="py-2 px-3">Tabela SQL</th>
                  <th className="py-2 px-3">Tipo</th>
                  <th className="py-2 px-3 text-right">Linhas</th>
                  <th className="py-2 px-3 text-right">Colunas</th>
                  <th className="py-2 px-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle/60 font-mono">
                {sessionOnlyTables.map((tbl) => (
                  <tr key={tbl.tableName} className="hover:bg-elevated/40">
                    <td className="py-2.5 px-3 font-semibold text-ink-primary">{tbl.tableName}</td>
                    <td className="py-2.5 px-3">
                      <Badge tone="neutral">{tbl.relationType}</Badge>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-primary">
                      {tbl.rowCount.toLocaleString('pt-BR')}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-ink-secondary">
                      {tbl.columns.length}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="primary"
                          icon={<Activity className="w-3 h-3" />}
                          onClick={() => void openTableInXRay(tbl.tableName)}
                        >
                          Raio-X
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Play className="w-3 h-3" />}
                          onClick={() => openTableInWorkbench(tbl.tableName, 'preview')}
                        >
                          SQL
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openTableInDqContracts(tbl.tableName)}
                        >
                          Contratos DQ
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
