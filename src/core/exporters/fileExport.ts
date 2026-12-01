import { getDesktopBridge, type NativeDialogFilter } from '@/core/engine';

/**
 * Salva arquivo de texto de forma híbrida:
 * - Desktop (Electron): abre o diálogo nativo Salvar Como do SO;
 * - Fallback Web: dispara download Blob no navegador.
 */
export async function saveExportedTextFile(params: {
  defaultFileName: string;
  content: string;
  mimeType: string;
  filters?: NativeDialogFilter[];
}): Promise<{ saved: boolean; filePath?: string }> {
  const bridge = getDesktopBridge();
  if (bridge) {
    return bridge.saveTextFile({
      defaultPath: params.defaultFileName,
      content: params.content,
      filters: params.filters,
    });
  }

  const blob = new Blob([params.content], { type: `${params.mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = params.defaultFileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true, filePath: params.defaultFileName };
}
