import { getDesktopBridge } from '@/core/engine';
import type {
  AiCloudProviderKind,
  AiCompletionRequest,
  AiCompletionResponse,
  AiOllamaTagsResponse,
  AiProviderKeyStatus,
} from '@/core/types';
import { executeAiCompletion, listOllamaModels } from './aiProviders';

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
