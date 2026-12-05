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

/**
 * Salva arquivo binário (.xlsx, .parquet, .pdf) de forma híbrida:
 * - Desktop (Electron): diálogo nativo Salvar Como + escrita binária no processo principal;
 * - Fallback Web: download Blob no navegador.
 */
export async function saveExportedBinaryFile(params: {
  defaultFileName: string;
  data: Uint8Array;
  mimeType: string;
  filters?: NativeDialogFilter[];
}): Promise<{ saved: boolean; filePath?: string }> {
  const bridge = getDesktopBridge();
  if (bridge?.saveBinaryFile) {
    return bridge.saveBinaryFile({
      defaultPath: params.defaultFileName,
      data: params.data,
      filters: params.filters,
    });
  }

  const bytes = new Uint8Array(params.data.byteLength);
  bytes.set(params.data);
  const blob = new Blob([bytes.buffer], { type: params.mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = params.defaultFileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { saved: true, filePath: params.defaultFileName };
}

/**
 * Exporta um relatório HTML autônomo diretamente para PDF:
 * - Desktop (Electron): renderiza em BrowserWindow oculto + webContents.printToPDF() nativo;
 * - Fallback Web: abre janela limpa com diálogo de impressão/Salvar como PDF do navegador.
 */
export async function exportHtmlReportToPdf(params: {
  defaultFileName: string;
  html: string;
}): Promise<{ saved: boolean; filePath?: string }> {
  const bridge = getDesktopBridge();
  if (bridge?.printHtmlToPdf) {
    return bridge.printHtmlToPdf({
      defaultPath: params.defaultFileName,
      html: params.html,
    });
  }

  const printWin = window.open('', '_blank', 'width=1024,height=780');
  if (!printWin) {
    throw new Error(
      'Pop-up bloqueado pelo navegador. Permita pop-ups ou baixe o arquivo HTML e imprima para PDF (Ctrl+P).'
    );
  }
  printWin.document.open();
  printWin.document.write(params.html);
  printWin.document.close();
  printWin.focus();
  setTimeout(() => {
    try {
      printWin.print();
    } catch {
      // usuário fechou janela antes da impressão
    }
  }, 350);
  return { saved: true, filePath: params.defaultFileName };
}
