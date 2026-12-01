export type JoinType =
  | 'BASE'
  | 'INNER'
  | 'LEFT'
  | 'RIGHT'
  | 'FULL'
  | 'CROSS'
  | 'SEMI'
  | 'ANTI';

export type FanoutSeverity = 'ok' | 'info' | 'warning' | 'critical';

export interface JoinDuplicateKeySample {
  keyColumns: string[];
  keyValues: Record<string, unknown>;
  occurrenceCount: number;
}

export interface JoinStep {
  stepIndex: number;
  label: string;
  joinType: JoinType;
  sourceAliasOrTable: string;
  joinCondition?: string;
  rowCountBefore: number;
  rowCountAfter: number;
  rowDelta: number;
  deltaPercent: number;
  severity: FanoutSeverity;
  diagnosisHint?: string;
  duplicateSamples?: JoinDuplicateKeySample[];
}

export interface JoinStepAnalysis {
  queryHash: string;
  analysisMethod: 'ast_incremental' | 'explain_analyze';
  baseTable: string;
  baseRowCount: number;
  finalRowCount: number;
  overallExpansionFactor: number;
  hasFanout: boolean;
  hasPotentialChasmTrap: boolean;
  steps: JoinStep[];
  warnings: string[];
  executionTimeMs: number;
}

export type SqlLintRuleId =
  | 'LEFT_JOIN_FILTERED_IN_WHERE'
  | 'NOT_IN_NULLABLE_SUBQUERY'
  | 'DIVISION_WITHOUT_NULLIF'
  | 'AVG_OF_AGGREGATE_RISK'
  | 'NONDETERMINISTIC_ORDER_OR_DISTINCT_ON'
  | 'SELECT_STAR_IN_MODEL';

export interface SqlLintFinding {
  id: string;
  ruleId: SqlLintRuleId;
  severity: 'warn' | 'fail';
  title: string;
  explanation: string;
  snippet?: string;
  lineNumber?: number;
  runtimeEvidence?: string;
  suggestedFix: string;
}

export interface SqlLintReport {
  sqlHash: string;
  findings: SqlLintFinding[];
  runtimeChecksExecuted: number;
  executionTimeMs: number;
}
