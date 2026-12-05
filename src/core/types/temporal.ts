export type TemporalGranularity = 'hour' | 'day' | 'week' | 'month';

export interface TemporalBucketPoint {
  bucketLabel: string;
  rowCount: number;
  status: 'ok' | 'gap' | 'volume_drop' | 'volume_spike';
}

export interface TemporalGapRange {
  startBucket: string;
  endBucket: string;
  missingBucketCount: number;
  investigationSql: string;
}

export interface TemporalVolumeAnomaly {
  bucketLabel: string;
  rowCount: number;
  expectedMedian: number;
  ratioToMedian: number;
  kind: 'volume_drop' | 'volume_spike';
  investigationSql: string;
}

export interface TemporalSentinelMatch {
  dateLabel: string;
  rowCount: number;
  reason: string;
}

export interface TemporalGroupCoverage {
  groupValue: string;
  rowCount: number;
  presentBuckets: number;
  expectedBuckets: number;
  missingBuckets: number;
  coveragePct: number;
}

export interface TemporalCompletenessReport {
  tableName: string;
  dateColumn: string;
  granularity: TemporalGranularity;
  granularityAutoInferred: boolean;
  groupByColumn: string | null;
  totalRows: number;
  nullDateCount: number;
  unparseableDateCount: number;
  validRowCount: number;
  minValidDate: string | null;
  maxValidDate: string | null;
  expectedBucketCount: number;
  presentBucketCount: number;
  missingBucketCount: number;
  coveragePct: number;
  windowTruncated: boolean;
  freshnessLagHours: number | null;
  freshnessLagDays: number | null;
  futureDateCount: number;
  futureDateSql: string | null;
  sentinelDates: TemporalSentinelMatch[];
  sentinelTotalCount: number;
  sentinelSql: string | null;
  medianBucketVolume: number;
  gaps: TemporalGapRange[];
  volumeAnomalies: TemporalVolumeAnomaly[];
  series: TemporalBucketPoint[];
  groupCoverages: TemporalGroupCoverage[];
  overallStatus: 'pass' | 'warn' | 'fail';
  executionTimeMs: number;
}

export type Scd2IntervalConvention = 'half_open' | 'closed_day';
export type Scd2OpenEndMode = 'both' | 'null_only' | 'sentinel_only';

export type Scd2CheckCode =
  | 'INVERTED_INTERVAL'
  | 'OVERLAPPING_VERSIONS'
  | 'TIMELINE_GAP'
  | 'MULTIPLE_CURRENT_RECORDS'
  | 'CURRENT_FLAG_MISMATCH'
  | 'NULL_OR_DUPLICATE_START';

export interface Scd2CheckResult {
  code: Scd2CheckCode;
  title: string;
  severity: 'pass' | 'warn' | 'fail';
  violationCount: number;
  affectedEntityCount: number;
  detail: string;
  investigationSql: string;
}

export interface Scd2TimelineVersion {
  validFrom: string | null;
  validTo: string | null;
  isCurrentFlag: boolean | null;
  isOpenEnded: boolean;
  issues: Scd2CheckCode[];
}

export interface Scd2EntityTimelineSample {
  businessKeyDisplay: string;
  versionCount: number;
  issues: Scd2CheckCode[];
  versions: Scd2TimelineVersion[];
}

export interface Scd2DbtSingularTest {
  fileName: string;
  title: string;
  sql: string;
}

export interface Scd2AuditConfig {
  businessKeyColumns: string[];
  validFromColumn: string;
  validToColumn: string;
  isCurrentColumn?: string | null;
  intervalConvention?: Scd2IntervalConvention;
  openEndMode?: Scd2OpenEndMode;
}

export interface Scd2AuditReport {
  tableName: string;
  config: Required<Pick<Scd2AuditConfig, 'businessKeyColumns' | 'validFromColumn' | 'validToColumn'>> & {
    isCurrentColumn: string | null;
    intervalConvention: Scd2IntervalConvention;
    openEndMode: Scd2OpenEndMode;
  };
  totalRows: number;
  distinctEntityCount: number;
  activeRecordCount: number;
  checks: Scd2CheckResult[];
  failedChecksCount: number;
  warnedChecksCount: number;
  brokenEntitySamples: Scd2EntityTimelineSample[];
  dbtSingularTests: Scd2DbtSingularTest[];
  overallStatus: 'pass' | 'warn' | 'fail';
  executionTimeMs: number;
}
