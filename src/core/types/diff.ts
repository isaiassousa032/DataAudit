export type SchemaDriftKind =
  | 'unchanged'
  | 'added'
  | 'removed'
  | 'type_widened'
  | 'type_narrowed'
  | 'type_incompatible';

export type DriftSeverity = 'ok' | 'info' | 'warn' | 'fail';

export interface ColumnSchemaDriftItem {
  columnName: string;
  kind: SchemaDriftKind;
  severity: DriftSeverity;
  isBreaking: boolean;
  sourceType: string | null;
  targetType: string | null;
  sourceOrdinal: number | null;
  targetOrdinal: number | null;
  reordered: boolean;
  detail: string;
  requiresCastForDiff: boolean;
}

export interface SchemaDriftReport {
  sourceTable: string;
  targetTable: string;
  sourceColumnCount: number;
  targetColumnCount: number;
  isBreaking: boolean;
  hasAnyDrift: boolean;
  counts: {
    unchanged: number;
    added: number;
    removed: number;
    typeWidened: number;
    typeNarrowed: number;
    typeIncompatible: number;
    reordered: number;
  };
  sharedColumns: Array<{
    columnName: string;
    sourceType: string;
    targetType: string;
    requiresCast: boolean;
  }>;
  columns: ColumnSchemaDriftItem[];
  executionTimeMs: number;
}

export interface ColumnChangeStat {
  columnName: string;
  changedRowCount: number;
  changedRatio: number;
}

export interface ModifiedRecordSample {
  keyValues: Record<string, unknown>;
  changes: Array<{
    columnName: string;
    before: unknown;
    after: unknown;
  }>;
}

export interface KeyBasedDiffResult {
  keyColumns: string[];
  sourceHasDuplicateKeys: boolean;
  targetHasDuplicateKeys: boolean;
  sourceDuplicateKeyGroups: number;
  targetDuplicateKeyGroups: number;
  insertedCount: number;
  removedCount: number;
  modifiedCount: number;
  unchangedCount: number;
  columnChangeStats: ColumnChangeStat[];
  insertedSamples: Record<string, unknown>[];
  removedSamples: Record<string, unknown>[];
  modifiedSamples: ModifiedRecordSample[];
  investigationSql: string;
}

export interface BatchDiffReport {
  sourceTable: string;
  targetTable: string;
  sourceRowCount: number;
  targetRowCount: number;
  comparedColumns: string[];
  typesNormalized: boolean;
  /** Linhas presentes em A e ausentes/diferentes em B (`A EXCEPT ALL B`) */
  onlyInSourceCount: number;
  /** Linhas presentes em B e ausentes/diferentes em A (`B EXCEPT ALL A`) */
  onlyInTargetCount: number;
  onlyInSourceSamples: Record<string, unknown>[];
  onlyInTargetSamples: Record<string, unknown>[];
  isIdentical: boolean;
  exceptAllSql: string;
  keyDiff?: KeyBasedDiffResult;
  executionTimeMs: number;
}

export type ReconciliationAgg = 'sum' | 'avg' | 'min' | 'max' | 'count_non_null';

export interface ReconciliationMetricSpec {
  id: string;
  columnName: string;
  aggregation: ReconciliationAgg;
  label?: string;
  toleranceAbs?: number;
  tolerancePct?: number;
}

export interface ReconciliationStageInput {
  stageName: string;
  tableName: string;
}

export interface ReconciliationStageSnapshot {
  stageName: string;
  tableName: string;
  rowCount: number;
  distinctKeyCount: number | null;
  metricValues: Record<string, number | null>;
}

export interface ReconciliationMetricDelta {
  metricId: string;
  label: string;
  columnName: string;
  aggregation: ReconciliationAgg;
  sourceValue: number | null;
  targetValue: number | null;
  deltaAbs: number | null;
  deltaPct: number | null;
  toleranceAbs: number;
  tolerancePct: number;
  status: 'pass' | 'warn' | 'fail';
}

export interface ReconciliationTransition {
  fromStage: string;
  toStage: string;
  fromTable: string;
  toTable: string;
  rowDelta: number;
  rowDeltaPct: number;
  rowStatus: 'pass' | 'warn' | 'fail';
  distinctKeyDelta: number | null;
  metricDeltas: ReconciliationMetricDelta[];
  missingKeysSql?: string;
}

export interface LayerReconciliationReport {
  stages: ReconciliationStageSnapshot[];
  transitions: ReconciliationTransition[];
  keyColumn: string | null;
  rowCountTolerancePct: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  executionTimeMs: number;
}
