import type { ActiveWorkspaceView } from '@/app/store/useAuditStore';

export interface WorkspaceNavMeta {
  id: ActiveWorkspaceView;
  label: string;
  shortLabel: string;
  description: string;
  shortcut: string;
  altDigit: string;
  group: 'workspace' | 'system';
}

export const WORKSPACE_NAV_ITEMS: WorkspaceNavMeta[] = [
  {
    id: 'sources',
    label: 'Fontes & Ingestão',
    shortLabel: 'Fontes',
    description: 'Importe .parquet, .csv, .json, .xlsx ou anexe bancos .duckdb locais',
    shortcut: 'Alt+1',
    altDigit: '1',
    group: 'workspace',
  },
  {
    id: 'xray',
    label: 'Raio-X da Tabela',
    shortLabel: 'Raio-X',
    description: 'Profiling, outliers, higiene de strings, descoberta de grão e PII/LGPD',
    shortcut: 'Alt+2',
    altDigit: '2',
    group: 'workspace',
  },
  {
    id: 'workbench',
    label: 'SQL Workbench',
    shortLabel: 'Workbench',
    description: 'Editor SQL Monaco local com autocomplete, grade virtual e histórico',
    shortcut: 'Alt+3',
    altDigit: '3',
    group: 'workspace',
  },
  {
    id: 'joins',
    label: 'JOINs & SQL Linter',
    shortLabel: 'JOINs & Linter',
    description: 'Visualizador de Fan-out/Chasm Trap e linter de anti-patterns SQL',
    shortcut: 'Alt+4',
    altDigit: '4',
    group: 'workspace',
  },
  {
    id: 'dq',
    label: 'Contratos DQ & dbt',
    shortLabel: 'Contratos DQ',
    description: 'Validações cross-column, exportação dbt schema.yml e relatório LGPD',
    shortcut: 'Alt+5',
    altDigit: '5',
    group: 'workspace',
  },
  {
    id: 'diff',
    label: 'Diff & Reconciliação',
    shortLabel: 'Diff & Recon',
    description: 'Schema Drift, Batch Diff (EXCEPT ALL / Chave) e Reconciliação Bronze→Silver→Gold',
    shortcut: 'Alt+6',
    altDigit: '6',
    group: 'workspace',
  },
  {
    id: 'temporal',
    label: 'Temporal & SCD2',
    shortLabel: 'Temporal & SCD2',
    description: 'Completude temporal (buracos/volume/sentinela) e integridade SCD Tipo 2',
    shortcut: 'Alt+7',
    altDigit: '7',
    group: 'workspace',
  },
  {
    id: 'modeler',
    label: 'Modelagem ER / Star',
    shortLabel: 'Modelagem ER',
    description: 'Diagrama ER/Star interativo, Linter dimensional (10 regras), DDL/DBML e FKs runtime',
    shortcut: 'Alt+8',
    altDigit: '8',
    group: 'workspace',
  },
  {
    id: 'dbt',
    label: 'Projetos dbt',
    shortLabel: 'Projetos dbt',
    description: 'Leitor local de projetos dbt: DAG, lineage upstream/downstream e 8 regras',
    shortcut: 'Alt+9',
    altDigit: '9',
    group: 'workspace',
  },
  {
    id: 'settings',
    label: 'Motor & Privacidade',
    shortLabel: 'Configurações',
    description: 'Aparência, diagnóstico do DuckDB, memória/threads, privacidade e Assistente IA',
    shortcut: 'Ctrl+,',
    altDigit: '',
    group: 'system',
  },
];

export function getWorkspaceNavMeta(id: ActiveWorkspaceView): WorkspaceNavMeta {
  return WORKSPACE_NAV_ITEMS.find((item) => item.id === id) ?? WORKSPACE_NAV_ITEMS[0];
}
