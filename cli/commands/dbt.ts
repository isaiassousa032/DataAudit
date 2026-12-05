import fs from 'node:fs/promises';
import path from 'node:path';
import {
  auditDbtProject,
  createDemoDbtProjectFiles,
  parseDbtProjectFiles,
} from '@/core/audit';
import type { DbtProjectAuditReport } from '@/core/types';
import { scanDbtProjectFolder } from '../../electron/dbtFolderScanner';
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
import { renderDbtTerminal } from '../formatters/renderers';

type DbtLayerFilter = 'all' | 'staging' | 'intermediate' | 'mart';

export async function runDbtCommand(invocation: ParsedCliInvocation): Promise<number> {
  const values = invocation.rawValues;
  const demo = getBoolFlag(values, 'demo');
  const minScore = parseNumberFlag(values['min-score'], 'min-score', { min: 0, max: 100 });
  const generateSchemaPath = getStringFlag(values, 'generate-schema-yml');
  const layerFilter = parseEnumFlag<DbtLayerFilter>(
    values.layer,
    'layer',
    ['all', 'staging', 'intermediate', 'mart'],
    'all'
  );

  let files;
  let rootLabel: string;

  assertPositionalCount('dbt', invocation.positionals, {
    min: 0,
    max: demo ? 0 : 1,
    usageExample: 'dataaudit dbt ./meu_projeto_dbt',
  });

  if (demo) {
    files = createDemoDbtProjectFiles();
    rootLabel = 'demo://dataaudit_ecommerce';
  } else {
    const dirArg = invocation.positionals[0] ?? '.';
    const resolvedDir = path.resolve(dirArg);
    try {
      const stat = await fs.stat(resolvedDir);
      if (!stat.isDirectory()) {
        throw new CliUsageError(`"${resolvedDir}" não é um diretório de projeto dbt.`);
      }
    } catch (err) {
      if (err instanceof CliUsageError) throw err;
      throw new CliUsageError(`Pasta de projeto dbt não encontrada: ${resolvedDir}`);
    }

    const scan = await scanDbtProjectFolder(resolvedDir);
    if (scan.files.length === 0) {
      throw new CliUsageError(
        `Nenhum arquivo dbt (dbt_project.yml, models/*.sql, models/*.yml) encontrado em "${resolvedDir}".`
      );
    }
    files = scan.files;
    rootLabel = scan.rootPath;
  }

  const graph = parseDbtProjectFiles(files, rootLabel);
  const fullAudit = await auditDbtProject(graph);

  let effectiveAudit: DbtProjectAuditReport = fullAudit;
  if (layerFilter !== 'all') {
    const nodeLayerById = new Map(graph.nodes.map((n) => [n.id, n.layer]));
    const filteredFindings = fullAudit.findings.filter((f) =>
      f.affectedNodeIds.some((id) => nodeLayerById.get(id) === layerFilter)
    );
    const counts = {
      fail: filteredFindings.filter((f) => f.severity === 'fail').length,
      warn: filteredFindings.filter((f) => f.severity === 'warn').length,
      info: filteredFindings.filter((f) => f.severity === 'info').length,
    };
    const score = Math.max(0, 100 - counts.fail * 15 - counts.warn * 6 - counts.info * 2);
    effectiveAudit = {
      ...fullAudit,
      findings: filteredFindings,
      counts,
      score,
    };
  }

  if (generateSchemaPath) {
    const resolvedOut = path.resolve(generateSchemaPath);
    await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
    await fs.writeFile(resolvedOut, `${fullAudit.missingSchemaYaml}\n`, 'utf8');
    if (!invocation.globalOpts.quiet) {
      process.stderr.write(`schema.yml sugerido gravado em: ${resolvedOut}\n`);
    }
  }

  const gateReasons: string[] = [];
  const belowMinScore = minScore !== undefined && effectiveAudit.score < minScore;
  if (belowMinScore) {
    gateReasons.push(
      `Score dbt ${effectiveAudit.score}/100 abaixo do mínimo exigido (--min-score ${minScore}).`
    );
  }

  const gate = evaluateGate({
    hasFail: effectiveAudit.counts.fail > 0 || belowMinScore,
    hasWarn: effectiveAudit.counts.warn > 0,
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      dbtProject: graph,
      dbtAudit: effectiveAudit,
      cliMeta: {
        command: 'dbt',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: Math.round(effectiveAudit.executionTimeMs * 100) / 100,
        ...(gateReasons.length > 0 ? { gateReasons } : {}),
      },
    },
    renderTerminal: (theme, redact) =>
      renderDbtTerminal(graph, effectiveAudit, layerFilter, redact, theme, gateReasons),
  });

  return gate.exitCode;
}
