import { describe, expect, it } from 'vitest';
import {
  filterAndRankCommands,
  normalizeSearchText,
  type SearchableCommandItem,
} from '../commandPaletteSearch';

const SAMPLE_ITEMS: SearchableCommandItem[] = [
  {
    id: 'nav:sources',
    section: 'Navegação',
    title: 'Fontes & Ingestão',
    subtitle: 'Importe arquivos locais',
    keywords: ['parquet', 'csv', 'importar'],
  },
  {
    id: 'nav:xray',
    section: 'Navegação',
    title: 'Raio-X da Tabela',
    subtitle: 'Profiling, outliers, higiene e PII',
    keywords: ['auditoria', 'xray'],
  },
  {
    id: 'table:sql:demo_dirty_orders',
    section: 'Tabelas na Sessão',
    title: 'SQL Preview · demo_dirty_orders',
    subtitle: 'SELECT * FROM demo_dirty_orders LIMIT 100',
    keywords: ['sql', 'orders', 'workbench'],
  },
  {
    id: 'action:theme',
    section: 'Ações Rápidas',
    title: 'Alternar para Modo Claro (Light Studio)',
    subtitle: 'Troca paleta da interface e tema do Monaco Editor',
    keywords: ['tema', 'light', 'dark', 'aparência'],
  },
];

describe('commandPaletteSearch', () => {
  it('normaliza acentos e caixa alta corretamente', () => {
    expect(normalizeSearchText('Ingestão & Aparência')).toBe('ingestao & aparencia');
  });

  it('filtra comandos sem sensibilidade a acentos em pt-BR', () => {
    const res = filterAndRankCommands(SAMPLE_ITEMS, 'ingestao');
    expect(res.map((r) => r.id)).toEqual(['nav:sources']);

    const themeRes = filterAndRankCommands(SAMPLE_ITEMS, 'aparencia');
    expect(themeRes.map((r) => r.id)).toEqual(['action:theme']);
  });

  it('suporta busca multi-token combinando título e keywords', () => {
    const res = filterAndRankCommands(SAMPLE_ITEMS, 'sql orders');
    expect(res.map((r) => r.id)).toEqual(['table:sql:demo_dirty_orders']);
  });

  it('retorna lista completa em ordem original quando a busca está vazia', () => {
    const res = filterAndRankCommands(SAMPLE_ITEMS, '   ');
    expect(res).toHaveLength(SAMPLE_ITEMS.length);
    expect(res[0].id).toBe('nav:sources');
  });
});
