import fs from 'node:fs/promises';
import path from 'node:path';
import {
  exportAuditReportToJson,
  exportAuditReportToMarkdown,
  type AuditReportExportInput,
} from '@/core/exporters/auditReportExporter';
import { CliUsageError, type FailOnLevel } from '../exitCodes';
import { createTheme, shouldEnableColor, type TerminalTheme } from './terminalUi';

export type OutputFormat = 'terminal' | 'json' | 'md';

export interface GlobalCliOptions {
  json: boolean;
  md: boolean;
  out?: string;
  includeSamples: boolean;
  failOn: FailOnLevel;
  noColor: boolean;
  quiet: boolean;
  timeoutMs: number;
  memoryLimitMb?: number;
  threads?: number;
  help: boolean;
  version: boolean;
}

export function resolveOutputFormat(opts: Pick<GlobalCliOptions, 'json' | 'md' | 'out'>): OutputFormat {
  if (opts.json && opts.md) {
    throw new CliUsageError('As flags --json e --md são mutuamente exclusivas.');
  }
  if (opts.json) return 'json';
  if (opts.md) return 'md';

  if (opts.out) {
    const lower = opts.out.toLowerCase();
    if (lower.endsWith('.json')) return 'json';
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  }
  return 'terminal';
}

export async function emitCommandOutput(params: {
  globalOpts: GlobalCliOptions;
  exportInput: Omit<AuditReportExportInput, 'options'> & { title?: string };
  renderTerminal: (theme: TerminalTheme, redact: boolean) => string;
}): Promise<void> {
  const { globalOpts, exportInput, renderTerminal } = params;
  const format = resolveOutputFormat(globalOpts);
  const redactRowSamples = !globalOpts.includeSamples;

  let content: string;
  if (format === 'json') {
    content = exportAuditReportToJson({
      ...exportInput,
      options: {
        redactRowSamples,
        title: exportInput.title,
      },
    });
  } else if (format === 'md') {
    content = exportAuditReportToMarkdown({
      ...exportInput,
      options: {
        redactRowSamples,
        title: exportInput.title,
      },
    });
  } else {
    const useColor = globalOpts.out ? false : shouldEnableColor(globalOpts.noColor);
    const theme = createTheme(useColor);
    content = renderTerminal(theme, redactRowSamples);
  }

  const finalText = content.endsWith('\n') ? content : `${content}\n`;

  if (globalOpts.out) {
    const resolvedOut = path.resolve(globalOpts.out);
    await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
    await fs.writeFile(resolvedOut, finalText, 'utf8');
    if (!globalOpts.quiet) {
      process.stderr.write(
        `Relatório (${format.toUpperCase()} · ${redactRowSamples ? 'Metadata-Only' : 'Com amostras'}) salvo em: ${resolvedOut}\n`
      );
    }
    return;
  }

  process.stdout.write(finalText);
}
