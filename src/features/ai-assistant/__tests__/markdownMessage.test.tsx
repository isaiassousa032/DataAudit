import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownMessage, parseMarkdownBlocks } from '../MarkdownMessage';

describe('MarkdownMessage — Renderização Segura sem Loop Infinito', () => {
  it('renderiza múltiplos negritos, códigos inline, itálicos aninhados, tabelas GFM e blocos SQL sem travar', () => {
    const sample = [
      '## Resumo Executivo: Qualidade e LGPD · `demo_dirty_orders`',
      '',
      '**Status geral:** Crítico · **Health Score:** 0 · **Linhas:** 6 · **Colunas:** 11',
      '',
      '### Riscos críticos',
      '- **LGPD (3 colunas PII sem mascaramento):** `customer_cpf`, `customer_email` e `customer_phone`.',
      '- **Texto com *ênfase aninhada* e `codigo_inline` dentro do negrito** + ~~removido~~.',
      '',
      '| Coluna | Risco | Ação |',
      '|---|---|---|',
      '| `customer_cpf` | **Alto** | `sha256_hash` |',
      '| `amount` | *Médio* | Validar outliers |',
      '',
      '```sql',
      'SELECT order_id, COUNT(*) AS qtd FROM demo_dirty_orders GROUP BY 1 HAVING COUNT(*) > 1;',
      '```',
      '',
      '> Observação com **destaque** e [documentação](https://duckdb.org).',
      '---',
      '1. Corrigir `legacy_null_col`.',
      '2. Aplicar mascaramento LGPD.',
    ].join('\n');

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks.some((b) => b.type === 'table')).toBe(true);
    expect(blocks.some((b) => b.type === 'code' && b.lang === 'sql')).toBe(true);

    const html = renderToStaticMarkup(<MarkdownMessage content={sample} />);
    expect(html).toContain('>Status geral:</strong>');
    expect(html).toContain('>Health Score:</strong>');
    expect(html).toContain('>ênfase aninhada</em>');
    expect(html).toContain('<table');
    expect(html).toContain('sha256_hash');
    expect(html).toContain('SELECT order_id, COUNT(*)');
    expect(html).toContain('href="https://duckdb.org"');
  });

  it('lida com cercas de código abertas e entradas malformadas em tempo linear', () => {
    const malformed = [
      '- ',
      '1. ',
      '***',
      '**negrito sem fechar',
      '```sql',
      'SELECT 1;',
    ].join('\n');

    const html = renderToStaticMarkup(<MarkdownMessage content={malformed} />);
    expect(html).toContain('SELECT 1;');
  });
});
