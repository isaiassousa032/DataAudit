import fs from 'node:fs/promises';
import path from 'node:path';
import {
  executeDqContractSuite,
  runTableAudit,
  suggestDqRulesFromAuditReport,
} from '@/core/audit';
import { exportDqContractToDbt } from '@/core/exporters/dbtSchemaYamlExporter';
import type { AuditDqRule, TableAuditReport } from '@/core/types';
import {
  assertPositionalCount,
  getBoolFlag,
  getStringFlag,
  getStringListFlag,
  parseNumberFlag,
  type ParsedCliInvocation,
} from '../cliParser';
import { buildInlineDqRules, loadDqContractFile } from '../contracts/contractLoader';
import { CliUsageError, evaluateGate } from '../exitCodes';
import { emitCommandOutput } from '../formatters/outputDispatcher';
import { renderCheckTerminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import {
  parseCompanionSourceSpec,
  resolveAndRegisterSource,
} from '../runtime/sourceResolver';

export async function runCheckCommand(
  invocation: ParsedCliInvocation,
  engine: NodeDataEngine
): Promise<number> {
  assertPositionalCount('check', invocation.positionals, {
    min: 1,
    max: 1,
    usageExample: 'dataaudit check orders.parquet --contract orders.dq.yml',
    globHint: true,
  });
  const targetSpec = invocation.positionals[0];

  const values = invocation.rawValues;
  const contractPath = getStringFlag(values, 'contract');
  const modelName = getStringFlag(values, 'model');
  const autoMode = getBoolFlag(values, 'auto');
  const exportDbtDir = getStringFlag(values, 'export-dbt');
  const companionSpecs = getStringListFlag(values, 'source');

  const source = await resolveAndRegisterSource(engine, targetSpec, {
    table: getStringFlag(values, 'table'),
    sheet: getStringFlag(values, 'sheet'),
    headerRow: parseNumberFlag(values['header-row'], 'header-row', { min: 1, integer: true }),
    delimiter: getStringFlag(values, 'delimiter'),
    header: getBoolFlag(values, 'no-header') ? false : undefined,
    allVarchar: getBoolFlag(values, 'all-varchar'),
  });

  // Monta fontes auxiliares (--source dim_customers=customers.parquet) para relationships/singular_sql
  const companionTableNames = new Set<string>();
  for (const rawComp of companionSpecs) {
    const parsed = parseCompanionSourceSpec(rawComp);
    const resolvedComp = await resolveAndRegisterSource(engine, parsed.spec, { alias: parsed.alias });
    companionTableNames.add(resolvedComp.tableName);
    if (resolvedComp.registered.attachedTables) {
      for (const t of resolvedComp.registered.attachedTables) {
        companionTableNames.add(t);
      }
    }
  }

  const rules: AuditDqRule[] = [];
  let autoReport: TableAuditReport | undefined;

  if (contractPath) {
    const loaded = await loadDqContractFile(contractPath, source.tableName, {
      modelName,
      companionTableNames,
    });
    rules.push(...loaded.rules);
  }

  if (autoMode) {
    autoReport = await runTableAudit(engine, source.tableName);
    rules.push(...suggestDqRulesFromAuditReport(autoReport));
  }

  const inlineRules = buildInlineDqRules(source.tableName, {
    uniqueCols: getStringListFlag(values, 'unique'),
    notNullCols: getStringListFlag(values, 'not-null'),
    assertions: getStringListFlag(values, 'assert'),
    ranges: getStringListFlag(values, 'range'),
  });
  rules.push(...inlineRules);

  if (rules.length === 0) {
    throw new CliUsageError(
      'Nenhuma regra de contrato informada. Use --contract <arquivo.yml>, --auto ou flags inline (--unique, --not-null, --assert, --range).'
    );
  }

  const summary = await executeDqContractSuite(engine, source.tableName, rules, {
    timeoutMs: invocation.globalOpts.timeoutMs,
  });

  if (exportDbtDir) {
    const bundle = exportDqContractToDbt({
      targetTable: source.tableName,
      rules,
      tableReport: autoReport,
      modelName,
    });
    const outDir = path.resolve(exportDbtDir);
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'schema.yml'), bundle.schemaYaml, 'utf8');
    for (const testFile of bundle.singularTests) {
      const targetFile = path.join(outDir, testFile.fileName);
      await fs.mkdir(path.dirname(targetFile), { recursive: true });
      await fs.writeFile(targetFile, testFile.sql, 'utf8');
    }
    if (!invocation.globalOpts.quiet) {
      process.stderr.write(
        `Contrato dbt exportado em ${outDir} (schema.yml + ${bundle.singularTests.length} teste(s) singular(es)).\n`
      );
    }
  }

  const gate = evaluateGate({
    hasFail: summary.failedCount > 0 || summary.errorCount > 0,
    hasWarn: summary.warnedCount > 0,
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      dqSummary: summary,
      cliMeta: {
        command: 'check',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: summary.totalExecutionMs,
      },
    },
    renderTerminal: (theme, redact) =>
      renderCheckTerminal(summary, source.displayLabel, redact, theme),
  });

  return gate.exitCode;
}
