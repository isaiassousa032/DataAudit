import fs from 'node:fs/promises';
import path from 'node:path';
import { runTableAudit, suggestDqRulesFromAuditReport } from '@/core/audit';
import { exportDqContractToDbt } from '@/core/exporters/dbtSchemaYamlExporter';
import {
  assertPositionalCount,
  getBoolFlag,
  getStringFlag,
  parseNumberFlag,
  type ParsedCliInvocation,
} from '../cliParser';
import { evaluateGate } from '../exitCodes';
import { emitCommandOutput } from '../formatters/outputDispatcher';
import { renderXrayTerminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import { resolveAndRegisterSource } from '../runtime/sourceResolver';

export async function runXrayCommand(
  invocation: ParsedCliInvocation,
  engine: NodeDataEngine
): Promise<number> {
  assertPositionalCount('xray', invocation.positionals, {
    min: 1,
    max: 1,
    usageExample: 'dataaudit xray dirty_orders.parquet',
    globHint: true,
  });
  const targetSpec = invocation.positionals[0];

  const values = invocation.rawValues;
  const fullScan = getBoolFlag(values, 'full-scan');
  const failOnPii = getBoolFlag(values, 'fail-on-pii');
  const minScore = parseNumberFlag(values['min-score'], 'min-score', { min: 0, max: 100 });
  const exportDbtDir = getStringFlag(values, 'export-dbt');
  const exportMaskedViewPath = getStringFlag(values, 'export-masked-view');

  const source = await resolveAndRegisterSource(engine, targetSpec, {
    table: getStringFlag(values, 'table'),
    sheet: getStringFlag(values, 'sheet'),
    headerRow: parseNumberFlag(values['header-row'], 'header-row', { min: 1, integer: true }),
    delimiter: getStringFlag(values, 'delimiter'),
    header: getBoolFlag(values, 'no-header') ? false : undefined,
    allVarchar: getBoolFlag(values, 'all-varchar'),
  });

  const report = await runTableAudit(engine, source.tableName, { forceFullScan: fullScan });

  if (exportDbtDir) {
    const suggestedRules = suggestDqRulesFromAuditReport(report);
    const bundle = exportDqContractToDbt({
      targetTable: source.tableName,
      rules: suggestedRules,
      tableReport: report,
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
        `Artefatos dbt exportados em ${outDir} (schema.yml + ${bundle.singularTests.length} teste(s) singular(es)).\n`
      );
    }
  }

  if (exportMaskedViewPath && report.piiScan.suggestedMaskedViewSql) {
    const resolvedSql = path.resolve(exportMaskedViewPath);
    await fs.mkdir(path.dirname(resolvedSql), { recursive: true });
    await fs.writeFile(resolvedSql, `${report.piiScan.suggestedMaskedViewSql}\n`, 'utf8');
    if (!invocation.globalOpts.quiet) {
      process.stderr.write(`SQL da VIEW mascarada salvo em: ${resolvedSql}\n`);
    }
  }

  const gateReasons: string[] = [];
  const belowMinScore = minScore !== undefined && report.healthScore < minScore;
  if (belowMinScore) {
    gateReasons.push(`Health Score ${report.healthScore}/100 abaixo do mínimo exigido (--min-score ${minScore}).`);
  }
  const piiBlocked = failOnPii && report.piiScan.hasPiiDetected;
  if (piiBlocked) {
    gateReasons.push(
      `PII/LGPD detectado em ${report.piiScan.findings.length} coluna(s) com --fail-on-pii ativo.`
    );
  }

  const gate = evaluateGate({
    hasFail: report.counts.fail > 0 || belowMinScore || piiBlocked,
    hasWarn: report.counts.warn > 0,
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      tableReport: report,
      cliMeta: {
        command: 'xray',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: report.totalExecutionMs,
        ...(gateReasons.length > 0 ? { gateReasons } : {}),
      },
    },
    renderTerminal: (theme, redact) =>
      renderXrayTerminal(report, source.displayLabel, redact, theme, gateReasons),
  });

  return gate.exitCode;
}
