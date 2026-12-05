import fs from 'node:fs/promises';
import path from 'node:path';
import {
  formatTableTarget,
  inferScd2ColumnsFromSchema,
  runScd2IntegrityAudit,
} from '@/core/audit';
import type { Scd2IntervalConvention, Scd2OpenEndMode } from '@/core/types';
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
import { renderScd2Terminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import { resolveAndRegisterSource } from '../runtime/sourceResolver';

export async function runScd2Command(
  invocation: ParsedCliInvocation,
  engine: NodeDataEngine
): Promise<number> {
  assertPositionalCount('scd2', invocation.positionals, {
    min: 1,
    max: 1,
    usageExample: 'dataaudit scd2 dim_customers_scd2.parquet --key customer_id --valid-from valid_from --valid-to valid_to',
    globHint: true,
  });
  const targetSpec = invocation.positionals[0];

  const values = invocation.rawValues;
  const intervalConvention = parseEnumFlag<Scd2IntervalConvention>(
    values.interval,
    'interval',
    ['half_open', 'closed_day'],
    'half_open'
  );
  const openEndMode = parseEnumFlag<Scd2OpenEndMode>(
    values['open-end'],
    'open-end',
    ['both', 'null_only', 'sentinel_only'],
    'both'
  );
  const exportDbtTestsDir = getStringFlag(values, 'export-dbt-tests');

  const source = await resolveAndRegisterSource(engine, targetSpec, {
    table: getStringFlag(values, 'table'),
    sheet: getStringFlag(values, 'sheet'),
    headerRow: parseNumberFlag(values['header-row'], 'header-row', { min: 1, integer: true }),
    delimiter: getStringFlag(values, 'delimiter'),
    header: getBoolFlag(values, 'no-header') ? false : undefined,
    allVarchar: getBoolFlag(values, 'all-varchar'),
  });

  const descRes = await engine.executeQuery(`DESCRIBE ${formatTableTarget(source.tableName)};`, {
    maxRows: 500,
  });
  const cols = descRes.rows.map((r) => ({
    name: String(r.column_name ?? ''),
    type: String(r.column_type ?? 'VARCHAR'),
  }));
  const colNames = new Set(cols.map((c) => c.name));
  const inferred = inferScd2ColumnsFromSchema(cols);

  const rawKey = getStringFlag(values, 'key');
  const businessKeyColumns = rawKey
    ? rawKey
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean)
    : inferred.businessKeyColumn
      ? [inferred.businessKeyColumn]
      : [];

  const validFromColumn = getStringFlag(values, 'valid-from') ?? inferred.validFromColumn;
  const validToColumn = getStringFlag(values, 'valid-to') ?? inferred.validToColumn;
  const isCurrentColumn =
    getStringFlag(values, 'is-current') ?? (inferred.isCurrentColumn || null);

  if (businessKeyColumns.length === 0 || !validFromColumn || !validToColumn) {
    throw new CliUsageError(
      `Não foi possível inferir todas as colunas SCD Tipo 2 em "${source.tableName}". Informe --key, --valid-from e --valid-to (colunas disponíveis: ${cols.map((c) => c.name).join(', ')}).`
    );
  }

  for (const col of [...businessKeyColumns, validFromColumn, validToColumn]) {
    if (!colNames.has(col)) {
      throw new CliUsageError(
        `Coluna "${col}" não encontrada em "${source.tableName}". Colunas disponíveis: ${cols.map((c) => c.name).join(', ')}.`
      );
    }
  }
  if (isCurrentColumn && !colNames.has(isCurrentColumn)) {
    throw new CliUsageError(
      `Coluna --is-current "${isCurrentColumn}" não encontrada em "${source.tableName}".`
    );
  }

  const report = await runScd2IntegrityAudit(engine, source.tableName, {
    businessKeyColumns,
    validFromColumn,
    validToColumn,
    isCurrentColumn,
    intervalConvention,
    openEndMode,
  });

  if (exportDbtTestsDir) {
    const outDir = path.resolve(exportDbtTestsDir);
    for (const testFile of report.dbtSingularTests) {
      const targetPath = path.join(outDir, testFile.fileName);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, testFile.sql, 'utf8');
    }
    if (!invocation.globalOpts.quiet) {
      process.stderr.write(
        `${report.dbtSingularTests.length} teste(s) singular(es) SCD2 exportados em ${outDir}.\n`
      );
    }
  }

  const gate = evaluateGate({
    hasFail: report.overallStatus === 'fail',
    hasWarn: report.overallStatus === 'warn',
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      scd2Report: report,
      cliMeta: {
        command: 'scd2',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: Math.round(report.executionTimeMs * 100) / 100,
      },
    },
    renderTerminal: (theme, redact) =>
      renderScd2Terminal(report, source.displayLabel, redact, theme),
  });

  return gate.exitCode;
}
