export interface DbtProjectFileEntry {
  relativePath: string;
  content: string;
}

export interface DbtProjectScanResult {
  rootPath: string;
  projectName: string;
  files: DbtProjectFileEntry[];
  truncated?: boolean;
}

export type DbtNodeLayer =
  | 'source'
  | 'seed'
  | 'staging'
  | 'intermediate'
  | 'mart'
  | 'snapshot'
  | 'exposure'
  | 'other';

export type DbtMaterialization =
  | 'view'
  | 'table'
  | 'incremental'
  | 'ephemeral'
  | 'snapshot'
  | 'seed'
  | 'source'
  | 'exposure'
  | 'unknown';

export interface DbtColumnDoc {
  name: string;
  description?: string;
  tests: string[];
}

export interface DbtSourceReference {
  sourceName: string;
  tableName: string;
}

export interface DbtProjectNode {
  id: string;
  name: string;
  layer: DbtNodeLayer;
  materialization: DbtMaterialization;
  relativePath?: string;
  description?: string;
  rawSql?: string;
  uniqueKey?: string;
  hasSchemaDoc: boolean;
  columns: DbtColumnDoc[];
  modelTests: string[];
  refs: string[];
  sources: DbtSourceReference[];
  hardcodedTables: string[];
  sourceName?: string;
  tags: string[];
}

export interface DbtProjectEdge {
  id: string;
  source: string;
  target: string;
  kind: 'source_ref' | 'model_ref' | 'exposure_ref';
}

export interface DbtProjectGraph {
  projectName: string;
  projectVersion?: string;
  rootLabel: string;
  loadedFromManifest: boolean;
  nodes: DbtProjectNode[];
  edges: DbtProjectEdge[];
  parseWarnings: string[];
  stats: {
    totalModels: number;
    totalSources: number;
    totalSnapshots: number;
    totalSeeds: number;
    totalExposures: number;
    documentedModels: number;
    testedModels: number;
  };
}

export type DbtAuditRuleId =
  | 'MODEL_MISSING_SCHEMA_DOC'
  | 'MODEL_MISSING_PRIMARY_KEY_TEST'
  | 'DIRECT_SOURCE_IN_MART'
  | 'STAGING_REFERENCES_STAGING'
  | 'HARDCODED_TABLE_REF'
  | 'INCREMENTAL_WITHOUT_UNIQUE_KEY'
  | 'SQL_ANTIPATTERN_IN_MODEL'
  | 'ORPHAN_MODEL_OR_SOURCE';

export interface DbtProjectAuditFinding {
  id: string;
  ruleId: DbtAuditRuleId;
  severity: 'fail' | 'warn' | 'info';
  title: string;
  detail: string;
  recommendation: string;
  affectedNodeIds: string[];
  sqlRuleId?: string;
}

export interface DbtProjectAuditReport {
  score: number;
  counts: {
    fail: number;
    warn: number;
    info: number;
  };
  findings: DbtProjectAuditFinding[];
  missingSchemaYaml: string;
  executionTimeMs: number;
}
