export type TableModelRole = 'fact' | 'dimension' | 'staging' | 'bridge' | 'unknown';

export interface ModelColumn {
  name: string;
  type: string;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  isNullable: boolean;
  isUnique: boolean;
  isPiiSuspect: boolean;
}

export interface ModelTable {
  id: string;
  name: string;
  role: TableModelRole;
  columns: ModelColumn[];
  rowCount?: number;
  sourceKind: 'duckdb' | 'ddl' | 'dbml';
}

export interface ModelRelationship {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: 'N:1' | '1:N' | '1:1' | 'N:N';
  inferred?: boolean;
}

export interface SchemaModelGraph {
  sourceMode: 'duckdb' | 'ddl' | 'dbml';
  tables: ModelTable[];
  relationships: ModelRelationship[];
  parseWarnings: string[];
}

export type SchemaModelLintRuleId =
  | 'MISSING_PRIMARY_KEY'
  | 'FACT_TO_FACT_JOIN'
  | 'SNOWFLAKE_DEPTH'
  | 'STRUCTURAL_CHASM_TRAP'
  | 'ORPHAN_TABLE'
  | 'FK_TYPE_MISMATCH'
  | 'WIDE_FACT_TABLE'
  | 'PII_IN_FACT_TABLE'
  | 'NAMING_CONVENTION_DRIFT'
  | 'DUPLICATE_OR_CIRCULAR_REF';

export interface SchemaModelLintFinding {
  id: string;
  ruleId: SchemaModelLintRuleId;
  severity: 'fail' | 'warn' | 'info';
  title: string;
  detail: string;
  recommendation: string;
  affectedTables: string[];
  affectedRelationshipIds: string[];
}

export interface FkRuntimeCheckResult {
  relationshipId: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  orphanRowCount: number;
  totalNonNullFkRows: number;
  orphanRatio: number;
  status: 'pass' | 'fail' | 'skipped';
  errorMessage?: string;
  investigationSql: string;
}

export interface SchemaModelLintReport {
  score: number;
  counts: {
    fail: number;
    warn: number;
    info: number;
  };
  findings: SchemaModelLintFinding[];
  runtimeFkChecks?: FkRuntimeCheckResult[];
  executionTimeMs: number;
}
