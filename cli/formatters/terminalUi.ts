export interface TerminalTheme {
  enabled: boolean;
  bold: (s: string) => string;
  dim: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
  magenta: (s: string) => string;
  gray: (s: string) => string;
}

export function shouldEnableColor(noColorFlag: boolean): boolean {
  if (noColorFlag) return false;
  if ('NO_COLOR' in process.env && process.env.NO_COLOR !== '') return false;
  if (process.env.FORCE_COLOR === '0') return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(process.stdout.isTTY);
}

export function createTheme(enabled: boolean): TerminalTheme {
  const wrap = (open: string, close = '\x1b[0m') =>
    enabled ? (s: string) => `${open}${s}${close}` : (s: string) => s;

  return {
    enabled,
    bold: wrap('\x1b[1m'),
    dim: wrap('\x1b[2m'),
    cyan: wrap('\x1b[36m'),
    green: wrap('\x1b[32m'),
    yellow: wrap('\x1b[33m'),
    red: wrap('\x1b[31m'),
    magenta: wrap('\x1b[35m'),
    gray: wrap('\x1b[90m'),
  };
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export function visibleLength(text: string): number {
  return stripAnsi(text).length;
}

export function padCell(text: string, width: number, align: 'left' | 'right' = 'left'): string {
  const len = visibleLength(text);
  if (len >= width) return text;
  const pad = ' '.repeat(width - len);
  return align === 'right' ? `${pad}${text}` : `${text}${pad}`;
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 1)}…`;
}

export interface TableColumnDef {
  header: string;
  align?: 'left' | 'right';
  maxWidth?: number;
}

/**
 * Renderiza tabela alinhada de largura controlada para terminais Windows/POSIX.
 */
export function renderSimpleTable(
  columns: TableColumnDef[],
  rows: string[][],
  theme: TerminalTheme
): string {
  const widths = columns.map((col, idx) => {
    let maxW = visibleLength(col.header);
    for (const row of rows) {
      const raw = row[idx] ?? '';
      const capped = col.maxWidth ? Math.min(visibleLength(raw), col.maxWidth) : visibleLength(raw);
      if (capped > maxW) maxW = capped;
    }
    return maxW;
  });

  const headerLine = columns
    .map((col, idx) => theme.bold(padCell(col.header, widths[idx], col.align ?? 'left')))
    .join('  ');

  const sepLine = theme.gray(widths.map((w) => '─'.repeat(w)).join('  '));

  const bodyLines = rows.map((row) =>
    columns
      .map((col, idx) => {
        let cell = row[idx] ?? '';
        if (col.maxWidth && visibleLength(cell) > col.maxWidth) {
          // Trunca apenas quando texto sem ANSI ultrapassa maxWidth
          const plain = stripAnsi(cell);
          cell = truncateText(plain, col.maxWidth);
        }
        return padCell(cell, widths[idx], col.align ?? 'left');
      })
      .join('  ')
  );

  return [headerLine, sepLine, ...bodyLines].join('\n');
}

export function formatSeverityBadge(
  severity: 'ok' | 'pass' | 'info' | 'warn' | 'warning' | 'fail' | 'error' | 'critical',
  theme: TerminalTheme
): string {
  switch (severity) {
    case 'ok':
    case 'pass':
      return theme.green('[PASS]');
    case 'info':
      return theme.cyan('[INFO]');
    case 'warn':
    case 'warning':
      return theme.yellow('[WARN]');
    case 'fail':
    case 'error':
    case 'critical':
      return theme.red('[FAIL]');
  }
}

export function renderScoreBar(score: number, theme: TerminalTheme): string {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const totalBlocks = 20;
  const filled = Math.round((clamped / 100) * totalBlocks);
  const bar = '█'.repeat(filled) + '░'.repeat(totalBlocks - filled);
  const colorize =
    clamped >= 80 ? theme.green : clamped >= 55 ? theme.yellow : theme.red;
  return `${colorize(bar)} ${theme.bold(`${clamped}/100`)}`;
}

export function formatInt(val: number): string {
  return Math.round(val).toLocaleString('pt-BR');
}

export function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function renderHeader(
  title: string,
  subtitle: string,
  privacyRedacted: boolean,
  theme: TerminalTheme
): string {
  const privacyTag = privacyRedacted
    ? theme.green('Metadata-Only (LGPD Safe · 0 linhas brutas)')
    : theme.yellow('Amostras ativadas (--include-samples)');
  return [
    `${theme.bold(theme.cyan('DataAudit CLI'))} ${theme.dim('·')} ${theme.bold(title)}`,
    `${theme.dim(subtitle)}`,
    `${theme.dim('Privacidade:')} ${privacyTag}`,
    '',
  ].join('\n');
}
