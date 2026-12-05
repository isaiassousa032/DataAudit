import path from 'node:path';
import { analyzeSchemaDrift, runBatchDiff } from '@/core/audit';
import { detectFormatFromPath } from '@/core/engine/valueSerializer';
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
import { renderDiffTerminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import {
  resolveAndRegisterSource,
  splitInlineSubTarget,
  type ResolvedCliSource,
} from '../runtime/sourceResolver';

export async function runDiffCommand(
  invocation: ParsedCliInvocation,
  engine: NodeDataEngine
): Promise<number> {
  assertPositionalCount('diff', invocation.positionals, {
    min: 2,
    max: 2,
    usageExample: 'dataaudit diff v1.parquet v2.parquet --key order_id',
    globHint: true,
  });
  const specA = invocation.positionals[0];
  const specB = invocation.positionals[1];

  const values = invocation.rawValues;
  const schemaOnly = getBoolFlag(values, 'schema-only');
  const normalizeDriftedTypes = !getBoolFlag(values, 'no-normalize-types');
  const noFailOnDataDiff = getBoolFlag(values, 'no-fail-on-data-diff');
  const failOnDrift = parseEnumFlag<'breaking' | 'any' | 'none'>(
    values['fail-on-drift'],
    'fail-on-drift',
    ['breaking', 'any', 'none'],
    'breaking'
  );

  const rawKey = getStringFlag(values, 'key');
  const keyColumns = rawKey
    ? rawKey
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : undefined;

  const sharedCsvOpts = {
    delimiter: getStringFlag(values, 'delimiter'),
    header: getBoolFlag(values, 'no-header') ? false : undefined,
    allVarchar: getBoolFlag(values, 'all-varchar'),
    headerRow: parseNumberFlag(values['header-row'], 'header-row', { min: 1, integer: true }),
  };

  const tableAFlag = getStringFlag(values, 'table-a');
  const tableBFlag = getStringFlag(values, 'table-b');

  // Trata o caso comum em que A e B apontam para duas tabelas no MESMO arquivo .duckdb
  const parsedA = splitInlineSubTarget(specA);
  const parsedB = splitInlineSubTarget(specB);
  const sameDuckdbFile =
    detectFormatFromPath(parsedA.fileSpec) === 'duckdb' &&
    detectFormatFromPath(parsedB.fileSpec) === 'duckdb' &&
    path.resolve(parsedA.fileSpec) === path.resolve(parsedB.fileSpec);

  let sourceA: ResolvedCliSource;
  let sourceB: ResolvedCliSource;

  if (sameDuckdbFile) {
    sourceA = await resolveAndRegisterSource(engine, specA, {
      ...sharedCsvOpts,
      alias: 'src_db',
      table: tableAFlag,
    });
    const reqB = tableBFlag ?? parsedB.subTarget;
    if (!reqB) {
      throw new CliUsageError(
        `Para comparar duas tabelas do mesmo arquivo DuckDB, informe --table-b ou use "${parsedB.fileSpec}::<tabela_b>".`
      );
    }
    const available = sourceA.registered.attachedTables ?? [];
    const aliasPrefix = `${sourceA.registered.alias}.`.toLowerCase();
    const matchB =
      available.find((t) => t.toLowerCase() === reqB.toLowerCase()) ??
      available.find((t) => t.toLowerCase() === `${aliasPrefix}${reqB.toLowerCase()}`) ??
      available.find((t) => t.split('.').pop()?.toLowerCase() === reqB.toLowerCase());

    if (!matchB) {
      throw new CliUsageError(
        `Tabela destino "${reqB}" não encontrada em "${sourceA.registered.originLabel}". Tabelas disponíveis: ${available.join(', ')}.`
      );
    }
    sourceB = {
      tableName: matchB,
      displayLabel: `${path.basename(sourceA.resolvedPath)}::${matchB}`,
      registered: sourceA.registered,
      resolvedPath: sourceA.resolvedPath,
    };
  } else {
    sourceA = await resolveAndRegisterSource(engine, specA, {
      ...sharedCsvOpts,
      alias: 'diff_source',
      table: tableAFlag,
    });
    sourceB = await resolveAndRegisterSource(engine, specB, {
      ...sharedCsvOpts,
      alias: 'diff_target',
      table: tableBFlag,
    });
  }

  const drift = await analyzeSchemaDrift(engine, sourceA.tableName, sourceB.tableName);
  const batchDiff = schemaOnly
    ? undefined
    : await runBatchDiff(engine, sourceA.tableName, sourceB.tableName, {
        keyColumns,
        normalizeDriftedTypes,
        existingDriftReport: drift,
      });

  const driftFailed =
    failOnDrift === 'breaking'
      ? drift.isBreaking
      : failOnDrift === 'any'
        ? drift.hasAnyDrift
        : false;
  const dataDiffFailed =
    !schemaOnly &&
    !noFailOnDataDiff &&
    batchDiff !== undefined &&
    (batchDiff.onlyInSourceCount > 0 || batchDiff.onlyInTargetCount > 0);

  const hasWarn =
    (!driftFailed && drift.hasAnyDrift) ||
    Boolean(
      batchDiff?.keyDiff &&
        (batchDiff.keyDiff.sourceHasDuplicateKeys || batchDiff.keyDiff.targetHasDuplicateKeys)
    );

  const gate = evaluateGate({
    hasFail: driftFailed || dataDiffFailed,
    hasWarn,
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      schemaDrift: drift,
      batchDiff,
      cliMeta: {
        command: 'diff',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: Math.round((drift.executionTimeMs + (batchDiff?.executionTimeMs ?? 0)) * 100) / 100,
      },
    },
    renderTerminal: (theme, redact) =>
      renderDiffTerminal(drift, batchDiff, sourceA.displayLabel, sourceB.displayLabel, redact, theme),
  });

  return gate.exitCode;
}
