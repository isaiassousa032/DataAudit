import { Component, Fragment, useState, type ReactNode } from 'react';
import { Check, Code2, Copy } from 'lucide-react';

interface MarkdownMessageProps {
  content: string;
  onRunSql?: (sql: string) => void;
}

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

export function parseMarkdownBlocks(raw: string): BlockNode[] {
  const safeRaw = typeof raw === 'string' ? raw : String(raw ?? '');
  const lines = safeRaw.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const startIdx = i;
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block ```lang
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (#..####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|') || rowLine.startsWith('```')) break;
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+.+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = t.match(/^[-*•]\s+(.+)$/);
        if (m) {
          items.push(m[1]);
          i += 1;
        } else if (
          t &&
          !/^(#{1,4}\s|```|\d+\.\s|>|-{3,})/.test(t) &&
          items.length > 0 &&
          /^\s{2,}/.test(lines[i])
        ) {
          items[items.length - 1] += ' ' + t;
          i += 1;
        } else {
          break;
        }
      }
      if (items.length > 0) {
        blocks.push({ type: 'ul', items });
        continue;
      }
    }

    // Ordered list
    if (/^\d+\.\s+.+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = t.match(/^\d+\.\s+(.+)$/);
        if (m) {
          items.push(m[1]);
          i += 1;
        } else if (
          t &&
          !/^(#{1,4}\s|```|[-*•]\s|>|-{3,})/.test(t) &&
          items.length > 0 &&
          /^\s{2,}/.test(lines[i])
        ) {
          items[items.length - 1] += ' ' + t;
          i += 1;
        } else {
          break;
        }
      }
      if (items.length > 0) {
        blocks.push({ type: 'ol', items });
        continue;
      }
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        t.startsWith('```') ||
        /^(#{1,4}\s|[-*•]\s+.+|\d+\.\s+.+|>|(-{3,}|\*{3,}|_{3,})$)/.test(t) ||
        (t.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }

    // Garantia estrita de progresso O(N) — impede loop infinito em qualquer entrada anômala
    if (i === startIdx) {
      blocks.push({ type: 'paragraph', text: lines[i] });
      i += 1;
    }
  }

  return blocks;
}

const INLINE_TOKEN_PATTERN =
  '(`[^`\\n]+`|\\*\\*(?:(?!\\*\\*)[^\\n])+?\\*\\*|__(?:(?!__)[^\\n])+?__|~~(?:(?!~~)[^\\n])+?~~|\\*[^*\\n]+?\\*|\\[[^\\]]+\\]\\(https?:\\/\\/[^\\s)]+\\))';

function renderInlineMarkdown(text: string, depth = 0): ReactNode[] {
  if (!text) return [];
  if (depth >= 4) return [text];

  // RegExp local por chamada (NUNCA compartilhar /g entre chamadas recursivas!)
  const regex = new RegExp(INLINE_TOKEN_PATTERN, 'g');
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`t_${keyIdx++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c_${keyIdx++}`}
          className="px-1 py-0.5 rounded bg-elevated border border-border-subtle font-mono text-[10.5px] text-ink-primary break-all"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={`b_${keyIdx++}`} className="font-semibold text-ink-primary">
          {renderInlineMarkdown(token.slice(2, -2), depth + 1)}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={`d_${keyIdx++}`} className="line-through text-ink-muted">
          {renderInlineMarkdown(token.slice(2, -2), depth + 1)}
        </del>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i_${keyIdx++}`} className="italic text-ink-primary">
          {renderInlineMarkdown(token.slice(1, -1), depth + 1)}
        </em>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        nodes.push(
          <a
            key={`a_${keyIdx++}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-border-strong hover:text-ink-primary text-info break-all"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(<Fragment key={`f_${keyIdx++}`}>{token}</Fragment>);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`e_${keyIdx++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
}

