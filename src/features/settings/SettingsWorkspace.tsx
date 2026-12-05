import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Keyboard,
  Loader2,
  Lock,
  Moon,
  Palette,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  deleteAiProviderKey,
  fetchOllamaModels,
  getAiKeyStatus,
  saveAiProviderKey,
} from '@/core/ai';
import { getDataEngine, getDesktopBridge } from '@/core/engine';
import type { AuditPrivacyMode } from '@/core/storage';
import type { AiCloudProviderKind, AiProviderKeyStatus } from '@/core/types';
import { Badge, Button, Kbd, Select } from '@/shared/ui';

export function SettingsWorkspace() {
  const { engineSnapshot, preferences, updatePreferences, resetSession, setAiDrawerOpen } =
    useAuditStore();
  const capabilities = getDataEngine().capabilities;
  const isDesktop = getDesktopBridge() !== null;

  const [memMb, setMemMb] = useState(preferences.memoryLimitMb);
  const [threads, setThreads] = useState(preferences.threads);
  const [timeoutSec, setTimeoutSec] = useState(Math.round(preferences.queryTimeoutMs / 1000));
  const [maxRows, setMaxRows] = useState(preferences.maxPreviewRows);
  const [savedFeedback, setSavedFeedback] = useState(false);

  // Estado de configuração do Assistente IA Strict Privacy
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaStatus, setOllamaStatus] = useState<string | null>(null);
  const [ollamaChecking, setOllamaChecking] = useState(false);
  const [keyStatus, setKeyStatus] = useState<AiProviderKeyStatus>({
    gemini: false,
    openrouter: false,
    openai_compatible: false,
    anthropic: false,
  });
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [keySaving, setKeySaving] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<string | null>(null);

  useEffect(() => {
    void getAiKeyStatus().then(setKeyStatus);
  }, []);

  const selectedCloudProvider: AiCloudProviderKind =
    preferences.aiProvider === 'ollama' ? 'gemini' : preferences.aiProvider;

  const handleDetectOllama = async () => {
    setOllamaChecking(true);
    setOllamaStatus(null);
    try {
      const res = await fetchOllamaModels(preferences.aiOllamaUrl);
      if (res.ok) {
        setOllamaModels(res.models);
        setOllamaStatus(
          res.models.length > 0
            ? `${res.models.length} modelo(s) detectado(s) localmente.`
            : 'Ollama ativo, mas nenhum modelo baixado ainda (ex.: ollama pull qwen2.5-coder:7b).'
        );
        if (res.models.length > 0 && !res.models.includes(preferences.aiOllamaModel)) {
          await updatePreferences({ aiOllamaModel: res.models[0] });
        }
      } else {
        setOllamaStatus(res.error ?? 'Ollama não detectado.');
      }
    } finally {
      setOllamaChecking(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyDraft.trim()) return;
    setKeySaving(true);
    setKeyFeedback(null);
    try {
      const nextStatus = await saveAiProviderKey(selectedCloudProvider, apiKeyDraft.trim());
      setKeyStatus(nextStatus);
      setApiKeyDraft('');
      setKeyFeedback(
        isDesktop
          ? 'API Key criptografada e salva no cofre do sistema (safeStorage).'
          : 'API Key armazenada apenas na memória desta sessão Web (nunca salva em disco).'
      );
    } finally {
      setKeySaving(false);
    }
  };

  const handleDeleteApiKey = async () => {
    const nextStatus = await deleteAiProviderKey(selectedCloudProvider);
    setKeyStatus(nextStatus);
    setKeyFeedback('API Key removida.');
  };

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
              <Kbd>,</Kbd> Config.
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Ctrl</Kbd>
              <Kbd>Shift</Kbd>
              <Kbd>A</Kbd> IA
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

      {/* Política Estrita de Privacidade & Assistente IA (Fase 3C) */}
      <div className="rounded-xl border border-border-subtle bg-surface p-4 space-y-4 studio-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <ShieldCheck className="w-4 h-4 text-ok" />
            Privacidade (Strict Privacy) &amp; Assistente IA
          </div>
          <div className="flex items-center gap-2">
            <Badge
              tone={
                preferences.privacyMode === 'metadata_only_cloud'
                  ? 'amber'
                  : 'green'
              }
            >
              {preferences.privacyMode === 'offline_only'
                ? 'Offline Only (Zero Upload)'
                : preferences.privacyMode === 'local_ollama_only'
                  ? 'Ollama Local (127.0.0.1)'
                  : 'Cloud · Metadata-Only'}
            </Badge>
            <Button
              size="sm"
              variant="secondary"
              icon={<Sparkles className="w-3.5 h-3.5" />}
              onClick={() => setAiDrawerOpen(true)}
            >
              Abrir Painel IA
            </Button>
          </div>
        </div>

        <p className="text-xs text-ink-secondary">
          Na v0.4, o DataAudit continua operando <strong>100% offline por padrão</strong>. Ao ativar
          o Assistente IA, o <strong>Hard Privacy Firewall</strong> garante envio exclusivo de
          metadados (ZERO linhas brutas e redação automática de PII), com Payload Inspector visível
          antes de cada chamada.
        </p>

        {/* Seletor dos 3 Modos de Privacidade */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(215px,1fr))] gap-2.5">
          {(
            [
              {
                id: 'offline_only' as AuditPrivacyMode,
                title: 'Offline Only (Padrão)',
                desc: 'Bloqueia fisicamente toda chamada de IA. Zero tráfego de rede.',
              },
              {
                id: 'local_ollama_only' as AuditPrivacyMode,
                title: 'Ollama Local (127.0.0.1)',
                desc: 'Permite apenas modelos locais via loopback (qwen2.5-coder, llama3.1).',
              },
              {
                id: 'metadata_only_cloud' as AuditPrivacyMode,
                title: 'Cloud BYOK (Metadata-Only)',
                desc: 'Gemini, OpenRouter, OpenAI ou Claude recebendo ZERO linhas brutas.',
              },
            ] as const
          ).map((mode) => {
            const active = preferences.privacyMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() =>
                  void updatePreferences({
                    privacyMode: mode.id,
                    aiProvider:
                      mode.id === 'local_ollama_only'
                        ? 'ollama'
                        : mode.id === 'metadata_only_cloud' && preferences.aiProvider === 'ollama'
                          ? 'gemini'
                          : preferences.aiProvider,
                  })
                }
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer space-y-1 ${
                  active
                    ? 'border-border-strong bg-elevated shadow-[var(--da-shadow-card)]'
                    : 'border-border-subtle bg-canvas/50 hover:border-border-strong'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-ink-primary">{mode.title}</span>
                  {active && (
                    <Badge tone="neutral" className="text-[9px] py-0 shrink-0">
                      Ativo
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-ink-muted leading-snug">{mode.desc}</p>
              </button>
            );
          })}
        </div>

        {/* Configuração Ollama Local */}
        {preferences.privacyMode === 'local_ollama_only' && (
          <div className="rounded-xl border border-border-subtle bg-canvas p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink-primary">Configuração Ollama Local</span>
              <Button
                size="sm"
                variant="secondary"
                icon={
                  ollamaChecking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )
                }
                disabled={ollamaChecking}
                onClick={() => void handleDetectOllama()}
              >
                Detectar Modelos
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-ink-secondary block">URL Loopback do Ollama</span>
                <input
                  type="text"
                  value={preferences.aiOllamaUrl}
                  onChange={(e) => void updatePreferences({ aiOllamaUrl: e.target.value })}
                  className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                />
              </label>

              <label className="space-y-1">
                <span className="text-ink-secondary block">Modelo Instalado</span>
                {ollamaModels.length > 0 ? (
                  <Select
                    value={preferences.aiOllamaModel}
                    onChange={(e) => void updatePreferences({ aiOllamaModel: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                  >
                    {ollamaModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <input
                    type="text"
                    value={preferences.aiOllamaModel}
                    onChange={(e) => void updatePreferences({ aiOllamaModel: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                    placeholder="qwen2.5-coder:7b"
                  />
                )}
              </label>
            </div>

            {ollamaStatus && <div className="text-[11px] text-ink-secondary">{ollamaStatus}</div>}
          </div>
        )}

        {/* Configuração Cloud BYOK (Metadata-Only) */}
        {preferences.privacyMode === 'metadata_only_cloud' && (
          <div className="rounded-xl border border-border-subtle bg-canvas p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink-primary flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-ink-secondary" />
                Provedor Cloud BYOK (Metadata-Only)
              </span>
              <Badge tone={keyStatus[selectedCloudProvider] ? 'green' : 'neutral'}>
                {keyStatus[selectedCloudProvider]
                  ? isDesktop
                    ? 'Chave no Cofre DPAPI'
                    : 'Chave em Memória (Sessão)'
                  : 'Sem API Key'}
              </Badge>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['gemini', 'Google Gemini'],
                  ['openrouter', 'OpenRouter'],
                  ['openai_compatible', 'OpenAI / Compatible'],
                  ['anthropic', 'Anthropic Claude'],
                ] as const
              ).map(([prov, label]) => (
                <button
                  key={prov}
                  type="button"
                  onClick={() => {
                    setApiKeyDraft('');
                    setKeyFeedback(null);
                    void updatePreferences({ aiProvider: prov });
                  }}
                  className={`h-7 px-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                    selectedCloudProvider === prov
                      ? 'bg-btn-primary text-btn-primary-ink border-transparent font-semibold'
                      : 'bg-elevated border-border-subtle text-ink-primary hover:border-border-strong'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {selectedCloudProvider === 'gemini' && (
                <div className="space-y-1.5 md:col-span-2">
                  <label className="space-y-1 block">
                    <span className="text-ink-secondary block">Modelo Gemini</span>
                    <input
                      type="text"
                      value={preferences.aiGeminiModel}
                      onChange={(e) => void updatePreferences({ aiGeminiModel: e.target.value })}
                      className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                      placeholder="gemini-2.5-flash"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {['gemini-2.5-flash', 'gemini-2.5-pro'].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => void updatePreferences({ aiGeminiModel: m })}
                        className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer transition-colors ${
                          preferences.aiGeminiModel === m
                            ? 'bg-elevated border-border-strong text-ink-primary font-semibold'
                            : 'bg-canvas border-border-subtle text-ink-muted hover:text-ink-primary'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selectedCloudProvider === 'openrouter' && (
                <div className="space-y-1.5 md:col-span-2">
                  <label className="space-y-1 block">
                    <span className="text-ink-secondary block">
                      Modelo OpenRouter (<code>provider/model</code> · endpoint{' '}
                      <code>openrouter.ai/api/v1</code>)
                    </span>
                    <input
                      type="text"
                      value={preferences.aiOpenRouterModel}
                      onChange={(e) => void updatePreferences({ aiOpenRouterModel: e.target.value })}
                      className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                      placeholder="google/gemini-2.5-flash"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {[
                      'z-ai/glm-5.3-flash',
                      'google/gemini-2.5-flash',
                      'anthropic/claude-haiku-4.5',
                      'openai/gpt-4o-mini',
                      'deepseek/deepseek-chat-v3-0324',
                    ].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => void updatePreferences({ aiOpenRouterModel: m })}
                        className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer transition-colors ${
                          preferences.aiOpenRouterModel === m
                            ? 'bg-elevated border-border-strong text-ink-primary font-semibold'
                            : 'bg-canvas border-border-subtle text-ink-muted hover:text-ink-primary'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selectedCloudProvider === 'openai_compatible' && (
                <>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">
                      Base URL (OpenAI, OpenRouter, Groq, LM Studio)
                    </span>
                    <input
                      type="text"
                      value={preferences.aiOpenAiBaseUrl}
                      onChange={(e) => void updatePreferences({ aiOpenAiBaseUrl: e.target.value })}
                      className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                      placeholder="https://api.openai.com/v1"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-ink-secondary block">Modelo</span>
                    <input
                      type="text"
                      value={preferences.aiOpenAiModel}
                      onChange={(e) => void updatePreferences({ aiOpenAiModel: e.target.value })}
                      className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                      placeholder="gpt-4o-mini"
                    />
                  </label>
                </>
              )}

              {selectedCloudProvider === 'anthropic' && (
                <div className="space-y-1.5 md:col-span-2">
                  <label className="space-y-1 block">
                    <span className="text-ink-secondary block">Modelo Claude</span>
                    <input
                      type="text"
                      value={preferences.aiAnthropicModel}
                      onChange={(e) => void updatePreferences({ aiAnthropicModel: e.target.value })}
                      className="w-full h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                      placeholder="claude-haiku-5-5"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5'].map(
                      (m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => void updatePreferences({ aiAnthropicModel: m })}
                          className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer transition-colors ${
                            preferences.aiAnthropicModel === m
                              ? 'bg-elevated border-border-strong text-ink-primary font-semibold'
                              : 'bg-canvas border-border-subtle text-ink-muted hover:text-ink-primary'
                          }`}
                        >
                          {m}
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}

              <label className="space-y-1 md:col-span-2">
                <span className="text-ink-secondary flex items-center gap-1.5">
                  <Lock className="w-3 h-3 text-ok" />
                  API Key ({isDesktop ? 'criptografada no cofre safeStorage' : 'somente memória da aba'})
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={
                      keyStatus[selectedCloudProvider]
                        ? 'Chave salva — digite outra para substituir'
                        : 'Cole sua API Key aqui...'
                    }
                    className="flex-1 h-8 px-2.5 rounded-md bg-inset border border-border-subtle focus:border-border-strong focus:outline-none font-mono text-ink-primary"
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={keySaving || !apiKeyDraft.trim()}
                    onClick={() => void handleSaveApiKey()}
                  >
                    Salvar Chave
                  </Button>
                  {keyStatus[selectedCloudProvider] && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 className="w-3.5 h-3.5 text-danger" />}
                      onClick={() => void handleDeleteApiKey()}
                      title="Remover chave salva"
                    />
                  )}
                </div>
              </label>
            </div>

            {keyFeedback && <div className="text-[11px] text-ink-secondary">{keyFeedback}</div>}
          </div>
        )}

        <div className="space-y-2 pt-1 border-t border-border-subtle text-xs">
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
