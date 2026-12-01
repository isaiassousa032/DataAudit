import { z } from 'zod';

export const AuditSeveritySchema = z.enum(['ok', 'info', 'warn', 'fail']);
export type AuditSeverity = z.infer<typeof AuditSeveritySchema>;

export const LogicalColumnTypeSchema = z.enum([
  'numeric',
  'string',
  'date',
  'timestamp',
  'boolean',
  'other',
]);
export type LogicalColumnType = z.infer<typeof LogicalColumnTypeSchema>;

export interface ValueFrequency {
  value: string | null;
  count: number;
  percentage: number;
}

export interface NumericHistogramBucket {
  min: number;
  max: number;
  count: number;
}

export interface ColumnProfile {
  columnName: string;
  duckdbType: string;
  logicalType: LogicalColumnType;
  totalCount: number;
  nullCount: number;
  nullPercentage: number;
  distinctCount: number;
  distinctRatio: number;
  isUniqueCandidate: boolean;
  pkCandidateReason?: 'exact_unique_non_null' | 'high_cardinality_id_name' | 'composite_candidate';
  minValue: string | number | null;
  maxValue: string | number | null;
  avgValue?: number | null;
  p50Value?: number | null;
}

export interface ProfilingStats {
  tableName: string;
  schemaHash: string;
  rowCount: number;
  columnCount: number;
  columns: ColumnProfile[];
  sampleRows: Record<string, unknown>[];
  computedAt: string;
  executionTimeMs: number;
}

export interface DegenerateColumnFinding {
  columnName: string;
  kind: 'all_null' | 'constant_value' | 'high_concentration';
  severity: AuditSeverity;
  dominantValue: string | null;
  dominantRatio: number; // 0..1
  distinctCount: number;
  detail: string;
  investigationSql: string;
}

export interface NumericOutlierFinding {
  columnName: string;
  q25: number;
  q75: number;
  iqr: number;
  p01: number;
  p50: number;
  p99: number;
  lowerFence: number;
  upperFence: number;
  outlierCount: number;
  outlierRatio: number;
  negativeCount: number;
  minOutlier: number | null;
  maxOutlier: number | null;
  severity: AuditSeverity;
  investigationSql: string;
}

export type StringHygieneKind =
  | 'disguised_nulls'
  | 'leading_trailing_space'
  | 'case_accent_drift'
  | 'leading_zero_risk';

export interface StringHygieneFinding {
  columnName: string;
  kind: StringHygieneKind;
  severity: AuditSeverity;
  affectedRowCount: number;
  affectedRatio: number;
  examples: Array<{ rawValue: string; normalizedHint?: string; count: number }>;
  detail: string;
  recommendation: string;
  investigationSql: string;
}

export interface GrainCandidate {
  columns: string[];
  kind: 'single' | 'composite';
  isUnique: boolean;
  isMinimal: boolean;
  nullKeyRows: number;
  duplicateGroupCount: number;
  distinctRatio: number;
  confidence: 'confirmed_pk' | 'near_miss_pk' | 'candidate';
}

export interface GrainDiscoveryReport {
  totalRows: number;
  confirmedKeys: GrainCandidate[];
  nearMissKeys: GrainCandidate[];
  testedCombinationsCount: number;
  executionTimeMs: number;
}

export interface DuplicateGroupSample {
  keyValues: Record<string, unknown>;
  occurrenceCount: number;
}

export interface ManualGrainTestResult {
  tableName: string;
  selectedColumns: string[];
  passed: boolean;
  uniquenessPassed: boolean;
  nullCheckPassed: boolean;
  minimalityPassed: boolean;
  totalTableRows: number;
  nullKeyRowCount: number;
  duplicateGroupCount: number;
  duplicateGroups: DuplicateGroupSample[];
  conflictingSampleRows: Record<string, unknown>[];
  nullSampleRows: Record<string, unknown>[];
  redundantColumns: string[];
  summaryMessage: string;
  investigationSql: string;
}

export type PiiType =
  | 'cpf'
  | 'cnpj'
  | 'email'
  | 'phone_br'
  | 'cep'
  | 'credit_card'
  | 'ip_address'
  | 'person_name'
  | 'birth_date';

export type LgpdCategory =
  | 'personal_identifier'
  | 'contact'
  | 'financial'
  | 'sensitive_personal';

export type MaskingStrategy = 'sha256_hash' | 'partial_mask' | 'generalize' | 'drop';

export interface PiiDetectionFinding {
  columnName: string;
  duckdbType: string;
  piiType: PiiType;
  detectionSource: 'name_and_regex' | 'regex_content' | 'column_name_only';
  lgpdCategory: LgpdCategory;
  severity: AuditSeverity;
  matchedRowCount: number;
  sampledRowCount: number;
  matchRatio: number;
  recommendedMasking: MaskingStrategy;
  suggestedMaskSqlExpr: string;
  redactedSample?: string;
  validationRegex?: string;
}

export interface PiiScanReport {
  hasPiiDetected: boolean;
  findings: PiiDetectionFinding[];
  suggestedViewName: string;
  suggestedMaskedViewSql: string;
  executionTimeMs: number;
}

export interface MaskingAuditReport {
  executed: boolean;
  passed: boolean;
  viewName: string;
  rowCountExpected: number;
  rowCountActual: number;
  rowCountMatched: boolean;
  allNullColumns: string[];
  leaks: Array<{
    columnName: string;
    piiType: PiiType;
    leakedRowCount: number;
    redactedSamples: string[];
  }>;
  previewRows: Record<string, unknown>[];
  errorMessage?: string;
}

export interface AuditExecutiveHighlight {
  id: string;
  category: 'profiling' | 'outliers' | 'hygiene' | 'grain' | 'pii';
  severity: AuditSeverity;
  title: string;
  detail: string;
  targetColumn?: string;
  investigationSql?: string;
}

export interface TableAuditReport {
  tableName: string;
  computedAt: string;
  totalExecutionMs: number;
  samplingApplied: {
    isSampled: boolean;
    sampleSize?: number;
    totalRows: number;
  };
  healthScore: number;
  counts: {
    fail: number;
    warn: number;
    info: number;
  };
  highlights: AuditExecutiveHighlight[];
  profiling: ProfilingStats;
  degenerateColumns: DegenerateColumnFinding[];
  outliers: NumericOutlierFinding[];
  stringHygiene: StringHygieneFinding[];
  grainDiscovery: GrainDiscoveryReport;
  piiScan: PiiScanReport;
}