function CodeBlockView({
  lang,
  code,
  onRunSql,
}: {
  lang: string;
  code: string;
  onRunSql?: (sql: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const isSql = lang === 'sql' || lang === 'duckdb';

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="rounded-lg border border-border-subtle bg-inset overflow-hidden my-1.5">
      <div className="px-2.5 py-1 border-b border-border-subtle bg-elevated/60 flex items-center justify-between gap-2 text-[10px] font-mono text-ink-muted">
        <span className="uppercase tracking-wider">{lang || 'code'}</span>
        <div className="flex items-center gap-2">
          {isSql && onRunSql && (
            <button
              type="button"
              onClick={() => onRunSql(code)}
              className="inline-flex items-center gap-1 hover:text-ink-primary cursor-pointer"
              title="Abrir bloco no SQL Workbench"
            >
              <Code2 className="w-3 h-3" />
              Workbench
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 hover:text-ink-primary cursor-pointer"
            title="Copiar bloco"
          >
            {copied ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
            {copied ? 'Copiado' : 'Copiar'}
          </button>
        </div>
      </div>
      <pre className="p-2.5 font-mono text-[10.5px] leading-relaxed text-ink-primary overflow-x-auto">
        <code>{code}</code>
      </pre>
    </div>
  );
}

class MarkdownErrorBoundary extends Component<
  { fallbackText: string; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="text-[11.5px] text-ink-primary whitespace-pre-wrap leading-relaxed break-words">
          {this.props.fallbackText}
        </div>
      );
    }
    return this.props.children;
  }
}

function MarkdownMessageInner({ content, onRunSql }: MarkdownMessageProps) {
  const blocks = parseMarkdownBlocks(content);

  return (
    <div className="space-y-2 text-[11.5px] text-ink-primary leading-relaxed break-words">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-[13px] font-bold text-ink-primary pt-1 pb-0.5 border-b border-border-subtle'
                : block.level === 2
                  ? 'text-[12.5px] font-bold text-ink-primary pt-1'
                  : block.level === 3
                    ? 'text-[12px] font-semibold text-ink-primary pt-0.5'
                    : 'text-[11.5px] font-semibold text-ink-secondary pt-0.5';
            return (
              <div key={idx} className={cls}>
                {renderInlineMarkdown(block.text)}
              </div>
            );
          }

          case 'code':
            return (
              <CodeBlockView
                key={idx}
                lang={block.lang}
                code={block.code}
                onRunSql={onRunSql}
              />
            );

          case 'table':
            return (
              <div
                key={idx}
                className="overflow-x-auto rounded-lg border border-border-subtle bg-surface my-1.5"
              >
                <table className="w-full text-left border-collapse text-[10.5px]">
                  <thead className="bg-elevated/70 border-b border-border-subtle">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th
                          key={hi}
                          className="px-2 py-1.5 font-semibold text-ink-primary whitespace-nowrap"
                        >
                          {renderInlineMarkdown(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="hover:bg-elevated/30">
                        {block.headers.map((_, ci) => (
                          <td key={ci} className="px-2 py-1.5 text-ink-secondary align-top">
                            {renderInlineMarkdown(row[ci] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'ul':
            return (
              <ul key={idx} className="list-disc pl-4 space-y-1 text-ink-secondary">
                {block.items.map((item, li) => (
                  <li key={li} className="leading-relaxed">
                    {renderInlineMarkdown(item)}
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={idx} className="list-decimal pl-4 space-y-1 text-ink-secondary">
                {block.items.map((item, li) => (
                  <li key={li} className="leading-relaxed">
                    {renderInlineMarkdown(item)}
                  </li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-border-strong pl-2.5 py-0.5 text-ink-secondary space-y-1"
              >
                {block.lines.map((l, qi) => (
                  <p key={qi}>{renderInlineMarkdown(l)}</p>
                ))}
              </blockquote>
            );

          case 'hr':
            return <hr key={idx} className="border-t border-border-subtle my-2" />;

          case 'paragraph': {
            const pLines = block.text.split('\n');
            return (
              <p key={idx} className="text-ink-secondary leading-relaxed">
                {pLines.map((l, li) => (
                  <Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInlineMarkdown(l)}
                  </Fragment>
                ))}
              </p>
            );
          }
        }
      })}
    </div>
  );
}

export function MarkdownMessage(props: MarkdownMessageProps) {
  return (
    <MarkdownErrorBoundary fallbackText={props.content}>
      <MarkdownMessageInner {...props} />
    </MarkdownErrorBoundary>
  );
}
