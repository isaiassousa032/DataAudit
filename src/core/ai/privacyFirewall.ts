import type { TableSchemaInfo } from '@/core/engine/types';
import type {
  AiCompletionRequest,
  AiMetadataColumnSummary,
  AiMetadataContextEnvelope,
  AiMetadataFindingSummary,
  AiMetadataTableSummary,
  AiTaskPreset,
  TableAuditReport,
} from '@/core/types';

const FORBIDDEN_RAW_DATA_KEYS = new Set([
  'sampleRows',
  'sampleFailingRows',
  'modifiedSamples',
  'brokenEntitySamples',
  'duplicateSamples',
  'onlyInSourceSamples',
  'onlyInTargetSamples',
  'insertedSamples',
  'removedSamples',
  'redactedSample',
]);

const SAFE_MINMAX_TYPE_RE =
  /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC|DATE|TIMESTAMP|TIME)/i;

const PII_COL_NAME_RE =
  /(^|_)(cpf|cnpj|rg|ssn|email|e_mail|mail|phone|telefone|celular|mobile|whatsapp|nome_completo|full_name|endereco|address|cep|zip_code|credit_card|cartao|iban|pix|birth_date|data_nascimento)($|_)/i;

/**
 * Redige literais com aparência de PII (CPF, CNPJ, e-mail, telefone BR, cartão) em qualquer texto livre.
 */
export function scrubPiiLiteralsFromText(text: string): string {
  return text
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[REDACTED_CPF]')
    .replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[REDACTED_CNPJ]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\(\d{2}\)\s*9?\d{4}-\d{4}\b/g, '[REDACTED_PHONE]')
    .replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, '[REDACTED_CARD]');
}

/**
 * Verifica estritamente se uma URL aponta para loopback local (127.0.0.1 / localhost / ::1).
 */
export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export interface BuildMetadataContextInput {
  activeView: string;
  selectedTableName?: string | null;
  tables: TableSchemaInfo[];
  auditReportsByTable?: Record<string, TableAuditReport>;
  activeSql?: string;
  extraFindings?: AiMetadataFindingSummary[];
}

/**
 * Constrói o envelope estritamente `Metadata-Only` (ZERO linhas brutas, ZERO amostras de texto,
 * ZERO min/max de colunas string ou PII).
 */
export function buildMetadataOnlyContext(
  input: BuildMetadataContextInput
): AiMetadataContextEnvelope {
  const reports = input.auditReportsByTable ?? {};
  const findings: AiMetadataFindingSummary[] = [];
  const tableSummaries: AiMetadataTableSummary[] = [];

  for (const tbl of input.tables.slice(0, 25)) {
    const rep = reports[tbl.tableName];
    const piiSet = new Set<string>(
      (rep?.piiScan.findings ?? []).map((p) => p.columnName.toLowerCase())
    );

    const profileMap = new Map(
      (rep?.profiling.columns ?? []).map((c) => [c.columnName.toLowerCase(), c])
    );

    const cols: AiMetadataColumnSummary[] = tbl.columns.slice(0, 60).map((col) => {
      const lower = col.name.toLowerCase();
      const isPii = piiSet.has(lower) || PII_COL_NAME_RE.test(col.name);
      const prof = profileMap.get(lower);
      const allowRange = !isPii && SAFE_MINMAX_TYPE_RE.test(col.type.trim());

      return {
        name: col.name,
        type: col.type,
        nullable: col.nullable,
        nullPct: prof ? Math.round(prof.nullPercentage * 10) / 10 : undefined,
        distinctCount: prof?.distinctCount,
        isPiiSuspect: isPii || undefined,
        minValue: allowRange && prof?.minValue !== null && prof?.minValue !== undefined
          ? String(prof.minValue)
          : undefined,
        maxValue: allowRange && prof?.maxValue !== null && prof?.maxValue !== undefined
          ? String(prof.maxValue)
          : undefined,
      };
    });

    const tableFindings: string[] = [];
    if (rep) {
      for (const deg of rep.degenerateColumns) {
        const summary = `[${deg.severity.toUpperCase()}] Coluna degenerada ${deg.columnName}: ${deg.kind}`;
        tableFindings.push(summary);
        findings.push({
          source: `Raio-X (${tbl.tableName})`,
          severity: deg.severity,
          ruleId: deg.kind,
          title: `Coluna degenerada: ${deg.columnName}`,
          detail: scrubPiiLiteralsFromText(deg.detail),
        });
      }
      for (const hyg of rep.stringHygiene) {
        const summary = `[${hyg.severity.toUpperCase()}] Higiene ${hyg.columnName}: ${hyg.kind} (${hyg.affectedRowCount} linhas)`;
        tableFindings.push(summary);
        findings.push({
          source: `Raio-X (${tbl.tableName})`,
          severity: hyg.severity,
          ruleId: hyg.kind,
          title: `Higiene de string em ${hyg.columnName}`,
          detail: scrubPiiLiteralsFromText(hyg.detail),
        });
      }
      for (const out of rep.outliers) {
        if (out.outlierCount > 0 || out.negativeCount > 0) {
          findings.push({
            source: `Raio-X (${tbl.tableName})`,
            severity: 'warn',
            ruleId: 'NUMERIC_OUTLIERS',
            title: `Outliers/Negativos em ${out.columnName}`,
            detail: `${out.outlierCount} outliers Tukey, ${out.negativeCount} negativos (P01=${out.p01}, P50=${out.p50}, P99=${out.p99}).`,
          });
        }
      }
      for (const pii of rep.piiScan.findings) {
        findings.push({
          source: `PII/LGPD (${tbl.tableName})`,
          severity: 'fail',
          ruleId: `PII_${pii.piiType.toUpperCase()}`,
          title: `Coluna PII detectada: ${pii.columnName} (${pii.piiType})`,
          detail: `Categoria LGPD: ${pii.lgpdCategory}. Mascaramento recomendado: ${pii.recommendedMasking}.`,
        });
      }
    }

    tableSummaries.push({
      tableName: tbl.tableName,
      rowCount: tbl.rowCount,
      columnCount: tbl.columns.length,
      healthScore: rep?.healthScore,
      piiColumns: piiSet.size > 0 ? Array.from(piiSet) : undefined,
      confirmedKeys: rep?.grainDiscovery.confirmedKeys.map((k) => k.columns),
      columns: cols,
      findingsSummary: tableFindings.length > 0 ? tableFindings.slice(0, 15) : undefined,
    });
  }

  for (const extra of input.extraFindings ?? []) {
    findings.push({
      ...extra,
      title: scrubPiiLiteralsFromText(extra.title),
      detail: scrubPiiLiteralsFromText(extra.detail),
    });
  }

  return {
    schemaVersion: '1.0',
    privacyGuarantee: 'metadata_only_zero_raw_rows',
    activeView: input.activeView,
    selectedTable: input.selectedTableName ?? undefined,
    tables: tableSummaries,
    activeSql: input.activeSql?.trim()
      ? scrubPiiLiteralsFromText(input.activeSql.trim().slice(0, 4000))
      : undefined,
    findings: findings.slice(0, 40),
  };
}

