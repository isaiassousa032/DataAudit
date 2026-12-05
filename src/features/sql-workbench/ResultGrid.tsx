import { useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertTriangle, Check, Clock, Copy, Ban, Table2 } from 'lucide-react';
import { formatCellDisplay, type QueryExecutionResult } from '@/core/engine';
import { Badge, Button } from '@/shared/ui';

function formatDisplaySqlType(rawType: string): string {
  const t = rawType.trim();
  const decimalMatch = t.match(/^Decimal\[(\d+)e\+(\d+)\]$/i);
  if (decimalMatch) {
    return `DECIMAL(${decimalMatch[1]},${decimalMatch[2]})`;
  }
  if (/^(Large)?Utf8$/i.test(t)) return 'VARCHAR';
  if (/^Int8$/i.test(t)) return 'TINYINT';
  if (/^Int16$/i.test(t)) return 'SMALLINT';
  if (/^Int32$/i.test(t)) return 'INTEGER';
  if (/^Int64$/i.test(t)) return 'BIGINT';
  if (/^Uint8$/i.test(t)) return 'UTINYINT';
  if (/^Uint16$/i.test(t)) return 'USMALLINT';
  if (/^Uint32$/i.test(t)) return 'UINTEGER';
  if (/^Uint64$/i.test(t)) return 'UBIGINT';
  if (/^Float32$/i.test(t)) return 'FLOAT';
  if (/^Float64$/i.test(t)) return 'DOUBLE';
  if (/^Bool$/i.test(t)) return 'BOOLEAN';
  if (/^Date(32|64)/i.test(t)) return 'DATE';
  if (/^Timestamp/i.test(t)) return 'TIMESTAMP';
  return t;
}

export interface ResultGridProps {
  result: QueryExecutionResult | null;
  errorMessage?: string | null;
  wasCancelled?: boolean;
  isLoading?: boolean;
  runtimeLabel?: string;
  emptyHint?: string;
}

export function ResultGrid({
  result,
  errorMessage,
  wasCancelled = false,
  isLoading = false,
  runtimeLabel = 'DuckDB',
  emptyHint = 'Execute uma query (Ctrl+Enter) para visualizar o resultado.',
}: ResultGridProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);

  const rows = result?.rows ?? [];
  const columns = result?.columns ?? [];

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 28,
    overscan: 15,
  });

  const handleCopyCsv = async () => {
    if (!result || columns.length === 0) return;
    const header = columns.map((c) => `"${c.name.replace(/"/g, '""')}"`).join(',');
    const lines = rows.map((row) =>
      columns
        .map((c) => {
          const val = row[c.name];
          if (val === null || val === undefined) return '';
          const str = formatCellDisplay(val);
          return `"${str.replace(/"/g, '""')}"`;
        })
        .join(',')
    );
    await navigator.clipboard.writeText([header, ...lines].join('\n'));
    setCopiedCsv(true);
    setTimeout(() => setCopiedCsv(false), 1800);
  };

  if (wasCancelled) {
    return (
      <div className="h-full overflow-auto p-3">
        <div className="p-3.5 rounded-lg bg-elevated border border-border-subtle text-xs text-ink-primary flex items-start gap-2.5">
          <Ban className="w-4 h-4 text-warn shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Execução cancelada</div>
            <p className="text-ink-secondary mt-0.5">
              A consulta foi interrompida com segurança no motor {runtimeLabel}.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="h-full overflow-auto p-3">
        <div className="p-3.5 rounded-lg bg-elevated border border-border-subtle text-xs text-ink-primary flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-1">
            <div className="font-semibold">Erro na execução SQL</div>
            <pre className="font-mono whitespace-pre-wrap break-words text-[11px] leading-relaxed text-danger">
              {errorMessage}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center text-xs font-mono text-ink-secondary">
        Executando consulta em {runtimeLabel}...
      </div>
    );
  }

  if (!result) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-ink-muted p-6 text-center">
        <Table2 className="w-5 h-5 text-border-strong" />
        <span>{emptyHint}</span>
      </div>
    );
  }

  const colWidthPx = Math.max(130, Math.min(250, Math.floor(1040 / Math.max(1, columns.length))));
  const totalTableWidth = 52 + columns.length * colWidthPx;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 py-1.5 border-b border-border-subtle bg-surface/80 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <Badge tone="green">
            {result.totalRowsExact
              ? `${result.totalRowsInResult.toLocaleString('pt-BR')} linha${result.totalRowsInResult === 1 ? '' : 's'}`
              : `${result.rows.length.toLocaleString('pt-BR')}+ linhas`}
          </Badge>
          {result.truncated && (
            <Badge tone="amber">
              Preview limitado a {result.rows.length.toLocaleString('pt-BR')} linhas
            </Badge>
          )}
          <Badge tone="neutral">
            <Clock className="w-3 h-3" />
            {result.executionTimeMs.toFixed(1)} ms
          </Badge>
        </div>

        <Button
          size="sm"
          variant="secondary"
          icon={copiedCsv ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
          onClick={() => void handleCopyCsv()}
          disabled={rows.length === 0}
        >
          {copiedCsv ? 'CSV copiado' : 'Copiar CSV'}
        </Button>
      </div>

      <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-auto bg-canvas">
        <div style={{ minWidth: `${totalTableWidth}px` }}>
          <div className="sticky top-0 z-10 flex bg-elevated border-b border-border-strong font-mono text-xs">
            <div className="w-13 shrink-0 px-2 py-1.5 text-[10px] text-ink-muted border-r border-border-subtle">
              #
            </div>
            {columns.map((col) => (
              <div
                key={col.name}
                style={{ width: `${colWidthPx}px` }}
                className="shrink-0 px-2.5 py-1.5 border-r border-border-subtle overflow-hidden"
              >
                <div className="font-semibold text-ink-primary truncate" title={col.name}>
                  {col.name}
                </div>
                <div
                  className="text-[10px] text-ink-muted truncate"
                  title={col.type}
                >
                  {formatDisplaySqlType(col.type)}
                </div>
              </div>
            ))}
          </div>

          {rows.length === 0 ? (
            <div className="p-6 text-xs font-mono text-ink-muted text-center">
              Consulta executada com sucesso, retornando 0 linhas.
            </div>
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: 'relative',
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = rows[vRow.index];
                const isEven = vRow.index % 2 === 0;
                return (
                  <div
                    key={vRow.key}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex items-center border-b border-border-subtle/50 font-mono text-[11px] tabular-nums ${
                      isEven ? 'bg-canvas' : 'bg-surface/45'
                    } hover:bg-elevated/70`}
                  >
                    <div className="w-13 shrink-0 px-2 text-[10px] text-ink-muted border-r border-border-subtle/60 select-none">
                      {vRow.index + 1}
                    </div>
                    {columns.map((col) => {
                      const val = row[col.name];
                      const isNull = val === null || val === undefined;
                      const text = formatCellDisplay(val);
                      return (
                        <div
                          key={col.name}
                          style={{ width: `${colWidthPx}px` }}
                          className={`shrink-0 px-2.5 truncate border-r border-border-subtle/40 ${
                            isNull ? 'text-ink-muted italic' : 'text-ink-primary'
                          }`}
                          title={text}
                        >
                          {text}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
