import type {
  AiCompletionRequest,
  AiCompletionResponse,
  AiOllamaTagsResponse,
} from '@/core/types';
import {
  enforcePrivacyFirewall,
  extractSqlBlockFromMarkdown,
  isLoopbackUrl,
} from './privacyFirewall';

function redactKeyFromError(msg: string, apiKey?: string): string {
  let clean = msg;
  if (apiKey && apiKey.length >= 4) {
    clean = clean.split(apiKey).join('***');
  }
  return clean.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
}

export async function listOllamaModels(
  ollamaBaseUrl = 'http://127.0.0.1:11434'
): Promise<AiOllamaTagsResponse> {
  const cleanUrl = ollamaBaseUrl.trim().replace(/\/+$/, '');
  if (!isLoopbackUrl(cleanUrl)) {
    return {
      ok: false,
      models: [],
      error: 'Apenas URLs loopback (http://127.0.0.1:11434 ou localhost) são permitidas para Ollama Local.',
    };
  }
  try {
    const res = await fetch(`${cleanUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return { ok: false, models: [], error: `Ollama respondeu HTTP ${res.status}.` };
    }
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map((m) => m.name?.trim())
      .filter((n): n is string => Boolean(n));
    return { ok: true, models };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error:
        err instanceof Error
          ? `Ollama não detectado em ${cleanUrl}: ${err.message}`
          : `Ollama não detectado em ${cleanUrl}.`,
    };
  }
}

/**
 * Executa uma chamada de IA após passar obrigatoriamente pelo Hard Privacy Firewall.
 * Suporta Ollama Local, Google Gemini, OpenAI / OpenAI-Compatible e Anthropic Claude.
 */
export async function executeAiCompletion(
  rawRequest: AiCompletionRequest,
  resolvedApiKey?: string
): Promise<AiCompletionResponse> {
  const startedAt = performance.now();
  const safeReq = enforcePrivacyFirewall(rawRequest);
  const apiKey = resolvedApiKey?.trim() || safeReq.apiKeyOverride?.trim();

  const contextMessage = `CONTEXTO METADATA-ONLY (ZERO LINHAS BRUTAS):\n\`\`\`json\n${JSON.stringify(
    safeReq.metadataEnvelope,
    null,
    2
  )}\n\`\`\``;

  const fullUserPrompt = `${contextMessage}\n\nPEDIDO DO USUÁRIO:\n${safeReq.userPrompt}`;
  const history = (safeReq.history ?? []).slice(-6);

  try {
    // 1) OLLAMA LOCAL
    if (safeReq.provider === 'ollama') {
      const base = (safeReq.baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(90000),
        body: JSON.stringify({
          model: safeReq.model,
          stream: false,
          messages: [
            { role: 'system', content: safeReq.systemPrompt },
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 404 || /not found/i.test(txt)) {
          throw new Error(
            `Modelo "${safeReq.model}" não encontrado no Ollama local (${base}). Execute "ollama pull ${safeReq.model}" ou selecione um modelo instalado em Motor & Privacidade.`
          );
        }
        throw new Error(`Ollama HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const content = data.message?.content?.trim() || '(Resposta vazia do Ollama)';
      return {
        content,
        extractedSql: extractSqlBlockFromMarkdown(content),
        provider: 'ollama',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: {
          promptTokens: data.prompt_eval_count,
          completionTokens: data.eval_count,
        },
      };
    }

    if (!apiKey) {
      throw new Error(
        `Nenhuma API Key configurada para o provedor "${safeReq.provider}". Configure em Motor & Privacidade.`
      );
    }

    // 2) GOOGLE GEMINI
    if (safeReq.provider === 'gemini') {
      const base = (
        safeReq.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta'
      ).replace(/\/+$/, '');
      const contents = [
        ...history.map((h) => ({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.content }],
        })),
        { role: 'user', parts: [{ text: fullUserPrompt }] },
      ];
      const res = await fetch(
        `${base}/models/${encodeURIComponent(safeReq.model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: AbortSignal.timeout(60000),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: safeReq.systemPrompt }] },
            contents,
          }),
        }
      );
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API do Google Gemini inválida ou sem permissão (HTTP ${res.status}). Verifique sua API Key em Motor & Privacidade.`
          );
        }
        throw new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const content =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join('')
          .trim() || '(Resposta vazia do Gemini)';
      return {
        content,
        extractedSql: extractSqlBlockFromMarkdown(content),
        provider: 'gemini',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: {
          promptTokens: data.usageMetadata?.promptTokenCount,
          completionTokens: data.usageMetadata?.candidatesTokenCount,
        },
      };
    }

    // 3) OPENROUTER (Gateway multi-modelos com headers recomendados)
    if (safeReq.provider === 'openrouter') {
      const base = (safeReq.baseUrl?.trim() || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://github.com/isaiassousa032/DataAudit',
          'X-Title': 'DataAudit',
        },
        signal: AbortSignal.timeout(90000),
        body: JSON.stringify({
          model: safeReq.model,
          messages: [
            { role: 'system', content: safeReq.systemPrompt },
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API do OpenRouter inválida ou sem permissão (HTTP ${res.status}). Verifique sua API Key em Motor & Privacidade.`
          );
        }
        if (res.status === 402) {
          throw new Error(
            `Créditos insuficientes na conta OpenRouter (HTTP 402) para o modelo "${safeReq.model}".`
          );
        }
        throw new Error(`OpenRouter HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }> | null;
            reasoning?: string | null;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawMsg = data.choices?.[0]?.message;
      const rawContent = rawMsg?.content;
      const extractedText =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent.map((p) => p.text ?? '').join('')
            : '';
      const content =
        extractedText.trim() ||
        rawMsg?.reasoning?.trim() ||
        '(Resposta vazia do OpenRouter)';
      return {
        content,
        extractedSql: extractSqlBlockFromMarkdown(content),
        provider: 'openrouter',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: {
          promptTokens: data.usage?.prompt_tokens,
          completionTokens: data.usage?.completion_tokens,
        },
      };
    }

    // 4) OPENAI & OPENAI-COMPATIBLE (OpenAI, Azure, Groq, LM Studio, DeepSeek, vLLM)
    if (safeReq.provider === 'openai_compatible') {
      const base = (safeReq.baseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          model: safeReq.model,
          messages: [
            { role: 'system', content: safeReq.systemPrompt },
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API OpenAI/Compatible inválida ou sem permissão (HTTP ${res.status}). Verifique sua API Key em Motor & Privacidade.`
          );
        }
        throw new Error(`OpenAI-Compatible HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content?.trim() || '(Resposta vazia)';
      return {
        content,
        extractedSql: extractSqlBlockFromMarkdown(content),
        provider: 'openai_compatible',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: {
          promptTokens: data.usage?.prompt_tokens,
          completionTokens: data.usage?.completion_tokens,
        },
      };
    }

    // 4) ANTHROPIC CLAUDE
    if (safeReq.provider === 'anthropic') {
      const base = (safeReq.baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          model: safeReq.model,
          max_tokens: 4096,
          system: safeReq.systemPrompt,
          messages: [
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API da Anthropic inválida ou sem permissão (HTTP ${res.status}). Verifique sua API Key em Motor & Privacidade.`
          );
        }
        throw new Error(`Anthropic HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const content =
        data.content
          ?.filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join('')
          .trim() || '(Resposta vazia da Anthropic)';
      return {
        content,
        extractedSql: extractSqlBlockFromMarkdown(content),
        provider: 'anthropic',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: {
          promptTokens: data.usage?.input_tokens,
          completionTokens: data.usage?.output_tokens,
        },
      };
    }

    throw new Error(`Provedor de IA não suportado: ${String(safeReq.provider)}`);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isNetworkErr =
      /fetch failed|failed to fetch|econnrefused|networkerror|load failed/i.test(rawMsg);
    const isTimeoutErr = /timeout|aborted|abort/i.test(rawMsg);

    let friendly = rawMsg;
    if (safeReq.provider === 'ollama') {
      const base = (safeReq.baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      if (isTimeoutErr) {
        friendly = `Tempo limite excedido aguardando o Ollama local (${base}). O modelo "${safeReq.model}" pode estar carregando na memória pela primeira vez.`;
      } else if (isNetworkErr) {
        friendly = `Não foi possível conectar ao Ollama em ${base}. O DataAudit não embute um LLM local — instale e inicie o Ollama ("ollama serve" + "ollama pull ${safeReq.model}"), ou alterne para Cloud BYOK (Gemini, OpenAI ou Anthropic) em Motor & Privacidade.`;
      }
    } else if (isNetworkErr) {
      friendly = `Não foi possível conectar à API (${safeReq.provider}). Verifique sua conexão de internet, URL base ou bloqueio CORS (no Web Fallback, prefira o app Desktop para chamadas Cloud BYOK).`;
    } else if (isTimeoutErr) {
      friendly = `Tempo limite excedido aguardando resposta de ${safeReq.provider} (${safeReq.model}).`;
    }

    throw new Error(redactKeyFromError(friendly, apiKey));
  }
}

async function consumeStreamLines(
  body: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop() ?? '';
      for (const line of parts) {
        onLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      onLine(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}

function buildFriendlyStreamError(
  err: unknown,
  provider: AiCompletionRequest['provider'],
  model: string,
  baseUrl?: string,
  apiKey?: string
): Error {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const isNetworkErr =
    /fetch failed|failed to fetch|econnrefused|networkerror|load failed/i.test(rawMsg);
  const isTimeoutErr = /timeout/i.test(rawMsg);

  let friendly = rawMsg;
  if (provider === 'ollama') {
    const base = (baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    if (isTimeoutErr) {
      friendly = `Tempo limite excedido aguardando o Ollama local (${base}).`;
    } else if (isNetworkErr) {
      friendly = `Não foi possível conectar ao Ollama em ${base}. Verifique se o Ollama está em execução ou alterne para Cloud BYOK em Motor & Privacidade.`;
    }
  } else if (isNetworkErr) {
    friendly = `Não foi possível conectar à API (${provider}). Verifique sua conexão ou bloqueio CORS (no Web Fallback, prefira o app Desktop).`;
  } else if (isTimeoutErr) {
    friendly = `Tempo limite excedido aguardando resposta de ${provider} (${model}).`;
  }
  return new Error(redactKeyFromError(friendly, apiKey));
}

/**
 * Executa uma chamada de IA com streaming token-a-token para todos os 5 provedores
 * (Ollama NDJSON, Google Gemini SSE, OpenRouter SSE, OpenAI-Compatible SSE e Anthropic SSE),
 * aplicando obrigatoriamente o Hard Privacy Firewall (Metadata-Only).
 */
export async function executeAiCompletionStream(
  rawRequest: AiCompletionRequest,
  resolvedApiKey: string | undefined,
  onDelta: (chunk: string) => void,
  signal?: AbortSignal
): Promise<AiCompletionResponse> {
  const startedAt = performance.now();
  const safeReq = enforcePrivacyFirewall(rawRequest);
  const apiKey = resolvedApiKey?.trim() || safeReq.apiKeyOverride?.trim();

  const contextMessage = `CONTEXTO METADATA-ONLY (ZERO LINHAS BRUTAS):\n\`\`\`json\n${JSON.stringify(
    safeReq.metadataEnvelope,
    null,
    2
  )}\n\`\`\``;
  const fullUserPrompt = `${contextMessage}\n\nPEDIDO DO USUÁRIO:\n${safeReq.userPrompt}`;
  const history = (safeReq.history ?? []).slice(-6);

  const timeoutSignal = AbortSignal.timeout(120000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  let accumulated = '';
  let fallbackReasoning = '';

  const emitChunk = (chunk: string | undefined | null) => {
    if (!chunk) return;
    accumulated += chunk;
    onDelta(chunk);
  };

  try {
    // 1) OLLAMA LOCAL (NDJSON stream: true)
    if (safeReq.provider === 'ollama') {
      const base = (safeReq.baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: combinedSignal,
        body: JSON.stringify({
          model: safeReq.model,
          stream: true,
          messages: [
            { role: 'system', content: safeReq.systemPrompt },
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 404 || /not found/i.test(txt)) {
          throw new Error(
            `Modelo "${safeReq.model}" não encontrado no Ollama local (${base}). Execute "ollama pull ${safeReq.model}".`
          );
        }
        throw new Error(`Ollama HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      if (!res.body) {
        return executeAiCompletion(rawRequest, resolvedApiKey);
      }

      let promptTokens: number | undefined;
      let completionTokens: number | undefined;

      await consumeStreamLines(res.body, (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const obj = JSON.parse(trimmed) as {
            message?: { content?: string };
            prompt_eval_count?: number;
            eval_count?: number;
          };
          if (obj.message?.content) emitChunk(obj.message.content);
          if (obj.prompt_eval_count !== undefined) promptTokens = obj.prompt_eval_count;
          if (obj.eval_count !== undefined) completionTokens = obj.eval_count;
        } catch {
          // ignora linhas parciais/vazias
        }
      });

      const finalContent = accumulated.trim() || '(Resposta vazia do Ollama)';
      return {
        content: finalContent,
        extractedSql: extractSqlBlockFromMarkdown(finalContent),
        provider: 'ollama',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: { promptTokens, completionTokens },
      };
    }

    if (!apiKey) {
      throw new Error(
        `Nenhuma API Key configurada para o provedor "${safeReq.provider}". Configure em Motor & Privacidade.`
      );
    }

    // 2) GOOGLE GEMINI (:streamGenerateContent?alt=sse)
    if (safeReq.provider === 'gemini') {
      const base = (
        safeReq.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta'
      ).replace(/\/+$/, '');
      const contents = [
        ...history.map((h) => ({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.content }],
        })),
        { role: 'user', parts: [{ text: fullUserPrompt }] },
      ];
      const res = await fetch(
        `${base}/models/${encodeURIComponent(safeReq.model)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: combinedSignal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: safeReq.systemPrompt }] },
            contents,
          }),
        }
      );
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API do Google Gemini inválida ou sem permissão (HTTP ${res.status}).`
          );
        }
        throw new Error(`Gemini HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      if (!res.body) {
        return executeAiCompletion(rawRequest, resolvedApiKey);
      }

      let promptTokens: number | undefined;
      let completionTokens: number | undefined;

      await consumeStreamLines(res.body, (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try {
          const obj = JSON.parse(payload) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
          };
          const parts = obj.candidates?.[0]?.content?.parts ?? [];
          for (const p of parts) {
            if (p.text) emitChunk(p.text);
          }
          if (obj.usageMetadata?.promptTokenCount !== undefined) {
            promptTokens = obj.usageMetadata.promptTokenCount;
          }
          if (obj.usageMetadata?.candidatesTokenCount !== undefined) {
            completionTokens = obj.usageMetadata.candidatesTokenCount;
          }
        } catch {
          // ignora keep-alive
        }
      });

      const finalContent = accumulated.trim() || '(Resposta vazia do Gemini)';
      return {
        content: finalContent,
        extractedSql: extractSqlBlockFromMarkdown(finalContent),
        provider: 'gemini',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: { promptTokens, completionTokens },
      };
    }

    // 3) OPENROUTER & OPENAI-COMPATIBLE (SSE stream: true)
    if (safeReq.provider === 'openrouter' || safeReq.provider === 'openai_compatible') {
      const isOpenRouter = safeReq.provider === 'openrouter';
      const defaultBase = isOpenRouter
        ? 'https://openrouter.ai/api/v1'
        : 'https://api.openai.com/v1';
      const base = (safeReq.baseUrl?.trim() || defaultBase).replace(/\/+$/, '');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      };
      if (isOpenRouter) {
        headers['HTTP-Referer'] = 'https://github.com/isaiassousa032/DataAudit';
        headers['X-Title'] = 'DataAudit';
      }

      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        signal: combinedSignal,
        body: JSON.stringify({
          model: safeReq.model,
          stream: true,
          messages: [
            { role: 'system', content: safeReq.systemPrompt },
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API ${isOpenRouter ? 'do OpenRouter' : 'OpenAI/Compatible'} inválida ou sem permissão (HTTP ${res.status}).`
          );
        }
        if (isOpenRouter && res.status === 402) {
          throw new Error(
            `Créditos insuficientes na conta OpenRouter (HTTP 402) para "${safeReq.model}".`
          );
        }
        throw new Error(
          `${isOpenRouter ? 'OpenRouter' : 'OpenAI-Compatible'} HTTP ${res.status}: ${txt.slice(0, 260)}`
        );
      }
      if (!res.body) {
        return executeAiCompletion(rawRequest, resolvedApiKey);
      }

      let promptTokens: number | undefined;
      let completionTokens: number | undefined;

      await consumeStreamLines(res.body, (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try {
          const obj = JSON.parse(payload) as {
            choices?: Array<{
              delta?: { content?: string | null; reasoning?: string | null };
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = obj.choices?.[0]?.delta;
          if (delta?.content) {
            emitChunk(delta.content);
          } else if (delta?.reasoning) {
            fallbackReasoning += delta.reasoning;
          }
          if (obj.usage?.prompt_tokens !== undefined) promptTokens = obj.usage.prompt_tokens;
          if (obj.usage?.completion_tokens !== undefined) {
            completionTokens = obj.usage.completion_tokens;
          }
        } catch {
          // ignora keep-alive/comentários SSE
        }
      });

      if (!accumulated.trim() && fallbackReasoning.trim()) {
        emitChunk(fallbackReasoning);
      }
      const finalContent =
        accumulated.trim() || `(Resposta vazia de ${isOpenRouter ? 'OpenRouter' : 'OpenAI'})`;
      return {
        content: finalContent,
        extractedSql: extractSqlBlockFromMarkdown(finalContent),
        provider: safeReq.provider,
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: { promptTokens, completionTokens },
      };
    }

    // 4) ANTHROPIC CLAUDE (SSE stream: true)
    if (safeReq.provider === 'anthropic') {
      const base = (safeReq.baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal: combinedSignal,
        body: JSON.stringify({
          model: safeReq.model,
          max_tokens: 4096,
          stream: true,
          system: safeReq.systemPrompt,
          messages: [
            ...history,
            { role: 'user', content: fullUserPrompt },
          ],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Chave de API da Anthropic inválida ou sem permissão (HTTP ${res.status}).`
          );
        }
        throw new Error(`Anthropic HTTP ${res.status}: ${txt.slice(0, 260)}`);
      }
      if (!res.body) {
        return executeAiCompletion(rawRequest, resolvedApiKey);
      }

      let promptTokens: number | undefined;
      let completionTokens: number | undefined;

      await consumeStreamLines(res.body, (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        try {
          const obj = JSON.parse(payload) as {
            type?: string;
            delta?: { type?: string; text?: string };
            message?: { usage?: { input_tokens?: number } };
            usage?: { output_tokens?: number };
          };
          if (obj.type === 'content_block_delta' && obj.delta?.text) {
            emitChunk(obj.delta.text);
          }
          if (obj.message?.usage?.input_tokens !== undefined) {
            promptTokens = obj.message.usage.input_tokens;
          }
          if (obj.usage?.output_tokens !== undefined) {
            completionTokens = obj.usage.output_tokens;
          }
        } catch {
          // ignora eventos ping
        }
      });

      const finalContent = accumulated.trim() || '(Resposta vazia da Anthropic)';
      return {
        content: finalContent,
        extractedSql: extractSqlBlockFromMarkdown(finalContent),
        provider: 'anthropic',
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
        usage: { promptTokens, completionTokens },
      };
    }

    throw new Error(`Provedor de IA não suportado: ${String(safeReq.provider)}`);
  } catch (err) {
    // Se usuário cancelou manualmente com texto parcial já recebido, preserva a resposta parcial
    if (signal?.aborted) {
      const partial = accumulated.trim() || '(Geração interrompida pelo usuário.)';
      return {
        content: partial,
        extractedSql: extractSqlBlockFromMarkdown(partial),
        provider: safeReq.provider,
        model: safeReq.model,
        latencyMs: Math.round(performance.now() - startedAt),
      };
    }
    throw buildFriendlyStreamError(err, safeReq.provider, safeReq.model, safeReq.baseUrl, apiKey);
  }
}
