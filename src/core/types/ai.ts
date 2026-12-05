export type AuditPrivacyMode =
  | 'offline_only'
  | 'local_ollama_only'
  | 'metadata_only_cloud';

export type AiProviderKind =
  | 'ollama'
  | 'gemini'
  | 'openrouter'
  | 'openai_compatible'
  | 'anthropic';

export type AiCloudProviderKind = Exclude<AiProviderKind, 'ollama'>;

export type AiTaskPreset =
  | 'explain_and_fix'
  | 'text_to_sql'
  | 'suggest_dq_docs'
  | 'executive_summary'
  | 'freeform';

export interface AiMetadataColumnSummary {
  name: string;
  type: string;
  nullable: boolean;
  nullPct?: number;
  distinctCount?: number;
  isPiiSuspect?: boolean;
  /** Apenas para colunas numéricas/temporais NÃO-PII */
  minValue?: string;
  maxValue?: string;
}

export interface AiMetadataTableSummary {
  tableName: string;
  rowCount: number;
  columnCount: number;
  healthScore?: number;
  piiColumns?: string[];
  confirmedKeys?: string[][];
  columns: AiMetadataColumnSummary[];
  findingsSummary?: string[];
}

export interface AiMetadataFindingSummary {
  source: string;
  severity: string;
  ruleId?: string;
  title: string;
  detail: string;
}

export interface AiMetadataContextEnvelope {
  schemaVersion: '1.0';
  privacyGuarantee: 'metadata_only_zero_raw_rows';
  activeView: string;
  selectedTable?: string;
  tables: AiMetadataTableSummary[];
  activeSql?: string;
  findings: AiMetadataFindingSummary[];
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  extractedSql?: string;
  provider?: AiProviderKind;
  model?: string;
  latencyMs?: number;
}

export interface AiCompletionRequest {
  privacyMode: AuditPrivacyMode;
  provider: AiProviderKind;
  model: string;
  baseUrl?: string;
  /** Usado apenas no Web Fallback (em memória da sessão; nunca persistido) */
  apiKeyOverride?: string;
  systemPrompt: string;
  userPrompt: string;
  metadataEnvelope: AiMetadataContextEnvelope;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface AiCompletionResponse {
  content: string;
  extractedSql?: string;
  provider: AiProviderKind;
  model: string;
  latencyMs: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export interface AiOllamaTagsResponse {
  ok: boolean;
  models: string[];
  error?: string;
}

export type AiProviderKeyStatus = Record<AiCloudProviderKind, boolean>;

export type AiStreamEvent =
  | { streamId: string; type: 'delta'; text: string }
  | { streamId: string; type: 'done'; response: AiCompletionResponse }
  | { streamId: string; type: 'error'; error: string };
