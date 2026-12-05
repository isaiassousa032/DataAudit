import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  GitMerge,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useAuditStore } from '@/app/store/useAuditStore';
import {
  buildMetadataOnlyContext,
  buildSystemPromptForTask,
  fetchOllamaModels,
  getAiKeyStatus,
  runAiAssistantStream,
} from '@/core/ai';
import type {
  AiChatMessage,
  AiProviderKeyStatus,
  AiProviderKind,
  AiTaskPreset,
} from '@/core/types';
import { Badge, Button } from '@/shared/ui';
import { MarkdownMessage } from './MarkdownMessage';

const PRESET_ACTIONS: Array<{
  id: AiTaskPreset;
  label: string;
  defaultPrompt: string;
}> = [
  {
    id: 'explain_and_fix',
    label: 'Explicar & Corrigir Achados',
    defaultPrompt:
      'Analise os achados de auditoria nos metadados atuais, explique as causas raiz prioritárias e gere uma query DuckDB de correção ou limpeza.',
  },
  {
    id: 'text_to_sql',
    label: 'Text-to-SQL',
    defaultPrompt:
      'Gere uma consulta DuckDB agregada e segura usando as tabelas carregadas para resumir os principais KPIs da tabela selecionada.',
  },
  {
    id: 'suggest_dq_docs',
    label: 'Sugerir DQ & dbt',
    defaultPrompt:
      'Sugira descrições de negócio para as colunas da tabela ativa e um conjunto de testes dbt (schema.yml data_tests + regras cross_column).',
  },
  {
    id: 'executive_summary',
    label: 'Resumo para PR / Slack',
    defaultPrompt:
      'Crie um resumo executivo curto em Markdown (pronto para colar em PR, Jira ou Slack) sobre a saúde dos dados, riscos LGPD/qualidade e ações recomendadas.',
  },
];

