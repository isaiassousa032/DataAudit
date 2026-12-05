import { getDesktopBridge } from '@/core/engine';
import type {
  AiCloudProviderKind,
  AiCompletionRequest,
  AiCompletionResponse,
  AiOllamaTagsResponse,
  AiProviderKeyStatus,
} from '@/core/types';
import { executeAiCompletion, executeAiCompletionStream, listOllamaModels } from './aiProviders';

// Chaves em memória apenas na sessão atual no Web Fallback (NUNCA persistidas em localStorage!)
const webSessionMemoryKeys: Partial<Record<AiCloudProviderKind, string>> = {};

export async function getAiKeyStatus(): Promise<AiProviderKeyStatus> {
  const bridge = getDesktopBridge();
  if (bridge?.getAiKeyStatus) {
    return bridge.getAiKeyStatus();
  }
  return {
    gemini: Boolean(webSessionMemoryKeys.gemini),
    openrouter: Boolean(webSessionMemoryKeys.openrouter),
    openai_compatible: Boolean(webSessionMemoryKeys.openai_compatible),
    anthropic: Boolean(webSessionMemoryKeys.anthropic),
  };
}

export async function saveAiProviderKey(
  provider: AiCloudProviderKind,
  apiKey: string
): Promise<AiProviderKeyStatus> {
  const clean = apiKey.trim();
  const bridge = getDesktopBridge();
  if (bridge?.saveAiProviderKey) {
    return bridge.saveAiProviderKey(provider, clean);
  }
  if (clean) webSessionMemoryKeys[provider] = clean;
  else delete webSessionMemoryKeys[provider];
  return getAiKeyStatus();
}

export async function deleteAiProviderKey(
  provider: AiCloudProviderKind
): Promise<AiProviderKeyStatus> {
  const bridge = getDesktopBridge();
  if (bridge?.deleteAiProviderKey) {
    return bridge.deleteAiProviderKey(provider);
  }
  delete webSessionMemoryKeys[provider];
  return getAiKeyStatus();
}

export async function fetchOllamaModels(baseUrl: string): Promise<AiOllamaTagsResponse> {
  const bridge = getDesktopBridge();
  if (bridge?.listOllamaModels) {
    return bridge.listOllamaModels(baseUrl);
  }
  return listOllamaModels(baseUrl);
}

function cleanIpcErrorMessage(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim();
  return new Error(cleaned || raw);
}

export async function runAiAssistantCompletion(
  request: AiCompletionRequest
): Promise<AiCompletionResponse> {
  const bridge = getDesktopBridge();
  if (bridge?.runAiCompletion) {
    try {
      return await bridge.runAiCompletion(request);
    } catch (err) {
      throw cleanIpcErrorMessage(err);
    }
  }
  const sessionKey =
    request.provider !== 'ollama' ? webSessionMemoryKeys[request.provider] : undefined;
  return executeAiCompletion(request, sessionKey);
}

export interface AiStreamHandlers {
  onDelta: (chunk: string) => void;
  onDone: (response: AiCompletionResponse) => void;
  onError: (error: Error) => void;
}

/**
 * Executa o Assistente IA com streaming token-a-token:
 * - Desktop: proxy IPC (`startAiStream` + `onAiStreamEvent` + `cancelAiStream`) com chave DPAPI;
 * - Web Fallback: streaming direto no navegador com `AbortController`.
 */
export function runAiAssistantStream(
  request: AiCompletionRequest,
  handlers: AiStreamHandlers
): { cancel: () => void } {
  const bridge = getDesktopBridge();
  if (bridge?.startAiStream && bridge?.onAiStreamEvent) {
    const streamId = `ais_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;

    const unsubscribe = bridge.onAiStreamEvent((ev) => {
      if (ev.streamId !== streamId || settled) return;
      if (ev.type === 'delta') {
        handlers.onDelta(ev.text);
      } else if (ev.type === 'done') {
        settled = true;
        unsubscribe();
        handlers.onDone(ev.response);
      } else if (ev.type === 'error') {
        settled = true;
        unsubscribe();
        handlers.onError(new Error(ev.error));
      }
    });

    void bridge.startAiStream(streamId, request).catch((err) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      handlers.onError(cleanIpcErrorMessage(err));
    });

    return {
      cancel: () => {
        void bridge.cancelAiStream?.(streamId);
      },
    };
  }

  // Web Fallback
  const controller = new AbortController();
  const sessionKey =
    request.provider !== 'ollama' ? webSessionMemoryKeys[request.provider] : undefined;

  void executeAiCompletionStream(
    request,
    sessionKey,
    (chunk) => handlers.onDelta(chunk),
    controller.signal
  )
    .then((res) => handlers.onDone(res))
    .catch((err) => handlers.onError(err instanceof Error ? err : new Error(String(err))));

  return {
    cancel: () => controller.abort(),
  };
}
