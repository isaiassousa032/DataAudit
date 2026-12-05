import {
  formatTableTarget,
  isTemporalColumnType,
  runTemporalCompletenessAudit,
} from '@/core/audit';
import type { TemporalGranularity } from '@/core/types';
import {
  assertPositionalCount,
  getBoolFlag,
  getStringFlag,
  parseEnumFlag,
  parseNumberFlag,
  type ParsedCliInvocation,
} from '../cliParser';
import { CliUsageError, evaluateGate } from '../exitCodes';
import { emitCommandOutput } from '../formatters/outputDispatcher';
import { renderTemporalTerminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import { resolveAndRegisterSource } from '../runtime/sourceResolver';

export async function runTemporalCommand(
  invocation: ParsedCliInvocation,
  engine: NodeDataEngine
): Promise<number> {
  assertPositionalCount('temporal', invocation.positionals, {
    min: 1,
    max: 1,
    usageExample: 'dataaudit temporal daily_revenue.parquet --date-col event_date',
    globHint: true,
  });
  const targetSpec = invocation.positionals[0];

  const values = invocation.rawValues;
  const granularity = parseEnumFlag<TemporalGranularity | 'auto'>(
    values.granularity,
    'granularity',
    ['auto', 'hour', 'day', 'week', 'month'],
    'auto'
  );
  const groupByColumn = getStringFlag(values, 'group-by') ?? null;
  const maxLagHours = parseNumberFlag(values['max-lag-hours'], 'max-lag-hours', { min: 0 });
  const minCoverage = parseNumberFlag(values['min-coverage'], 'min-coverage', { min: 0, max: 100 });

  const source = await resolveAndRegisterSource(engine, targetSpec, {
    table: getStringFlag(values, 'table'),
    sheet: getStringFlag(values, 'sheet'),
    headerRow: parseNumberFlag(values['header-row'], 'header-row', { min: 1, integer: true }),
    delimiter: getStringFlag(values, 'delimiter'),
    header: getBoolFlag(values, 'no-header') ? false : undefined,
    allVarchar: getBoolFlag(values, 'all-varchar'),
  });

  let dateCol = getStringFlag(values, 'date-col');
  const descRes = await engine.executeQuery(`DESCRIBE ${formatTableTarget(source.tableName)};`, {
    maxRows: 500,
  });
  const cols = descRes.rows.map((r) => ({
    name: String(r.column_name ?? ''),
    type: String(r.column_type ?? 'VARCHAR'),
  }));

  if (!dateCol) {
    const temporalCols = cols.filter((c) => isTemporalColumnType(c.type));
    if (temporalCols.length === 1) {
      dateCol = temporalCols[0].name;
    } else if (temporalCols.length > 1) {
      throw new CliUsageError(
        `Múltiplas colunas temporais encontradas (${temporalCols.map((c) => c.name).join(', ')}). Informe --date-col <coluna>.`
      );
    } else {
      throw new CliUsageError(
        `Nenhuma coluna DATE/TIMESTAMP autodetectada em "${source.tableName}". Informe --date-col <coluna> (colunas: ${cols.map((c) => c.name).join(', ')}).`
      );
    }
  } else if (!cols.some((c) => c.name === dateCol)) {
    throw new CliUsageError(
      `Coluna temporal "${dateCol}" não encontrada em "${source.tableName}". Colunas disponíveis: ${cols.map((c) => c.name).join(', ')}.`
    );
  }

  if (groupByColumn && !cols.some((c) => c.name === groupByColumn)) {
    throw new CliUsageError(
      `Coluna --group-by "${groupByColumn}" não encontrada em "${source.tableName}".`
    );
  }

  const report = await runTemporalCompletenessAudit(engine, source.tableName, dateCol, {
    granularity,
    groupByColumn,
  });

  const gateReasons: string[] = [];
  const lagFailed =
    maxLagHours !== undefined &&
    report.freshnessLagHours !== null &&
    report.freshnessLagHours > maxLagHours;
  if (lagFailed) {
    gateReasons.push(
      `Freshness lag de ${report.freshnessLagHours}h excede o SLA configurado (--max-lag-hours ${maxLagHours}).`
    );
  }
  const covFailed = minCoverage !== undefined && report.coveragePct < minCoverage;
  if (covFailed) {
    gateReasons.push(
      `Cobertura temporal ${report.coveragePct}% abaixo do mínimo exigido (--min-coverage ${minCoverage}%).`
    );
  }

  const gate = evaluateGate({
    hasFail: report.overallStatus === 'fail' || lagFailed || covFailed,
    hasWarn: report.overallStatus === 'warn',
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      temporalReport: report,
      cliMeta: {
        command: 'temporal',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: Math.round(report.executionTimeMs * 100) / 100,
        ...(gateReasons.length > 0 ? { gateReasons } : {}),
      },
    },
    renderTerminal: (theme, redact) =>
      renderTemporalTerminal(report, source.displayLabel, redact, theme, gateReasons),
  });

  return gate.exitCode;
}