function containsForbiddenKeysDeep(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenKeysDeep(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_RAW_DATA_KEYS.has(key)) return key;
    const hit = containsForbiddenKeysDeep(val);
    if (hit) return hit;
  }
  return null;
}

/**
 * Firewall rígido executado antes de QUALQUER requisição de IA (tanto no cliente quanto no proxy main).
 * Retorna uma cópia sanitizada pronta para envio ou lança erro explícito caso viole a política de privacidade.
 */
export function enforcePrivacyFirewall(request: AiCompletionRequest): AiCompletionRequest {
  if (request.privacyMode === 'offline_only') {
    throw new Error(
      'PRIVACY_BLOCKED: O modo "Offline Only" está ativo. Ative "Ollama Local" ou "Cloud Metadata-Only" em Motor & Privacidade para usar o Assistente IA.'
    );
  }

  if (request.privacyMode === 'local_ollama_only') {
    if (request.provider !== 'ollama') {
      throw new Error(
        'PRIVACY_BLOCKED: No modo "Ollama Local", apenas o provedor local Ollama (127.0.0.1/localhost) é permitido.'
      );
    }
    const url = request.baseUrl?.trim() || 'http://127.0.0.1:11434';
    if (!isLoopbackUrl(url)) {
      throw new Error(
        `PRIVACY_BLOCKED: URL "${url}" rejeitada no modo Ollama Local. Apenas endereços loopback (127.0.0.1 / localhost) são permitidos.`
      );
    }
  }

  const forbiddenKey = containsForbiddenKeysDeep(request.metadataEnvelope);
  if (forbiddenKey) {
    throw new Error(
      `PRIVACY_BLOCKED: Campo proibido "${forbiddenKey}" (amostra de linhas brutas) bloqueado pelo Firewall Metadata-Only.`
    );
  }

  // Sanitiza envelope e prompts contra vazamento acidental de literais PII
  const scrubbedEnvelope = JSON.parse(
    scrubPiiLiteralsFromText(JSON.stringify(request.metadataEnvelope))
  ) as AiMetadataContextEnvelope;

  return {
    ...request,
    userPrompt: scrubPiiLiteralsFromText(request.userPrompt),
    metadataEnvelope: scrubbedEnvelope,
    history: request.history?.map((h) => ({
      role: h.role,
      content: scrubPiiLiteralsFromText(h.content),
    })),
  };
}

export function extractSqlBlockFromMarkdown(markdown: string): string | undefined {
  const match = markdown.match(/```(?:sql|duckdb)?\s*\r?\n([\s\S]*?)```/i);
  if (!match) return undefined;
  const candidate = match[1].trim();
  return candidate.length > 0 ? candidate : undefined;
}

export function buildSystemPromptForTask(task: AiTaskPreset): string {
  const base = `Você é o Assistente de Engenharia de Dados do DataAudit (motor DuckDB).
Responda em Português (pt-BR) de forma objetiva, técnica e prática.
REGRAS ESTRITAS:
- Use APENAS tabelas e colunas presentes no JSON de metadados fornecido (nunca invente colunas).
- Gere SQL 100% compatível com DuckDB (use blocos \`\`\`sql ... \`\`\` sempre que sugerir consultas ou correções).
- Você recebe exclusivamente metadados (ZERO linhas brutas de dados reais, por política LGPD).`;

  switch (task) {
    case 'explain_and_fix':
      return `${base}\nTAREFA: Explique a causa raiz dos principais achados de auditoria listados e forneça uma query DuckDB pronta para limpeza, correção ou investigação.`;
    case 'text_to_sql':
      return `${base}\nTAREFA: Converta o pedido do usuário em uma consulta SELECT DuckDB limpa, performática e segura (usando NULLIF em divisões e nomes explícitos de colunas).`;
    case 'suggest_dq_docs':
      return `${base}\nTAREFA: Sugira descrições claras de negócio e testes dbt (schema.yml data_tests + regras cross_column) para a tabela selecionada.`;
    case 'executive_summary':
      return `${base}\nTAREFA: Produza um sumário executivo conciso (em tópicos Markdown prontos para PR, Slack ou Jira) resumindo saúde dos dados, riscos críticos e próximos passos.`;
    default:
      return base;
  }
}
