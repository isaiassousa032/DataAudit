import { useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Keyboard,
  Moon,
  Palette,
  PanelLeft,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sun,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import { getDataEngine } from '@/core/engine';
import { Badge, Button, Kbd } from '@/shared/ui';

export function SettingsWorkspace() {
  const { engineSnapshot, preferences, updatePreferences, resetSession } = useAuditStore();
  const capabilities = getDataEngine().capabilities;

  const [memMb, setMemMb] = useState(preferences.memoryLimitMb);
  const [threads, setThreads] = useState(preferences.threads);
  const [timeoutSec, setTimeoutSec] = useState(Math.round(preferences.queryTimeoutMs / 1000));
  const [maxRows, setMaxRows] = useState(preferences.maxPreviewRows);
  const [savedFeedback, setSavedFeedback] = useState(false);

  const handleSave = async () => {
    await updatePreferences({
      memoryLimitMb: Math.max(256, memMb),
      threads: Math.max(1, threads),
      queryTimeoutMs: Math.max(3, timeoutSec) * 1000,
      maxPreviewRows: Math.max(100, maxRows),
    });
    setSavedFeedback(true);
    setTimeout(() => setSavedFeedback(false), 2000);
  };

  const capabilityRows = [
    ['Leitura direta do SSD (Zero-Copy VIEW)', capabilities.supportsDirectDiskPaths],
    ['Múltiplos arquivos / Padrões Glob (*.parquet)', capabilities.supportsGlobPatterns],
    ['Anexar bancos .duckdb (ATTACH READ_ONLY)', capabilities.supportsDuckdbAttach],
    ['Disk Spilling fora da RAM (temp_directory)', capabilities.supportsDiskSpilling],
    ['Cancelamento nativo em C++ (conn.interrupt)', capabilities.supportsNativeInterrupt],
    ['Planilhas .xlsx multi-abas 100% offline (ExcelJS)', true],
  ] as const;

  return (
    <div className="h-full overflow-y-auto p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-ink-primary flex items-center gap-2">
          <Sliders className="w-5 h-5 text-ink-secondary" />
          Configurações do Motor & Privacidade
        </h1>
        <p className="text-xs text-ink-secondary mt-1">
          Diagnóstico do runtime ativo (
          <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-primary">
            DataEngine
          </code>
          ), controle de recursos do DuckDB e políticas de proteção de dados corporativos.
        </p>
      </div>

      {/* Aparência, Tema & Atalhos */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card">
        <div className="flex items-center justify-between border-b border-border-subtle pb-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <Palette className="w-4 h-4 text-ink-secondary" />
            Aparência & Interface (Precision Studio)
          </div>
          <Badge tone="neutral">
            {preferences.theme === 'dark' ? 'Modo Escuro' : 'Modo Claro'}
          </Badge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void updatePreferences({ theme: 'dark' })}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
              preferences.theme === 'dark'
                ? 'border-border-strong bg-elevated shadow-[var(--da-shadow-card)]'
                : 'border-border-subtle bg-canvas/50 hover:border-border-strong hover:bg-elevated/40'
            }`}
          >
            <span className="w-8 h-8 rounded-lg bg-surface border border-border-subtle flex items-center justify-center shrink-0">
              <Moon className="w-4 h-4 text-ink-primary" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-ink-primary">Dark Precision Studio</div>
                {preferences.theme === 'dark' && (
                  <Badge tone="neutral" className="text-[10px] py-0">
                    Ativo
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-ink-muted mt-0.5">
                Contraste calibrado para sessões longas de auditoria SQL e profiling.
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => void updatePreferences({ theme: 'light' })}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
              preferences.theme === 'light'
                ? 'border-border-strong bg-elevated shadow-[var(--da-shadow-card)]'
                : 'border-border-subtle bg-canvas/50 hover:border-border-strong hover:bg-elevated/40'
            }`}
          >
            <span className="w-8 h-8 rounded-lg bg-surface border border-border-subtle flex items-center justify-center shrink-0">
              <Sun className="w-4 h-4 text-ink-primary" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-ink-primary">Light Precision Studio</div>
                {preferences.theme === 'light' && (
                  <Badge tone="neutral" className="text-[10px] py-0">
                    Ativo
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-ink-muted mt-0.5">
                Superfícies claras e nítidas com Monaco Editor e badges de alto contraste.
              </p>
            </div>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border-subtle/80 text-xs">
          <label className="flex items-center gap-2 cursor-pointer text-ink-primary">
            <input
              type="checkbox"
              checked={preferences.sidebarCollapsed}
              onChange={(e) => void updatePreferences({ sidebarCollapsed: e.target.checked })}
              className="accent-info"
            />
            <PanelLeft className="w-3.5 h-3.5 text-ink-muted" />
            <span>Iniciar com barra lateral recolhida (Icon Rail)</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
            <Keyboard className="w-3.5 h-3.5" />
            <span className="inline-flex items-center gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>K</Kbd> Paleta
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>B</Kbd> Sidebar
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>Shift</Kbd>
              <Kbd>L</Kbd> Tema
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Alt</Kbd>
              <Kbd>1..9</Kbd> Telas
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>Shift</Kbd>
              <Kbd>D</Kbd> dbt
            </span>
          </div>
        </div>
      </div>

      {/* Diagnóstico do Runtime */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4">
        <div className="flex items-center justify-between border-b border-border-subtle pb-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <Cpu className="w-4 h-4 text-ink-secondary" />
            Runtime Analítico Ativo
          </div>
          <Badge tone={capabilities.runtime === 'electron-native' ? 'cyan' : 'amber'}>
            {capabilities.runtime === 'electron-native'
              ? 'Desktop • Electron + @duckdb/node-api'
              : 'Web Fallback • DuckDB-Wasm'}
          </Badge>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs font-mono">
          <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
            <div className="text-[10px] text-ink-muted">DuckDB</div>
            <div className="text-ink-primary font-semibold mt-0.5">
              {engineSnapshot.duckdbVersion ?? '—'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
            <div className="text-[10px] text-ink-muted">Status</div>
            <div className="text-ok font-semibold mt-0.5">{engineSnapshot.status}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
            <div className="text-[10px] text-ink-muted">Limite de Memória</div>
            <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
              {engineSnapshot.memoryLimitMb ? `${engineSnapshot.memoryLimitMb} MB` : 'Auto'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
            <div className="text-[10px] text-ink-muted">Respawns</div>
            <div className="text-ink-primary font-semibold mt-0.5 tabular-nums">
              {engineSnapshot.respawnCount}
            </div>
          </div>
        </div>

        {engineSnapshot.tempDirectory && (
          <div className="text-[11px] font-mono text-ink-muted bg-inset px-3 py-2 rounded border border-border-subtle truncate">
            Spill Temp Directory: <span className="text-ink-secondary">{engineSnapshot.tempDirectory}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
          {capabilityRows.map(([label, supported]) => (
            <div
              key={label}
              className="flex items-center justify-between px-3 py-1.5 rounded bg-canvas/70 border border-border-subtle/70 text-xs"
            >
              <span className="text-ink-secondary">{label}</span>
              <Badge tone={supported ? 'green' : 'neutral'}>
                {supported ? 'Disponível' : 'Desktop only'}
              </Badge>
            </div>
          ))}
        </div>
      </div>

      {/* Limites de Recursos */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4">
        <div className="text-sm font-semibold text-ink-primary border-b border-border-subtle pb-2.5">
          Recursos e Limites de Execução
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <label className="space-y-1">
            <span className="text-ink-secondary block">
              Memória DuckDB (MB)
              {capabilities.runtime !== 'electron-native' && (
                <span className="text-ink-muted ml-1">(fixo no Web Fallback)</span>
              )}
            </span>
            <input
              type="number"
              min={256}
              max={65536}
              step={256}
              value={
                capabilities.runtime === 'electron-native'
                  ? memMb
                  : (engineSnapshot.memoryLimitMb ?? 512)
              }
              onChange={(e) => setMemMb(Number(e.target.value) || 1024)}
              disabled={capabilities.runtime !== 'electron-native'}
              className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary disabled:opacity-55 focus:outline-none focus:border-border-strong"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary block">Threads de CPU</span>
            <input
              type="number"
              min={1}
              max={64}
              value={threads}
              onChange={(e) => setThreads(Number(e.target.value) || 2)}
              disabled={capabilities.runtime !== 'electron-native'}
              className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary disabled:opacity-50"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary block">Timeout padrão por query (segundos)</span>
            <input
              type="number"
              min={3}
              max={300}
              value={timeoutSec}
              onChange={(e) => setTimeoutSec(Number(e.target.value) || 30)}
              className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary block">Limite de linhas no preview UI</span>
            <input
              type="number"
              min={100}
              max={50000}
              step={100}
              value={maxRows}
              onChange={(e) => setMaxRows(Number(e.target.value) || 1000)}
              className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-strong font-mono text-ink-primary"
            />
          </label>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-border-subtle">
          <Button
            variant="danger"
            size="sm"
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={() => void resetSession()}
          >
            Reiniciar Sessão DuckDB
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={savedFeedback ? <CheckCircle2 className="w-3.5 h-3.5 text-ok" /> : undefined}
            onClick={() => void handleSave()}
          >
            {savedFeedback ? 'Limites aplicados' : 'Salvar e Aplicar'}
          </Button>
        </div>
      </div>

      {/* Política Estrita de Privacidade */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-3 studio-card">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <ShieldCheck className="w-4 h-4 text-ok" />
            Política de Privacidade (Strict Privacy)
          </div>
          <Badge tone="green">Offline Only (Zero Upload)</Badge>
        </div>

        <p className="text-xs text-ink-secondary">
          Na v0.2, o DataAudit opera 100% offline e determinístico. Nenhum arquivo, schema ou linha
          sai da sua máquina. Na Fase 3 (IA opcional), o modo padrão será estritamente{' '}
          <strong>Metadata-Only / Ollama local</strong>.
        </p>

        <div className="space-y-2 pt-1 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={preferences.redactSamplesInExports}
              onChange={(e) =>
                void updatePreferences({ redactSamplesInExports: e.target.checked })
              }
              className="accent-ok"
            />
            <span className="text-ink-primary">
              Ocultar amostras de linhas por padrão ao exportar relatórios (Metadata-Only)
            </span>
          </label>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={preferences.csvAllVarcharByDefault}
              onChange={(e) =>
                void updatePreferences({ csvAllVarcharByDefault: e.target.checked })
              }
              className="accent-info"
            />
            <span className="text-ink-primary">
              Marcar{' '}
              <code className="font-mono px-1 py-0.5 rounded bg-elevated text-ink-primary">
                all_varchar
              </code>{' '}
              por padrão ao importar CSV/XLSX (preserva zeros à esquerda)
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
