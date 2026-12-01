import { z } from 'zod';

export const AuditDqRuleTypeSchema = z.enum([
  'unique',
  'not_null',
  'accepted_values',
  'relationships',
  'range',
  'cross_column',
  'singular_sql',
]);

export type AuditDqRuleType = z.infer<typeof AuditDqRuleTypeSchema>;

export const AuditDqRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ruleType: AuditDqRuleTypeSchema,
  targetTable: z.string().min(1),
  columnName: z.string().optional(),
  acceptedValues: z.array(z.union([z.string(), z.number()])).optional(),
  toTable: z.string().optional(),
  toColumn: z.string().optional(),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  /** Predicado SQL que DEVE ser verdadeiro (ex.: "delivered_at >= created_at") */
  assertionExpression: z.string().optional(),
  /** Como tratar linhas onde colunas do predicado cross_column são NULL */
  nullBehavior: z.enum(['ignore_nulls', 'fail_on_null']).optional(),
  /** Query SQL que deve retornar 0 linhas para passar */
  customSql: z.string().optional(),
  severity: z.enum(['error', 'warn']).default('error'),
  description: z.string().optional(),
});

export type AuditDqRule = z.infer<typeof AuditDqRuleSchema>;

export interface AuditDqRuleResult {
  ruleId: string;
  ruleName: string;
  ruleType: AuditDqRuleType;
  targetTable: string;
  columnName?: string;
  status: 'pass' | 'fail' | 'warn' | 'error';
  failingRowCount: number;
  sampleFailingRows: Record<string, unknown>[];
  compiledSql: string;
  executionTimeMs: number;
  errorMessage?: string;
}

export interface DqContractExecutionSummary {
  targetTable: string;
  executedAt: string;
  totalRules: number;
  passedCount: number;
  failedCount: number;
  warnedCount: number;
  errorCount: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  results: AuditDqRuleResult[];
  totalExecutionMs: number;
}

export interface AuditExportOptions {
  redactRowSamples: boolean;
  includeCompiledSql?: boolean;
  title?: string;
}