export function AiAssistantDrawer() {
  const {
    aiDrawerOpen,
    setAiDrawerOpen,
    aiPendingPrompt,
    aiPendingAutoSend,
    clearAiPendingPrompt,
    activeView,
    selectedTableName,
    tables,
    auditReportsByTable,
    workbenchSql,
    joinAuditSql,
    preferences,
    updatePreferences,
    setActiveView,
    openInvestigationSql,
    openSqlInJoinAudit,
  } = useAuditStore();

  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [activeTask, setActiveTask] = useState<AiTaskPreset>('freeform');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPayloadInspector, setShowPayloadInspector] = useState(false);
  const [renderMarkdown, setRenderMarkdown] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [ollamaStatus, setOllamaStatus] = useState<'idle' | 'checking' | 'online' | 'offline'>(
    'idle'
  );
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [cloudKeyStatus, setCloudKeyStatus] = useState<AiProviderKeyStatus | null>(null);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const activeStreamCancelRef = useRef<(() => void) | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const checkOllamaHealth = useCallback(async () => {
    setOllamaStatus('checking');
    const res = await fetchOllamaModels(preferences.aiOllamaUrl);
    if (res.ok) {
      setOllamaStatus('online');
      setOllamaModels(res.models);
      if (res.models.length > 0 && !res.models.includes(preferences.aiOllamaModel)) {
        void updatePreferences({ aiOllamaModel: res.models[0] });
      }
    } else {
      setOllamaStatus('offline');
      setOllamaModels([]);
    }
  }, [preferences.aiOllamaModel, preferences.aiOllamaUrl, updatePreferences]);

  useEffect(() => {
    if (!aiDrawerOpen) return;
    setErrorMsg(null);
    if (preferences.privacyMode === 'local_ollama_only') {
      void checkOllamaHealth();
    } else if (preferences.privacyMode === 'metadata_only_cloud') {
      void getAiKeyStatus().then(setCloudKeyStatus);
    }
  }, [aiDrawerOpen, activeView, preferences.privacyMode, preferences.aiProvider, checkOllamaHealth]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const activeSql =
    activeView === 'joins' ? joinAuditSql : activeView === 'workbench' ? workbenchSql : undefined;

  const metadataEnvelope = useMemo(
    () =>
      buildMetadataOnlyContext({
        activeView,
        selectedTableName,
        tables,
        auditReportsByTable,
        activeSql,
      }),
    [activeSql, activeView, auditReportsByTable, selectedTableName, tables]
  );

  const effectiveProvider: AiProviderKind =
    preferences.privacyMode === 'local_ollama_only' ? 'ollama' : preferences.aiProvider;

  const effectiveModel = useMemo(() => {
    if (effectiveProvider === 'ollama') return preferences.aiOllamaModel;
    if (effectiveProvider === 'gemini') return preferences.aiGeminiModel;
    if (effectiveProvider === 'openrouter') return preferences.aiOpenRouterModel;
    if (effectiveProvider === 'anthropic') return preferences.aiAnthropicModel;
    return preferences.aiOpenAiModel;
  }, [
    effectiveProvider,
    preferences.aiAnthropicModel,
    preferences.aiGeminiModel,
    preferences.aiOllamaModel,
    preferences.aiOpenAiModel,
    preferences.aiOpenRouterModel,
  ]);

  const effectiveBaseUrl = useMemo(() => {
    if (effectiveProvider === 'ollama') return preferences.aiOllamaUrl;
    if (effectiveProvider === 'openai_compatible') return preferences.aiOpenAiBaseUrl;
    return undefined;
  }, [effectiveProvider, preferences.aiOllamaUrl, preferences.aiOpenAiBaseUrl]);

  const handleStopStream = useCallback(() => {
    activeStreamCancelRef.current?.();
    activeStreamCancelRef.current = null;
  }, []);

  const handleSend = useCallback(
    async (promptOverride?: string, taskOverride?: AiTaskPreset) => {
      const text = (promptOverride ?? input).trim();
      if (!text || sending) return;

      const task = taskOverride ?? activeTask;
      setErrorMsg(null);
      setSending(true);

      const userMsg: AiChatMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
      };
      const assistantMsgId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const placeholderAssistant: AiChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        provider: effectiveProvider,
        model: effectiveModel,
      };

      const nextHistory = messages.map((m) => ({ role: m.role, content: m.content }));
      setMessages((prev) => [...prev, userMsg, placeholderAssistant]);
      setStreamingMsgId(assistantMsgId);
      if (!promptOverride) setInput('');

      const handle = runAiAssistantStream(
        {
          privacyMode: preferences.privacyMode,
          provider: effectiveProvider,
          model: effectiveModel,
          baseUrl: effectiveBaseUrl,
          systemPrompt: buildSystemPromptForTask(task),
          userPrompt: text,
          metadataEnvelope,
          history: nextHistory,
        },
        {
          onDelta: (chunk) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: m.content + chunk } : m
              )
            );
          },
          onDone: (res) => {
            activeStreamCancelRef.current = null;
            setStreamingMsgId(null);
            setSending(false);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: res.content,
                      extractedSql: res.extractedSql,
                      provider: res.provider,
                      model: res.model,
                      latencyMs: res.latencyMs,
                    }
                  : m
              )
            );
          },
          onError: (err) => {
            activeStreamCancelRef.current = null;
            setStreamingMsgId(null);
            setSending(false);
            // Remove bolha vazia se nenhum token chegou antes do erro
            setMessages((prev) =>
              prev.filter((m) => !(m.id === assistantMsgId && m.content.trim() === ''))
            );
            setErrorMsg(err.message || 'Falha ao consultar o Assistente IA.');
          },
        }
      );

      activeStreamCancelRef.current = handle.cancel;
    },
    [
      activeTask,
      effectiveBaseUrl,
      effectiveModel,
      effectiveProvider,
      input,
      messages,
      metadataEnvelope,
      preferences.privacyMode,
      sending,
    ]
  );

  useEffect(() => {
    if (!aiPendingPrompt) return;
    const prompt = aiPendingPrompt;
    const shouldAutoSend = aiPendingAutoSend && preferences.privacyMode !== 'offline_only';
    clearAiPendingPrompt();
    if (shouldAutoSend && !sending) {
      setActiveTask('explain_and_fix');
      void handleSend(prompt, 'explain_and_fix');
    } else {
      setInput(prompt);
    }
  }, [
    aiPendingAutoSend,
    aiPendingPrompt,
    clearAiPendingPrompt,
    handleSend,
    preferences.privacyMode,
    sending,
  ]);

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  if (!aiDrawerOpen) return null;

  const isOffline = preferences.privacyMode === 'offline_only';
  const privacyBadge =
    preferences.privacyMode === 'offline_only'
      ? { label: 'Offline Only', tone: 'neutral' as const }
      : preferences.privacyMode === 'local_ollama_only'
        ? { label: 'Ollama Local', tone: 'green' as const }
        : { label: 'Metadata-Only', tone: 'amber' as const };

  return (
    <aside
      className="w-[360px] 2xl:w-[400px] max-w-[92vw] shrink-0 border-l border-border-subtle bg-surface flex flex-col min-h-0 overflow-hidden"
      aria-label="Assistente IA Strict Privacy"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-border-subtle flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-ink-secondary shrink-0" />
          <span className="text-xs font-semibold text-ink-primary truncate">Assistente IA</span>
          <Badge tone={privacyBadge.tone} className="text-[10px] py-0">
            {privacyBadge.label}
          </Badge>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setActiveView('settings')}
            className="p-1.5 rounded-md hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
            title="Configurar Privacidade, Ollama e Chaves API"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setErrorMsg(null);
              }}
              className="p-1.5 rounded-md hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
              title="Limpar conversa"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setAiDrawerOpen(false)}
            className="p-1.5 rounded-md hover:bg-elevated text-ink-muted hover:text-ink-primary cursor-pointer"
            title="Fechar painel IA (Ctrl+Shift+A)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Payload Inspector Bar (sempre auditável pelo usuário) */}
      <div className="border-b border-border-subtle bg-canvas/60 shrink-0">
        <button
          type="button"
          onClick={() => setShowPayloadInspector((v) => !v)}
          className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] text-ink-secondary hover:text-ink-primary cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <ShieldCheck className="w-3.5 h-3.5 text-ok shrink-0" />
            <span className="truncate">
              Payload: <strong>0 linhas brutas</strong> · {metadataEnvelope.tables.length} tab ·{' '}
              {metadataEnvelope.findings.length} achados
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-[10px] text-ink-muted shrink-0">
            <Eye className="w-3 h-3" />
            JSON
            {showPayloadInspector ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </span>
        </button>

        {showPayloadInspector && (
          <div className="px-3 pb-2.5">
            <pre className="rounded-lg border border-border-subtle bg-inset p-2.5 font-mono text-[10px] text-ink-secondary overflow-auto max-h-44 leading-relaxed">
              {JSON.stringify(metadataEnvelope, null, 2)}
            </pre>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {isOffline ? (
          <div className="rounded-xl border border-border-subtle bg-canvas p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
              <Lock className="w-4 h-4 text-ok shrink-0" />
              Modo Offline Only Ativo
            </div>
            <p className="text-[11px] text-ink-secondary leading-relaxed">
              Por segurança de fábrica, nenhuma requisição de IA sai desta máquina. Escolha abaixo
              um runtime local já instalado (<strong>Ollama</strong>) ou sua própria chave{' '}
              <strong>Cloud BYOK</strong> (sempre Metadata-Only):
            </p>
            <div className="space-y-2 pt-1">
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                onClick={() =>
                  void updatePreferences({
                    privacyMode: 'local_ollama_only',
                    aiProvider: 'ollama',
                  })
                }
              >
                Ativar Ollama Local (127.0.0.1)
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                onClick={() => {
                  void updatePreferences({
                    privacyMode: 'metadata_only_cloud',
                    aiProvider:
                      preferences.aiProvider === 'ollama' ? 'gemini' : preferences.aiProvider,
                  });
                  setActiveView('settings');
                }}
              >
                Configurar Cloud BYOK (Gemini / OpenAI / Claude)
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Quick Presets */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                Ações Contextuais (1 clique)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_ACTIONS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      setActiveTask(preset.id);
                      void handleSend(preset.defaultPrompt, preset.id);
                    }}
                    className="px-2 py-1 rounded-md border border-border-subtle bg-elevated/80 hover:bg-elevated hover:border-border-strong text-[11px] text-ink-primary transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Pre-flight status: Ollama offline ou Cloud BYOK sem API key */}
            {effectiveProvider === 'ollama' && ollamaStatus === 'offline' && (
              <div className="rounded-xl border border-border-strong bg-canvas p-3.5 space-y-2.5 text-[11px]">
                <div className="flex items-center gap-2 font-semibold text-warn">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Ollama não detectado em {preferences.aiOllamaUrl}</span>
                </div>
                <p className="text-ink-secondary leading-relaxed">
                  O DataAudit conecta ao <strong>Ollama</strong> rodando localmente (não embute o
                  LLM no instalador). Para usar 100% offline, instale em{' '}
                  <code className="font-mono text-ink-primary">ollama.com</code> e execute{' '}
                  <code className="font-mono text-ink-primary">
                    ollama pull {preferences.aiOllamaModel}
                  </code>
                  , ou use sua própria chave de API (Gemini / OpenAI / Claude) em modo{' '}
                  <strong>Metadata-Only</strong>:
                </p>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw className="w-3 h-3" />}
                    onClick={() => void checkOllamaHealth()}
                  >
                    Testar novamente
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<KeyRound className="w-3 h-3" />}
                    onClick={() => {
                      void updatePreferences({
                        privacyMode: 'metadata_only_cloud',
                        aiProvider:
                          preferences.aiProvider === 'ollama' ? 'gemini' : preferences.aiProvider,
                      });
                      setActiveView('settings');
                    }}
                  >
                    Usar Cloud BYOK
                  </Button>
                </div>
              </div>
            )}

            {effectiveProvider === 'ollama' &&
              ollamaStatus === 'online' &&
              ollamaModels.length === 0 && (
                <div className="rounded-xl border border-border-strong bg-canvas p-3 space-y-1.5 text-[11px] text-ink-secondary">
                  <div className="font-semibold text-warn">
                    Ollama online, mas nenhum modelo baixado
                  </div>
                  <p>
                    Execute{' '}
                    <code className="font-mono text-ink-primary">
                      ollama pull {preferences.aiOllamaModel}
                    </code>{' '}
                    no terminal e clique em{' '}
                    <button
                      type="button"
                      onClick={() => void checkOllamaHealth()}
                      className="underline text-ink-primary cursor-pointer"
                    >
                      atualizar
                    </button>
                    .
                  </p>
                </div>
              )}

            {effectiveProvider !== 'ollama' &&
              cloudKeyStatus &&
              !cloudKeyStatus[effectiveProvider] && (
                <div className="rounded-xl border border-border-strong bg-canvas p-3.5 space-y-2 text-[11px]">
                  <div className="flex items-center gap-2 font-semibold text-warn">
                    <KeyRound className="w-4 h-4 shrink-0" />
                    <span>API Key não configurada ({effectiveProvider})</span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    Adicione sua API Key em <strong>Motor &amp; Privacidade</strong> (cifrada via
                    cofre do sistema no Desktop) para consultar{' '}
                    <code className="font-mono text-ink-primary">{effectiveModel}</code> com 0
                    linhas brutas.
                  </p>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Settings2 className="w-3 h-3" />}
                    onClick={() => setActiveView('settings')}
                  >
                    Configurar API Key
                  </Button>
                </div>
              )}

            {messages.length === 0 &&
              !(effectiveProvider === 'ollama' && ollamaStatus === 'offline') &&
              !(
                effectiveProvider !== 'ollama' &&
                cloudKeyStatus &&
                !cloudKeyStatus[effectiveProvider]
              ) && (
                <div className="rounded-xl border border-border-subtle bg-canvas p-3.5 text-[11px] text-ink-muted leading-relaxed space-y-1">
                  <div className="font-medium text-ink-secondary flex items-center gap-1.5">
                    {effectiveProvider === 'ollama' && ollamaStatus === 'checking' ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Verificando Ollama em {preferences.aiOllamaUrl}...</span>
                      </>
                    ) : (
                      <>
                        <span>Pronto em</span>
                        <code className="font-mono text-ink-primary">{effectiveProvider}</code>·
                        <code className="font-mono text-ink-primary">{effectiveModel}</code>
                      </>
                    )}
                  </div>
                  <p>
                    Pergunte em português sobre suas tabelas, peça SQL DuckDB ou clique em uma das
                    ações acima. Somente o envelope JSON de metadados acima é enviado.
                  </p>
                </div>
              )}

            {/* Chat Thread */}
            <div className="space-y-2.5">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded-xl border p-3 space-y-2 text-xs ${
                    msg.role === 'user'
                      ? 'bg-elevated border-border-strong ml-5'
                      : 'bg-canvas border-border-subtle mr-2'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-ink-muted">
                    <span className="truncate">
                      {msg.role === 'user'
                        ? 'Você'
                        : `${msg.provider ?? effectiveProvider} · ${msg.model ?? effectiveModel}${
                            msg.latencyMs ? ` · ${msg.latencyMs}ms` : ''
                          }`}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {msg.role === 'assistant' && (
                        <button
                          type="button"
                          onClick={() => setRenderMarkdown((v) => !v)}
                          className="px-1.5 py-0.5 rounded border border-border-subtle bg-elevated/70 hover:border-border-strong text-[9px] font-mono text-ink-secondary hover:text-ink-primary cursor-pointer"
                          title={
                            renderMarkdown
                              ? 'Alternar para Markdown bruto (texto cru)'
                              : 'Alternar para visualização formatada em Markdown'
                          }
                        >
                          {renderMarkdown ? 'Markdown' : 'Texto'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy(msg.id, msg.content)}
                        className="inline-flex items-center gap-1 hover:text-ink-primary cursor-pointer"
                        title="Copiar resposta (Markdown)"
                      >
                        {copiedId === msg.id ? (
                          <Check className="w-3 h-3 text-ok" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {msg.role === 'assistant' && !msg.content && msg.id === streamingMsgId ? (
                    <div className="text-[11px] font-mono text-ink-muted flex items-center gap-1.5 py-0.5">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>Aguardando tokens...</span>
                    </div>
                  ) : msg.role === 'assistant' && renderMarkdown ? (
                    <MarkdownMessage content={msg.content} onRunSql={openInvestigationSql} />
                  ) : (
                    <div className="text-[11.5px] text-ink-primary whitespace-pre-wrap leading-relaxed break-words">
                      {msg.content}
                    </div>
                  )}

                  {msg.extractedSql && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border-subtle">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-6 px-2 text-[10px]"
                        icon={<Code2 className="w-3 h-3" />}
                        onClick={() => openInvestigationSql(msg.extractedSql!)}
                      >
                        Abrir no SQL Workbench
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[10px]"
                        icon={<GitMerge className="w-3 h-3" />}
                        onClick={() => openSqlInJoinAudit(msg.extractedSql!)}
                      >
                        JOINs &amp; Linter
                      </Button>
                    </div>
                  )}
                </div>
              ))}

              {sending && (
                <div className="rounded-xl border border-border-subtle bg-canvas px-3 py-2 flex items-center justify-between gap-2 text-xs text-ink-secondary">
                  <span className="inline-flex items-center gap-2 min-w-0 truncate">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span className="truncate">
                      {streamingMsgId
                        ? `Recebendo tokens de ${effectiveModel}...`
                        : `Consultando ${effectiveModel} (Metadata-Only)...`}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-6 px-2 text-[10px] shrink-0"
                    icon={<Square className="w-2.5 h-2.5" />}
                    onClick={handleStopStream}
                  >
                    Parar
                  </Button>
                </div>
              )}

              {errorMsg && (
                <div className="rounded-xl border border-border-subtle bg-canvas p-3 space-y-2 text-[11px]">
                  <div className="flex items-start gap-2 text-danger">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="break-words leading-relaxed">{errorMsg}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pl-6">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-[10px]"
                      icon={<Settings2 className="w-3 h-3" />}
                      onClick={() => setActiveView('settings')}
                    >
                      Configurar Provedor / Chave
                    </Button>
                  </div>
                </div>
              )}
              <div ref={listEndRef} />
            </div>
          </>
        )}
      </div>

      {/* Composer */}
      {!isOffline && (
        <div className="p-3 border-t border-border-subtle bg-surface space-y-2 shrink-0">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="Peça uma query DuckDB ou explicação (Ctrl+Enter)..."
            className="w-full rounded-lg bg-inset border border-border-subtle focus:border-border-strong focus:outline-none p-2 text-xs text-ink-primary placeholder:text-ink-muted resize-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-mono text-ink-muted truncate">
              {effectiveProvider} · {effectiveModel}
            </span>
            <Button
              size="sm"
              variant="primary"
              icon={
                sending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )
              }
              disabled={sending || !input.trim()}
              onClick={() => void handleSend()}
            >
              Enviar
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
